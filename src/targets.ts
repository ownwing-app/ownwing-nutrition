import { held } from "./health.js";
import { NUTRIENTS, type NutrientId } from "./nutrients.js";

/**
 * A person's targets: energy from their body and goal, then the macros, then the micronutrients. Pure: the service
 * passes the profile, the day and what it knows (the latest weight, the coach's last check-in).
 *
 * Energy has three modes, as the best apps offer them:
 * - `formula`: BMR (Mifflin-St Jeor, or Katch-McArdle when the body fat is known) × activity, plus the goal's rate;
 * - `coach`: the weekly check-in's (src/expenditure.ts), which learns the real expenditure from the diary and the scale;
 * - `manual`: numbers the person sets.
 * A weekday schedule moves calories between days of the week (more on weekends, less on weekdays), the week's
 * total unchanged when it is balanced.
 */

export const KCAL_PER_KG = 7700;
export const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very: 1.9 } as const;
export type Activity = keyof typeof ACTIVITY;
export const MACRO_PRESETS = ["balanced", "highProtein", "lowCarb", "keto", "lowFat", "custom"] as const;
export type MacroPreset = (typeof MACRO_PRESETS)[number];
export type Mode = "formula" | "coach" | "manual";
export type Sex = "male" | "female";

/** Each preset: protein in g per kg of body weight (null: a share of energy), fat and carbs as shares of energy (carbs take the rest when null). */
export const PRESET_SPLITS: Record<Exclude<MacroPreset, "custom">, { proteinPerKg: number | null; proteinPct: number; fatPct: number; carbsPct: number | null }> = {
  balanced: { proteinPerKg: null, proteinPct: 25, fatPct: 30, carbsPct: null },
  highProtein: { proteinPerKg: 2.0, proteinPct: 30, fatPct: 30, carbsPct: null },
  lowCarb: { proteinPerKg: null, proteinPct: 30, fatPct: 45, carbsPct: 25 },
  keto: { proteinPerKg: null, proteinPct: 25, fatPct: 70, carbsPct: 5 },
  lowFat: { proteinPerKg: null, proteinPct: 25, fatPct: 20, carbsPct: null },
};

export type Macros = { preset: MacroPreset; proteinPerKg: number | null; proteinPct: number; fatPct: number; carbsPct: number | null };

export type Goal = { kind: "lose" | "maintain" | "gain"; /** kg per week, positive (its sign is the kind's) */ rateKg: number; targetKg: number | null };

export type Plan = {
  sex: Sex | null;
  birthDate: string | null;
  heightCm: number | null;
  activity: Activity;
  goal: Goal;
  mode: Mode;
  macros: Macros;
  manual: { kcal: number; protein: number; carbs: number; fat: number };
  /** kcal moved onto each weekday, Sunday first */
  schedule: number[];
  /** micronutrient targets that aren't the Daily Value */
  micros: Partial<Record<NutrientId, number>>;
  fiberPer1000: number;
  waterMl: number;
};

export const DEFAULT_PLAN: Plan = {
  sex: null,
  birthDate: null,
  heightCm: null,
  activity: "light",
  goal: { kind: "maintain", rateKg: 0.5, targetKg: null },
  mode: "formula",
  macros: { preset: "balanced", ...PRESET_SPLITS.balanced },
  manual: { kcal: 2000, protein: 125, carbs: 225, fat: 67 },
  schedule: [0, 0, 0, 0, 0, 0, 0],
  micros: {},
  fiberPer1000: 14,
  waterMl: 2500,
};

/** The lowest energy target the app sets on its own (a person may go lower in manual mode). */
export const floorKcal = (sex: Sex | null) => (sex === "female" ? 1200 : sex === "male" ? 1500 : 1350);

export function ageOn(birthDate: string | null, day: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const [y, m, d] = birthDate.split("-").map(Number);
  const [Y, M, D] = day.split("-").map(Number);
  const age = Y - y - (M < m || (M === m && D < d) ? 1 : 0);
  return age >= 0 && age < 130 ? age : null;
}

/** Basal metabolic rate (kcal/day), or null when the body isn't known enough. */
export function bmr(plan: Pick<Plan, "sex" | "birthDate" | "heightCm">, day: string, weightKg: number | null, bodyFatPct: number | null = null): { kcal: number; formula: "katch" | "mifflin" } | null {
  if (!weightKg) return null;
  if (bodyFatPct !== null && bodyFatPct > 3 && bodyFatPct < 60) return { kcal: 370 + 21.6 * weightKg * (1 - bodyFatPct / 100), formula: "katch" };
  const age = ageOn(plan.birthDate, day);
  if (!plan.heightCm || age === null || !plan.sex) return null;
  return { kcal: 10 * weightKg + 6.25 * plan.heightCm - 5 * age + (plan.sex === "male" ? 5 : -161), formula: "mifflin" };
}

export const signedRate = (g: Goal) => (g.kind === "lose" ? -Math.abs(g.rateKg) : g.kind === "gain" ? Math.abs(g.rateKg) : 0);
/** The daily energy change a goal's rate needs. */
export const goalDelta = (g: Goal) => (signedRate(g) * KCAL_PER_KG) / 7;

/** Grams of each macro for an energy target. */
export function splitMacros(kcal: number, m: Macros, weightKg: number | null): { protein: number; carbs: number; fat: number } {
  const protein = m.proteinPerKg && weightKg ? m.proteinPerKg * weightKg : (kcal * m.proteinPct) / 100 / 4;
  const fat = (kcal * m.fatPct) / 100 / 9;
  const left = Math.max(0, kcal - protein * 4 - fat * 9);
  const carbs = m.carbsPct === null ? left / 4 : Math.min(left / 4, (kcal * m.carbsPct) / 100 / 4);
  return { protein: Math.round(protein), carbs: Math.round(carbs), fat: Math.round(fat) };
}

export type Targets = {
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  waterMl: number;
  /** every tracked nutrient with a target: the DV or the person's own; `limit` ones are ceilings */
  micros: { id: NutrientId; target: number; limit: boolean }[];
  /** where the energy came from */
  source: Mode | "default";
  bmr: number | null;
  tdee: number | null;
  /** what `tdee` is from: the formula (BMR × activity), or what their phone and watch measured */
  tdeeSource: "formula" | "health" | null;
  /** kcal this weekday's schedule added (or took) */
  scheduled: number;
  belowFloor: boolean;
};

export type TargetsContext = {
  weightKg: number | null;
  bodyFatPct: number | null;
  /** the coach's last applied check-in (mode `coach`) */
  coach: { kcal: number; protein: number | null; carbs: number | null; fat: number | null } | null;
  /** what the phone measured they usually burn in a day (src/health.ts), when it knows */
  measured?: number | null;
};

/** The targets of one day. */
export function targetsFor(plan: Plan, day: string, ctx: TargetsContext): Targets {
  const b = bmr(plan, day, ctx.weightKg, ctx.bodyFatPct);
  const formula = b ? b.kcal * ACTIVITY[plan.activity] : null;
  const tdee = ctx.measured ? held(ctx.measured, formula) : formula;
  let kcal: number;
  let source: Targets["source"];
  let macros: { protein: number; carbs: number; fat: number };
  if (plan.mode === "manual") {
    kcal = plan.manual.kcal;
    source = "manual";
    macros = { protein: plan.manual.protein, carbs: plan.manual.carbs, fat: plan.manual.fat };
  } else {
    if (plan.mode === "coach" && ctx.coach) {
      kcal = ctx.coach.kcal;
      source = "coach";
    } else if (tdee) {
      kcal = Math.max(floorKcal(plan.sex), tdee + goalDelta(plan.goal));
      source = "formula";
    } else {
      kcal = Math.max(floorKcal(plan.sex), 2000 + goalDelta(plan.goal));
      source = "default";
    }
    macros = splitMacros(kcal, plan.macros, ctx.weightKg);
    if (plan.mode === "coach" && ctx.coach && ctx.coach.protein !== null && plan.macros.preset === "custom") {
      macros = { protein: ctx.coach.protein, carbs: ctx.coach.carbs ?? macros.carbs, fat: ctx.coach.fat ?? macros.fat };
    }
  }
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  const scheduled = plan.schedule[weekday] ?? 0;
  if (scheduled) {
    // the day's extra energy goes to carbs and fat in their proportions; protein stays
    const cf = macros.carbs * 4 + macros.fat * 9 || 1;
    macros = { protein: macros.protein, carbs: Math.max(0, Math.round(macros.carbs + (scheduled * (macros.carbs * 4)) / cf / 4)), fat: Math.max(0, Math.round(macros.fat + (scheduled * (macros.fat * 9)) / cf / 9)) };
    kcal += scheduled;
  }
  kcal = Math.round(kcal);
  const micros = NUTRIENTS.filter((n) => n.group !== "energy" && n.group !== "macro")
    .map((n) => ({ id: n.id, target: plan.micros[n.id] ?? (n.id === "fiber" ? Math.round((kcal / 1000) * plan.fiberPer1000) : n.dv), limit: !!n.limit }))
    .filter((m): m is { id: NutrientId; target: number; limit: boolean } => typeof m.target === "number" && m.target > 0);
  return {
    kcal,
    ...macros,
    fiber: Math.round((kcal / 1000) * plan.fiberPer1000),
    waterMl: plan.waterMl,
    micros,
    source,
    bmr: b ? Math.round(b.kcal) : null,
    tdee: tdee ? Math.round(tdee) : null,
    tdeeSource: ctx.measured ? "health" : tdee ? "formula" : null,
    scheduled,
    belowFloor: plan.mode === "manual" && kcal < floorKcal(plan.sex),
  };
}

/** A schedule whose week adds up to zero: the rest of the week pays for the days given more. */
export function balanceSchedule(raised: number[]): number[] {
  const s = raised.slice(0, 7).map((x) => Math.round(Number(x) || 0));
  while (s.length < 7) s.push(0);
  const extra = s.reduce((a, b) => a + b, 0);
  const free = s.map((x, i) => (x === 0 ? i : -1)).filter((i) => i >= 0);
  if (!extra || !free.length) return s;
  const each = Math.round(-extra / free.length);
  for (const i of free) s[i] = each;
  return s;
}

/** Navy body fat estimate (cm), or null. */
export function navyBodyFat(sex: Sex | null, heightCm: number | null, waistCm: number | null, neckCm: number | null, hipCm: number | null): number | null {
  if (!sex || !heightCm || !waistCm || !neckCm) return null;
  if (sex === "male") {
    if (waistCm <= neckCm) return null;
    return Math.round((495 / (1.0324 - 0.19077 * Math.log10(waistCm - neckCm) + 0.15456 * Math.log10(heightCm)) - 450) * 10) / 10;
  }
  if (!hipCm || waistCm + hipCm <= neckCm) return null;
  return Math.round((495 / (1.29579 - 0.35004 * Math.log10(waistCm + hipCm - neckCm) + 0.221 * Math.log10(heightCm)) - 450) * 10) / 10;
}
