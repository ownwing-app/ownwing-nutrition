import { addDays, checkIn, daysBetween, estimate, weekOf, type CheckIn, type Estimate } from "./expenditure.js";
import { add, NUTRIENT, NUTRIENTS, rounded, type NutrientId, type Nutrients } from "./nutrients.js";
import type { Entry, Nutrition, Settings } from "./service.js";
import { ACTIVITY, bmr, targetsFor, type Targets } from "./targets.js";

/**
 * What the screens and the agents read, assembled from the service: a day with its targets and what's left, the
 * history over a range (intake, weight, trend, expenditure), the nutrients against their targets with the foods
 * that gave them, the coach's check-in, the streak, the export. Read-only.
 */

export type MealSummary = { id: string; name: string | null; entries: Entry[]; kcal: number; protein: number; carbs: number; fat: number };

export type DaySummary = {
  day: string;
  today: string;
  isToday: boolean;
  targets: Targets;
  totals: Nutrients;
  eaten: { kcal: number; protein: number; carbs: number; fat: number; fiber: number };
  exercise: { items: { id: string; name: string; minutes: number | null; kcal: number; steps: number | null }[]; kcal: number; addedBack: number };
  /** target + exercise added back − eaten */
  remaining: number;
  meals: MealSummary[];
  water: { ml: number; goal: number };
  complete: boolean | null;
  note: string | null;
  weight: { kg: number; day: string } | null;
  fast: { startedAt: number; endsAt: number; targetHours: number } | null;
  units: Settings["units"];
  streak: number;
  entryCount: number;
  /** The seven days ending on this one: what was eaten (null: nothing logged) against each day's target */
  week: { day: string; kcal: number | null; target: number }[];
};

const r1 = (v: number | undefined) => Math.round((v ?? 0) * 10) / 10;

/** The coach's context for a day: the weight then, and the last applied check-in. */
export function targetsOn(n: Nutrition, usr: string, day: string, s = n.settings(usr)): Targets {
  const w = n.latestWeight(usr, day) ?? n.latestWeight(usr);
  return targetsFor(s.plan, day, { weightKg: w?.kg ?? null, bodyFatPct: w?.bodyFat ?? null, coach: n.lastApplied(usr) });
}

export function daySummary(n: Nutrition, usr: string, day: string): DaySummary {
  const s = n.settings(usr);
  const today = n.today(usr);
  const entries = n.entries(usr, day);
  const targets = targetsOn(n, usr, day, s);
  const totals = rounded(add(...entries.map((e) => e.nutrients)));
  const ex = n.exercise(usr, day);
  const exKcal = ex.reduce((a, e) => a + e.kcal, 0);
  const addedBack = Math.round(s.exerciseAddBack === "all" ? exKcal : s.exerciseAddBack === "half" ? exKcal / 2 : 0);
  const meals: MealSummary[] = s.meals.map((m) => {
    const es = entries.filter((e) => e.meal === m.id);
    const t = add(...es.map((e) => e.nutrients));
    return { id: m.id, name: m.name, entries: es, kcal: Math.round(t.kcal ?? 0), protein: r1(t.protein), carbs: r1(t.carbs), fat: r1(t.fat) };
  });
  // an entry in a meal that no longer exists shows in the last one, never lost
  const known = new Set(s.meals.map((m) => m.id));
  const strays = entries.filter((e) => !known.has(e.meal));
  if (strays.length) meals[meals.length - 1].entries.push(...strays);
  const flags = n.dayFlags(usr, day);
  const w = n.weights(usr, day, day)[0];
  const fast = n.currentFast(usr);
  const from = addDays(day, -6);
  const intake = n.intakeByDay(usr, from, day);
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(from, i);
    const kcal = d === day ? (totals.kcal ?? 0) : intake.get(d)?.nutrients.kcal;
    return { day: d, kcal: kcal === undefined ? null : Math.round(kcal), target: d === day ? targets.kcal : targetsOn(n, usr, d, s).kcal };
  });
  return {
    day,
    today,
    isToday: day === today,
    targets,
    totals,
    eaten: { kcal: Math.round(totals.kcal ?? 0), protein: r1(totals.protein), carbs: r1(totals.carbs), fat: r1(totals.fat), fiber: r1(totals.fiber) },
    exercise: { items: ex, kcal: Math.round(exKcal), addedBack },
    remaining: Math.round(targets.kcal + addedBack - (totals.kcal ?? 0)),
    meals,
    water: { ml: Math.round(n.water(usr, day)), goal: targets.waterMl },
    complete: flags.complete,
    note: flags.note,
    weight: w ? { kg: w.kg, day: w.day } : null,
    fast: fast ? { startedAt: fast.startedAt, endsAt: fast.endsAt, targetHours: fast.targetHours } : null,
    units: s.units,
    streak: streak(n, usr, today),
    entryCount: entries.length,
    week,
  };
}

/** Days in a row with something logged, up to today (today not logged yet doesn't break it). */
export function streak(n: Nutrition, usr: string, today: string): number {
  const days = new Set(n.loggedDays(usr));
  let d = days.has(today) ? today : addDays(today, -1);
  let k = 0;
  while (days.has(d)) {
    k++;
    d = addDays(d, -1);
  }
  return k;
}

export type HistoryDay = { day: string; kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; target: number; weightKg: number | null; trendKg: number | null; expenditure: number | null; waterMl: number; exerciseKcal: number };

export type History = {
  from: string;
  to: string;
  days: HistoryDay[];
  averages: { kcal: number | null; protein: number | null; carbs: number | null; fat: number | null; target: number; loggedDays: number };
  weight: { start: number | null; end: number | null; change: number | null; trendStart: number | null; trendEnd: number | null };
  expenditure: number | null;
  confidence: number;
  weeklyChangeKg: number | null;
};

/** The formula's expenditure (BMR × activity) on a day, the coach's starting point. */
export function priorExpenditure(n: Nutrition, usr: string, day: string, s = n.settings(usr)): number | null {
  const w = n.latestWeight(usr, day) ?? n.latestWeight(usr);
  const b = bmr(s.plan, day, w?.kg ?? null, w?.bodyFat ?? null);
  return b ? Math.round(b.kcal * ACTIVITY[s.plan.activity]) : null;
}

/** The coach's estimate over everything logged (since the first entry or weigh-in) up to `to`. */
export function coachEstimate(n: Nutrition, usr: string, to: string): Estimate {
  const first = n.firstDay(usr);
  if (!first) return estimate([], priorExpenditure(n, usr, to));
  const from = daysBetween(first, to) > 400 ? addDays(to, -400) : first;
  const intake = n.intakeByDay(usr, from, to);
  const weights = new Map(n.weights(usr, from, to).map((w) => [w.day, w.kg]));
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const i = intake.get(d);
    // today isn't over: its intake isn't counted
    days.push({ day: d, intake: i && !i.incomplete && d !== to ? (i.nutrients.kcal ?? 0) : null, weightKg: weights.get(d) ?? null });
  }
  return estimate(days, priorExpenditure(n, usr, to), to);
}

export function history(n: Nutrition, usr: string, from: string, to: string): History {
  const s = n.settings(usr);
  const est = coachEstimate(n, usr, to);
  const byDay = new Map(est.days.map((d) => [d.day, d]));
  const intake = n.intakeByDay(usr, from, to);
  const water = n.waterBetween(usr, from, to);
  const ex = n.exerciseBetween(usr, from, to);
  const weights = new Map(n.weights(usr, from, to).map((w) => [w.day, w.kg]));
  const days: HistoryDay[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const i = intake.get(d)?.nutrients;
    const e = byDay.get(d);
    days.push({
      day: d,
      kcal: i ? Math.round(i.kcal ?? 0) : null,
      protein: i ? r1(i.protein) : null,
      carbs: i ? r1(i.carbs) : null,
      fat: i ? r1(i.fat) : null,
      target: targetsOn(n, usr, d, s).kcal,
      weightKg: weights.get(d) ?? null,
      trendKg: e?.trendKg ?? null,
      expenditure: e?.expenditure ?? null,
      waterMl: Math.round(water.get(d) ?? 0),
      exerciseKcal: Math.round(ex.get(d) ?? 0),
    });
  }
  const logged = days.filter((d) => d.kcal !== null);
  const avg = (f: (d: HistoryDay) => number | null) => (logged.length ? Math.round(logged.reduce((a, d) => a + (f(d) ?? 0), 0) / logged.length) : null);
  const ws = days.filter((d) => d.weightKg !== null);
  const ts = days.filter((d) => d.trendKg !== null);
  return {
    from,
    to,
    days,
    averages: { kcal: avg((d) => d.kcal), protein: avg((d) => d.protein), carbs: avg((d) => d.carbs), fat: avg((d) => d.fat), target: Math.round(days.reduce((a, d) => a + d.target, 0) / (days.length || 1)), loggedDays: logged.length },
    weight: {
      start: ws[0]?.weightKg ?? null,
      end: ws[ws.length - 1]?.weightKg ?? null,
      change: ws.length > 1 ? Math.round((ws[ws.length - 1].weightKg! - ws[0].weightKg!) * 10) / 10 : null,
      trendStart: ts[0]?.trendKg ?? null,
      trendEnd: ts[ts.length - 1]?.trendKg ?? null,
    },
    expenditure: est.expenditure,
    confidence: est.confidence,
    weeklyChangeKg: est.weeklyChangeKg,
  };
}

export type NutrientRow = { id: NutrientId; unit: string; group: string; amount: number | null; target: number | null; limit: boolean; pct: number | null; top: { name: string; amount: number }[] };

/** Every nutrient over a range: the daily average (over the days logged), against its target, and the foods that gave most. */
export function nutrientsReport(n: Nutrition, usr: string, from: string, to: string, one?: NutrientId): { from: string; to: string; days: number; rows: NutrientRow[]; daily?: { day: string; amount: number | null }[] } {
  const entries = n.entriesBetween(usr, from, to);
  const days = new Set(entries.map((e) => e.day)).size;
  const t = targetsOn(n, usr, to);
  const total = add(...entries.map((e) => e.nutrients));
  const targetOf = (id: NutrientId): number | null => {
    if (id === "kcal") return t.kcal;
    if (id === "protein") return t.protein;
    if (id === "carbs") return t.carbs;
    if (id === "fat") return t.fat;
    return t.micros.find((m) => m.id === id)?.target ?? null;
  };
  const rows = NUTRIENTS.map((def) => {
    const amount = days && total[def.id] !== undefined ? total[def.id]! / days : null;
    const target = targetOf(def.id);
    const byFood = new Map<string, number>();
    for (const e of entries) {
      const v = e.nutrients[def.id];
      if (v) byFood.set(e.name, (byFood.get(e.name) ?? 0) + v);
    }
    const top = [...byFood.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, v]) => ({ name, amount: Math.round((v / (days || 1)) * 100) / 100 }));
    return {
      id: def.id,
      unit: def.unit,
      group: def.group,
      amount: amount === null ? null : Math.round(amount * 100) / 100,
      target,
      limit: !!NUTRIENT[def.id].limit,
      pct: amount !== null && target ? Math.round((amount / target) * 100) : null,
      top,
    };
  });
  if (!one) return { from, to, days, rows };
  // one nutrient's days, for its chart: what each logged day gave (null: nothing logged)
  const perDay = new Map<string, number>();
  for (const e of entries) perDay.set(e.day, (perDay.get(e.day) ?? 0) + (e.nutrients[one] ?? 0));
  const daily: { day: string; amount: number | null }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) daily.push({ day: d, amount: perDay.has(d) ? Math.round(perDay.get(d)! * 100) / 100 : null });
  return { from, to, days, rows, daily };
}

/** This week's check-in, as the coach would make it now (not saved). */
export function weeklyCheckIn(n: Nutrition, usr: string): CheckIn & { protein: number; carbs: number; fat: number } {
  const s = n.settings(usr);
  const today = n.today(usr);
  const est = coachEstimate(n, usr, today);
  const prev = n.lastApplied(usr)?.kcal ?? null;
  const fallback = targetsOn(n, usr, today, s).kcal;
  const c = checkIn(weekOf(today), est, s.plan.goal, s.plan.sex, prev, fallback);
  const w = n.latestWeight(usr);
  const t = targetsFor({ ...s.plan, mode: "coach", schedule: [0, 0, 0, 0, 0, 0, 0] }, today, { weightKg: w?.kg ?? null, bodyFatPct: w?.bodyFat ?? null, coach: { kcal: c.kcal, protein: null, carbs: null, fat: null } });
  return { ...c, protein: t.protein, carbs: t.carbs, fat: t.fat };
}

/** Apply the check-in: the coach's target becomes the plan's (mode `coach`). */
export function applyCheckIn(n: Nutrition, usr: string) {
  const c = weeklyCheckIn(n, usr);
  n.saveCheckin(usr, { week: c.week, expenditure: c.expenditure, trendKg: c.trendKg, kcal: c.kcal, data: c }, true);
  return c;
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // a cell a spreadsheet would run as a formula starts with a quote
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Everything logged, as CSV files: the diary (one row per entry, every nutrient), the weights, the exercise. */
export function exportCsv(n: Nutrition, usr: string, what: "diary" | "weights"): string {
  if (what === "weights") {
    const rows = [["day", "kg", "body_fat_pct", "note"], ...n.weights(usr).map((w) => [w.day, w.kg, w.bodyFat, w.note])];
    return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
  }
  const entries = n.entriesBetween(usr, "0000-00-00", "9999-99-99");
  const head = ["day", "meal", "time", "name", "brand", "amount", "unit", "grams", "source", "note", ...NUTRIENTS.map((x) => `${x.id}_${x.unit === "µg" ? "ug" : x.unit}`)];
  const rows = entries.map((e) => [e.day, e.meal, e.time, e.name, e.brand, e.amount, e.unit.label, e.grams, e.source, e.note, ...NUTRIENTS.map((x) => e.nutrients[x.id] ?? "")]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
