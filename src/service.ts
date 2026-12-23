import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { tx, type Db, People } from "./db.js";
import { canonicalBarcode, parseServings, validBarcode, type Catalog, type Food, type Serving } from "./foods.js";
import { addDays, weekOf } from "./expenditure.js";
import { usual, USUAL_DAYS, type HealthDay, type HealthInput, type Workout } from "./health.js";
import { add, cleanNutrients, rounded, scale, withEnergy, type Nutrients, NUTRIENT_IDS } from "./nutrients.js";
import { ideaOf, IDEAS, shopName, type Idea } from "./ideas.js";
import { kitchen, parseSteps, scaleText, store, weave, type Batch, type Session, type Step } from "./prep.js";
import { DEFAULT_PLAN, MACRO_PRESETS, PRESET_SPLITS, ACTIVITY, type Plan } from "./targets.js";

/**
 * The service layer: every reader and writer of a person's Nutrition goes through here (the JSON API the screens
 * call, the MCP tools agents call, the Home search), so the rules are the same for all. Each person has their own
 * database (src/db.ts); the shared food database is src/foods.ts's; looking a barcode up at Open Food Facts is
 * src/off.ts's, handed in as `lookupRemote`. A write says so (`onChange`): every open screen of that person reads
 * again, and agents watching are told.
 *
 * Days are calendar days ("2026-12-20") in the person's time zone, kept from their last screen (`seen`).
 */

export type Via = "app" | "agent";
export type Change = { usr: string; what: "diary" | "foods" | "body" | "settings" | "fast" };

export class NutritionError extends Error {
  constructor(public code: "not_found" | "invalid" | "busy" | "unavailable", message?: string) {
    super(message ?? code);
  }
}

// ───── Settings

export const UNITS = { weight: ["kg", "lb"], height: ["cm", "in"], water: ["ml", "oz"], energy: ["kcal", "kJ"] } as const;
export type Units = { weight: "kg" | "lb"; height: "cm" | "in"; water: "ml" | "oz"; energy: "kcal" | "kJ" };
export type Meal = { id: string; name: string | null };
export const DEFAULT_MEALS: Meal[] = [
  { id: "breakfast", name: null },
  { id: "lunch", name: null },
  { id: "dinner", name: null },
  { id: "snacks", name: null },
];

export type Settings = {
  plan: Plan;
  meals: Meal[];
  units: Units;
  /** how much of the exercise logged goes back on the day's budget */
  exerciseAddBack: "none" | "half" | "all";
  fastHours: number;
  timeZone: string;
  sub: string | null;
  /** the weekday (0 Sunday) the coach checks in */
  checkinDay: number;
  /** whether the person went through the first questions */
  onboarded: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  plan: DEFAULT_PLAN,
  meals: DEFAULT_MEALS,
  units: { weight: "kg", height: "cm", water: "ml", energy: "kcal" },
  exerciseAddBack: "none",
  fastHours: 16,
  timeZone: "UTC",
  sub: null,
  checkinDay: 1,
  onboarded: false,
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a day as YYYY-MM-DD");
const mealId = z.string().regex(/^[a-z0-9-]{1,24}$/);
const num = (min: number, max: number) => z.number().finite().min(min).max(max);

/** What may change in the settings (every field optional; the API and the MCP share it). */
export const SettingsPatch = z
  .object({
    sex: z.enum(["male", "female"]).nullable(),
    birthDate: day.nullable(),
    heightCm: num(50, 260).nullable(),
    activity: z.enum(Object.keys(ACTIVITY) as [keyof typeof ACTIVITY, ...(keyof typeof ACTIVITY)[]]),
    goal: z.enum(["lose", "maintain", "gain"]),
    rateKg: num(0, 1.5),
    targetKg: num(20, 400).nullable(),
    mode: z.enum(["formula", "coach", "manual"]),
    preset: z.enum(MACRO_PRESETS),
    proteinPerKg: num(0.5, 4).nullable(),
    proteinPct: num(5, 70),
    fatPct: num(5, 85),
    carbsPct: num(0, 80).nullable(),
    manualKcal: num(500, 10000),
    manualProtein: num(0, 600),
    manualCarbs: num(0, 1500),
    manualFat: num(0, 600),
    schedule: z.array(num(-1500, 1500)).length(7),
    micros: z.record(z.string(), num(0, 1_000_000).nullable()),
    fiberPer1000: num(0, 40),
    waterMl: num(0, 10000),
    meals: z.array(z.object({ id: mealId, name: z.string().trim().max(40).nullable() })).min(1).max(8),
    weightUnit: z.enum(UNITS.weight),
    heightUnit: z.enum(UNITS.height),
    waterUnit: z.enum(UNITS.water),
    energyUnit: z.enum(UNITS.energy),
    exerciseAddBack: z.enum(["none", "half", "all"]),
    fastHours: num(1, 72),
    checkinDay: z.number().int().min(0).max(6),
    onboarded: z.boolean(),
  })
  .partial();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

function applySettings(s: Settings, p: SettingsPatch): Settings {
  const plan: Plan = structuredClone(s.plan);
  if (p.sex !== undefined) plan.sex = p.sex;
  if (p.birthDate !== undefined) plan.birthDate = p.birthDate;
  if (p.heightCm !== undefined) plan.heightCm = p.heightCm;
  if (p.activity) plan.activity = p.activity;
  if (p.goal) plan.goal.kind = p.goal;
  if (p.rateKg !== undefined) plan.goal.rateKg = p.rateKg;
  if (p.targetKg !== undefined) plan.goal.targetKg = p.targetKg;
  if (p.mode) plan.mode = p.mode;
  if (p.preset) {
    plan.macros.preset = p.preset;
    if (p.preset !== "custom") plan.macros = { preset: p.preset, ...PRESET_SPLITS[p.preset] };
  }
  const custom = (k: "proteinPerKg" | "proteinPct" | "fatPct" | "carbsPct") => {
    if (p[k] === undefined) return;
    (plan.macros as Record<string, unknown>)[k] = p[k];
    plan.macros.preset = "custom";
  };
  custom("proteinPerKg");
  custom("proteinPct");
  custom("fatPct");
  custom("carbsPct");
  if (p.manualKcal !== undefined) plan.manual.kcal = p.manualKcal;
  if (p.manualProtein !== undefined) plan.manual.protein = p.manualProtein;
  if (p.manualCarbs !== undefined) plan.manual.carbs = p.manualCarbs;
  if (p.manualFat !== undefined) plan.manual.fat = p.manualFat;
  if (p.schedule) plan.schedule = p.schedule.map(Math.round);
  if (p.micros)
    for (const [k, v] of Object.entries(p.micros)) {
      if (!(NUTRIENT_IDS as readonly string[]).includes(k)) continue;
      if (v === null) delete plan.micros[k as keyof Plan["micros"]];
      else plan.micros[k as keyof Plan["micros"]] = v;
    }
  if (p.fiberPer1000 !== undefined) plan.fiberPer1000 = p.fiberPer1000;
  if (p.waterMl !== undefined) plan.waterMl = p.waterMl;
  const meals = p.meals ? uniqueMeals(p.meals) : s.meals;
  return {
    ...s,
    plan,
    meals,
    units: { weight: p.weightUnit ?? s.units.weight, height: p.heightUnit ?? s.units.height, water: p.waterUnit ?? s.units.water, energy: p.energyUnit ?? s.units.energy },
    exerciseAddBack: p.exerciseAddBack ?? s.exerciseAddBack,
    fastHours: p.fastHours ?? s.fastHours,
    checkinDay: p.checkinDay ?? s.checkinDay,
    onboarded: p.onboarded ?? s.onboarded,
  };
}

const uniqueMeals = (meals: Meal[]) => meals.filter((m, i) => meals.findIndex((x) => x.id === m.id) === i).map((m) => ({ id: m.id, name: m.name || null }));

/** A settings blob read back, every field checked (a hand-edited database never breaks the app). */
export function normalizeSettings(raw: unknown): Settings {
  const o = (typeof raw === "object" && raw ? raw : {}) as Partial<Settings>;
  const d = structuredClone(DEFAULT_SETTINGS);
  const plan = { ...d.plan, ...(o.plan ?? {}) } as Plan;
  plan.goal = { ...d.plan.goal, ...(o.plan?.goal ?? {}) };
  plan.macros = { ...d.plan.macros, ...(o.plan?.macros ?? {}) };
  plan.manual = { ...d.plan.manual, ...(o.plan?.manual ?? {}) };
  if (!Array.isArray(plan.schedule) || plan.schedule.length !== 7) plan.schedule = [0, 0, 0, 0, 0, 0, 0];
  if (!(plan.activity in ACTIVITY)) plan.activity = d.plan.activity;
  plan.micros = typeof plan.micros === "object" && plan.micros ? plan.micros : {};
  return {
    ...d,
    ...o,
    plan,
    meals: Array.isArray(o.meals) && o.meals.length ? uniqueMeals(o.meals.filter((m) => typeof m?.id === "string")) : d.meals,
    units: { ...d.units, ...(o.units ?? {}) },
  };
}

// ───── Entries

export type Unit = { label: string; grams: number | null };

type EntryRow = {
  id: string; day: string; meal: string; time: string | null; pos: number; name: string; brand: string | null; food_id: string | null;
  amount: number; unit: string; unit_grams: number | null; per100: string | null; base: string | null; nutrients: string;
  source: string; note: string | null; photo: string | null; created_via: string; created_at: number; updated_at: number;
};

export type Entry = {
  id: string;
  day: string;
  meal: string;
  time: string | null;
  name: string;
  brand: string | null;
  foodId: string | null;
  amount: number;
  unit: Unit;
  /** the whole entry's weight, when known */
  grams: number | null;
  nutrients: Nutrients;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  /** `food` (from the database), `quick` (numbers typed), `ai` (an agent's estimate), `recipe`, `meal` */
  source: string;
  note: string | null;
  photo: string | null;
  createdVia: Via;
  createdAt: number;
};

const json = (s: string | null): unknown => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export function rowToEntry(r: EntryRow): Entry {
  const n = rounded(cleanNutrients(json(r.nutrients)));
  return {
    id: r.id, day: r.day, meal: r.meal, time: r.time, name: r.name, brand: r.brand, foodId: r.food_id,
    amount: r.amount, unit: { label: r.unit, grams: r.unit_grams }, grams: r.unit_grams ? Math.round(r.unit_grams * r.amount * 10) / 10 : null,
    nutrients: n, kcal: Math.round(n.kcal ?? 0), protein: n.protein ?? 0, carbs: n.carbs ?? 0, fat: n.fat ?? 0,
    source: r.source, note: r.note, photo: r.photo ? `/api/photos/${r.photo}` : null, createdVia: r.created_via === "agent" ? "agent" : "app", createdAt: r.created_at,
  };
}

/** An entry's nutrients from what it was computed from. */
export function computeNutrients(amount: number, unit: Unit, per100: Nutrients | null, base: Nutrients | null): Nutrients {
  if (per100 && unit.grams) return scale(per100, (amount * unit.grams) / 100);
  if (base) return scale(base, amount);
  return {};
}

/** One thing to log: a food from the database (by id, with a serving or grams), or numbers (quick add, an agent's estimate). */
export const ItemInput = z.object({
  foodId: z.string().max(80).optional().describe("A food's id from search_foods, lookup_barcode or a recipe; omit to log numbers"),
  name: z.string().trim().min(1).max(160).optional().describe("Name shown in the diary (required without foodId)"),
  brand: z.string().trim().max(80).optional(),
  amount: num(0.001, 100_000).optional().describe("How many of `unit` (default 1)"),
  unit: z.string().trim().max(80).optional().describe("A serving label of the food (e.g. '1 cup'), or 'g' / 'ml'; default the food's first serving"),
  grams: num(0.1, 100_000).optional().describe("Grams eaten (instead of amount + unit)"),
  nutrients: z.record(z.string(), z.number()).optional().describe("Without foodId: the nutrients of the whole amount (kcal, protein, carbs, fat in g; others in the catalogue's units)"),
  note: z.string().max(500).optional(),
});
export type ItemInput = z.infer<typeof ItemInput>;

export const LogInput = z.object({
  day: day.optional().describe("Default today, in the person's time zone"),
  meal: mealId.optional().describe("breakfast, lunch, dinner, snacks or a meal id of theirs; default by the time of day"),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  source: z.enum(["food", "quick", "ai"]).optional(),
  items: z.array(ItemInput).min(1).max(40),
});
export type LogInput = z.infer<typeof LogInput>;

export const EntryPatch = z
  .object({
    day,
    meal: mealId,
    time: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
    amount: num(0.001, 100_000),
    unit: z.string().trim().max(80),
    name: z.string().trim().min(1).max(160),
    note: z.string().max(500).nullable(),
    nutrients: z.record(z.string(), z.number()),
  })
  .partial();
export type EntryPatch = z.infer<typeof EntryPatch>;

// ───── Foods of their own and recipes

export const FoodInput = z.object({
  name: z.string().trim().min(1).max(160),
  brand: z.string().trim().max(80).nullable().optional(),
  barcode: z.string().trim().max(20).nullable().optional(),
  servingLabel: z.string().trim().max(80).optional().describe("e.g. '1 bar', '2 cookies'; default '1 serving'"),
  servingGrams: num(0.1, 10000).describe("The serving's weight in grams (or ml)"),
  nutrients: z.record(z.string(), z.number()).describe("Per serving: kcal, protein, carbs, fat (g), and any others in the catalogue's units"),
  notes: z.string().max(1000).nullable().optional(),
});
export type FoodInput = z.infer<typeof FoodInput>;

export const RECIPE_KINDS = ["main", "breakfast", "soup", "salad", "snack"] as const;
export type RecipeKind = (typeof RECIPE_KINDS)[number];

export const StepInput = z.object({
  text: z.string().trim().min(1).max(600).describe("What to do. Write an amount in braces, '{200 g} of rice', and it follows the portions cooked"),
  minutes: z.number().int().min(1).max(1440),
  hands: z.boolean().describe("true: needs the cook's hands; false: goes on by itself (the oven, a simmer, a rest)"),
  uses: z.enum(["oven", "stove"]).nullable().default(null),
  temp: z.number().int().min(40).max(300).nullable().default(null).describe("The oven's, in °C"),
});

export const RecipeInput = z.object({
  name: z.string().trim().min(1).max(160),
  servings: num(1, 200).describe("How many servings the recipe makes"),
  yieldGrams: num(1, 100_000).nullable().optional().describe("The cooked weight, when weighed (default: the ingredients' sum)"),
  ingredients: z
    .array(
      z.object({
        foodId: z.string().max(80).optional(),
        name: z.string().trim().max(160).optional(),
        amount: num(0.001, 100_000).optional(),
        unit: z.string().trim().max(80).optional(),
        grams: num(0.1, 100_000).optional(),
        nutrients: z.record(z.string(), z.number()).optional().describe("Without foodId: this ingredient's nutrients for its amount"),
      }),
    )
    .max(100)
    .describe("The ingredients (none yet: an empty recipe to fill in the app)"),
  notes: z.string().max(4000).nullable().optional().describe("Advice; without `steps`, how it's made, a step a line"),
  steps: z.array(StepInput).max(40).optional().describe("How it's made, in order: what the app plans a cooking session from. Left out: they stay"),
  category: z.enum(RECIPE_KINDS).optional(),
  fridgeDays: z.number().int().min(0).max(14).optional().describe("Days it keeps in the fridge"),
  freezerDays: z.number().int().min(0).max(365).optional().describe("Days it keeps in the freezer; 0: don't freeze it"),
  idea: z.string().max(40).optional().describe("The built-in recipe it comes from (list_recipes): its picture shows until the person adds their own"),
});
export type RecipeInput = z.infer<typeof RecipeInput>;

export type Ingredient = { foodId: string | null; name: string; amount: number; unit: Unit; grams: number | null; nutrients: Nutrients };

type MyFoodRow = {
  id: string; kind: string; name: string; brand: string | null; barcode: string | null; per100: string; servings: string;
  ingredients: string | null; yield_grams: number | null; recipe_servings: number | null; notes: string | null; archived: number; created_via: string; created_at: number; updated_at: number;
  cooking: string | null; photo: string | null;
};

type Cooking = { steps?: Step[]; category?: RecipeKind; fridgeDays?: number; freezerDays?: number; idea?: string };
/** How long food keeps when a recipe doesn't say. */
const KEEPS = { fridge: 3, freezer: 60 };

export type MyFood = Food & { /** a recipe's: how it's cooked and kept */ cooking: Cooking | null; /** the address of its picture */ image: string | null; ownPhoto: string | null; ingredients: Ingredient[] | null; yieldGrams: number | null; /** how many servings a recipe makes */ makes: number | null; notes: string | null; archived: boolean };

const myRowToFood = (r: MyFoodRow): MyFood => ({
  id: `${r.kind === "recipe" ? "recipe" : "my"}:${r.id}`,
  source: r.kind === "recipe" ? "recipe" : "my",
  name: r.name,
  brand: r.brand,
  barcode: r.barcode,
  category: null,
  per100: cleanNutrients(json(r.per100)),
  servings: parseServings(r.servings),
  kind: r.kind === "recipe" ? "recipe" : "food",
  ingredients: r.kind === "recipe" ? ((json(r.ingredients) as Ingredient[] | null) ?? []) : null,
  yieldGrams: r.yield_grams,
  makes: r.kind === "recipe" ? (r.recipe_servings ?? 1) : null,
  notes: r.notes,
  archived: !!r.archived,
  cooking: r.kind === "recipe" ? ((json(r.cooking) as Cooking | null) ?? {}) : null,
  image: r.photo ? `/api/photos/${r.photo}` : pictureOf((json(r.cooking) as Cooking | null)?.idea),
  ownPhoto: r.photo,
});

/** The address of a built-in recipe's picture. */
const pictureOf = (slug: string | undefined) => (slug && ideaOf(slug) ? `/api/ideas/${slug}/picture` : null);

/** A recipe opened for some portions: what to buy, what to do, how it keeps. An idea has no `id` until it's the person's. */
export type RecipeView = {
  id: string | null; idea: string | null; name: string; category: RecipeKind; image: string | null; ownPhoto: boolean;
  makes: number; portions: number; kcal: number; protein: number; carbs: number; fat: number;
  minutes: number; hands: number; fridgeDays: number; freezerDays: number;
  ingredients: { name: string; amount: number; unit: string }[];
  steps: { text: string; minutes: number; hands: boolean; uses: Step["uses"]; temp: number | null }[];
  tips: string | null;
};
export type GalleryItem = Pick<RecipeView, "id" | "idea" | "name" | "category" | "image" | "kcal" | "protein" | "minutes" | "hands" | "freezerDays"> & { key: string };

// ───── Meal prep: some days' portions cooked at once (src/prep.ts plans the cooking)

export const PrepInput = z.object({
  start: day.describe("The first day it is eaten"),
  days: z.number().int().min(1).max(14).describe("How many days it feeds"),
  before: z.boolean().default(true).describe("Cook the day before the first day (else on it)"),
  freeze: z.boolean().default(true).describe("Freeze what the fridge can't keep; false: cook again instead"),
  items: z.array(z.object({ recipe: z.string().max(80).describe("A recipe's id, or a built-in one's (idea) name"), portions: z.number().int().min(1).max(60).optional().describe("Default one a day"), meal: mealId.optional() })).max(12),
});
export type PrepInput = z.infer<typeof PrepInput>;
type PrepItem = { id: string; recipeId: string; portions: number; meal: string; /** the days (from the first) it is eaten, when they come from the week's plan */ on?: number[] };
type StoredPrep = { start: string; days: number; before: boolean; freeze: boolean; items: PrepItem[]; done: string[]; bought: string[] };
export type PrepSession = Session & {
  /** which session: ticks are kept by it */
  key: string; day: string; heat: number | null; saves: number;
  dishes: { id: string; name: string; image: string | null; portions: number; fridge: number; freezer: number; frozen: string[]; eatBy: string }[];
  /** cut once for several dishes */
  together: { name: string; grams: number }[];
  steps: (Session["doing"][number] & { id: string; done: boolean })[];
};
export type MealPrep = {
  empty: boolean; start: string; end: string; days: number; before: boolean; freeze: boolean;
  items: (Omit<PrepItem, "on"> & { on: number[] | null; name: string; image: string | null; kcal: number; protein: number })[];
  portions: number; kcal: number; protein: number; sessions: PrepSession[];
};

// ───── Saved meals

export type SavedMeal = { id: string; name: string; items: ItemInput[]; kcal: number; protein: number; carbs: number; fat: number; /** how it's made */ notes: string | null };
/** A saved meal opened: what's in it, by name, and the steps of the recipes in it. */
export type SavedMealDetail = SavedMeal & { parts: { foodId: string | null; name: string; amount: number; unit: Unit; kcal: number; recipe: boolean }[]; recipes: { id: string; name: string; notes: string | null }[] };

// ───── The meal plan: a week of saved meals, repeated, with what to prepare and advice (src/screens/meals.ts)

const isoWeekday = z.number().int().min(1).max(7).describe("1 Monday … 7 Sunday");
export const PlanItemInput = z.object({ weekdays: z.array(isoWeekday).min(1).max(7), meal: mealId, savedMealId: z.string().max(80).describe("A saved meal's id, or a recipe's (one serving of it)") });
export const PlanInput = z.object({
  items: z.array(PlanItemInput).max(100),
  prep: z.array(z.object({ weekday: isoWeekday, text: z.string().trim().min(1).max(800) })).max(14).optional(),
  tips: z.array(z.object({ title: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(800) })).max(20).optional(),
});
export type PlanInput = z.infer<typeof PlanInput>;

type PlanItem = { id: string; weekday: number; meal: string; savedMealId: string };
type StoredPlan = { items: PlanItem[]; prep: { weekday: number; text: string }[]; tips: { title: string; text: string }[] };
export type PlannedMeal = { id: string; meal: string; savedMealId: string; name: string; kcal: number; protein: number; carbs: number; fat: number };
export type MealPlan = {
  /** today's weekday, 1 Monday … 7 Sunday */
  weekday: number;
  empty: boolean;
  days: { weekday: number; kcal: number; protein: number; carbs: number; fat: number; items: PlannedMeal[] }[];
  prep: StoredPlan["prep"];
  tips: StoredPlan["tips"];
};

export const AISLES = ["produce", "meat", "dairy", "grains", "pantry"] as const;
export type Aisle = (typeof AISLES)[number];
export type ShoppingFor = "week" | "prep";
export type ShoppingItem = { key: string; name: string; aisle: Aisle; amount: number; unit: string; grams: number | null; done: boolean };

/** Where a shop keeps it, from the food database's category; food without one is in the pantry. */
export function aisleOf(category: string | null | undefined): Aisle {
  const c = category ?? "";
  if (/vegetable|fruit/i.test(c)) return "produce";
  if (/beef|pork|poultry|lamb|veal|fish|sausage|meat/i.test(c)) return "meat";
  if (/dairy|egg/i.test(c)) return "dairy";
  if (/bak|cereal|grain|pasta/i.test(c)) return "grains";
  return "pantry";
}

/** A day's weekday, 1 Monday … 7 Sunday. */
export const weekdayOf = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;

// ───── The body

export const MEASUREMENTS = ["waist", "hips", "chest", "neck", "arm", "thigh", "calf"] as const;
export type MeasurementKind = (typeof MEASUREMENTS)[number];

// ───── The service

const id = () => randomBytes(9).toString("base64url");

export type Clock = { now: () => number };
export const systemClock: Clock = { now: () => Date.now() };

/** The zone if the platform knows it, else UTC. */
export function zoneOf(tz: string | null | undefined): string {
  if (!tz || tz.length > 64) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/** The calendar day and the time of day of an instant in a zone. */
export function localNow(ms: number, tz: string): { day: string; time: string; hour: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: Number(p.hour) };
}

/** Breakfast before 10:30, lunch to 14:30, a snack to 17:00, dinner to 21:00, then a snack. */
export function mealAt(hour: number, minute: number, meals: Meal[]): string {
  const t = hour * 60 + minute;
  const want = t < 630 ? "breakfast" : t < 870 ? "lunch" : t < 1020 ? "snacks" : t < 1260 ? "dinner" : "snacks";
  return meals.find((m) => m.id === want)?.id ?? meals[0].id;
}

export type Remote = (barcode: string) => Promise<Food | null>;
export type RemoteSearch = (q: string) => Promise<Food[]>;

export class Nutrition {
  readonly people: People;
  public onChange: (c: Change) => void = () => undefined;

  constructor(
    usersDir: string,
    public catalog: Catalog,
    private remote: { lookup?: Remote; search?: RemoteSearch } = {},
    public clock: Clock = systemClock,
  ) {
    this.people = new People(usersDir);
  }

  private db(usr: string): Db {
    return this.people.db(usr);
  }

  private changed(usr: string, what: Change["what"]) {
    this.onChange({ usr, what });
  }

  // ───── Settings

  settings(usr: string): Settings {
    const r = this.db(usr).prepare("SELECT value FROM meta WHERE key = 'settings'").get() as { value: string } | undefined;
    return normalizeSettings(r ? json(r.value) : null);
  }

  private writeSettings(usr: string, s: Settings) {
    this.db(usr).prepare("INSERT INTO meta (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(s));
  }

  updateSettings(usr: string, patch: SettingsPatch): Settings {
    const next = applySettings(this.settings(usr), patch);
    this.writeSettings(usr, next);
    this.changed(usr, "settings");
    return next;
  }

  /** A screen was opened: the person's zone and who they are at OwnWing, kept for the agents and the notifications. */
  seen(usr: string, tz: string | null, sub?: string) {
    const s = this.settings(usr);
    const zone = tz ? zoneOf(tz) : s.timeZone;
    if (zone !== s.timeZone || (sub && sub !== s.sub)) this.writeSettings(usr, { ...s, timeZone: zone, sub: sub ?? s.sub });
  }

  now(usr: string) {
    return localNow(this.clock.now(), this.settings(usr).timeZone);
  }

  today(usr: string): string {
    return this.now(usr).day;
  }

  // ───── Foods

  /** A food by id: theirs (`my:`, `recipe:`), else the shared database's. */
  food(usr: string, foodId: string): MyFood | Food | null {
    const [kind, rest] = foodId.split(":", 2);
    if ((kind === "my" || kind === "recipe") && rest) {
      const r = this.db(usr).prepare("SELECT * FROM my_foods WHERE id = ?").get(rest) as MyFoodRow | undefined;
      return r ? myRowToFood(r) : null;
    }
    return this.catalog.get(foodId);
  }

  isFavorite(usr: string, foodId: string): boolean {
    return !!this.db(usr).prepare("SELECT 1 FROM favorites WHERE food_id = ?").get(foodId);
  }

  setFavorite(usr: string, foodId: string, on: boolean) {
    if (on) {
      if (!this.food(usr, foodId)) throw new NutritionError("not_found");
      this.db(usr).prepare("INSERT OR IGNORE INTO favorites (food_id, created_at) VALUES (?, ?)").run(foodId, this.clock.now());
    } else this.db(usr).prepare("DELETE FROM favorites WHERE food_id = ?").run(foodId);
    this.changed(usr, "foods");
  }

  /** Search: their own foods and recipes first, then foods they've logged, then the shared database. */
  search(usr: string, q: string, limit = 30): Food[] {
    const words = q.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
    const matches = (s: string) => words.every((w) => fold(s).includes(w));
    const mine = (this.db(usr).prepare("SELECT * FROM my_foods WHERE archived = 0").all() as MyFoodRow[]).map(myRowToFood).filter((f) => matches(`${f.name} ${f.brand ?? ""}`));
    const shared = this.catalog.search(q, limit);
    const used = this.usage(usr);
    const seen = new Set<string>();
    const out: Food[] = [];
    const score = (f: Food) => (used.get(f.id) ?? 0);
    for (const f of [...mine.sort((a, b) => score(b) - score(a)), ...shared.sort((a, b) => score(b) - score(a))]) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
    }
    // what they've logged before by name (an agent's estimate, a quick add) comes too, as a food to log again
    return out.slice(0, limit);
  }

  /** How often each food was logged (the last 180 days). */
  private usage(usr: string): Map<string, number> {
    const rows = this.db(usr).prepare("SELECT food_id, count(*) AS n FROM entries WHERE food_id IS NOT NULL AND created_at > ? GROUP BY food_id").all(this.clock.now() - 180 * 86_400_000) as { food_id: string; n: number }[];
    return new Map(rows.map((r) => [r.food_id, r.n]));
  }

  /** Recently logged, most recent first, one each (foods and numbers alike: a quick add can be logged again). */
  recents(usr: string, limit = 30): Entry[] {
    const rows = this.db(usr)
      .prepare(
        `SELECT * FROM entries WHERE id IN (
           SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY coalesce(food_id, lower(name)) ORDER BY created_at DESC) AS k FROM entries) WHERE k = 1
         ) ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as EntryRow[];
    return rows.map(rowToEntry);
  }

  /** Logged most often (the last 90 days). */
  frequents(usr: string, limit = 30): (Entry & { times: number })[] {
    const rows = this.db(usr)
      .prepare(
        `SELECT e.*, x.n AS times FROM (SELECT coalesce(food_id, lower(name)) AS k, count(*) AS n, max(created_at) AS last FROM entries WHERE created_at > ? GROUP BY k HAVING n > 1) x
         JOIN entries e ON coalesce(e.food_id, lower(e.name)) = x.k AND e.created_at = x.last ORDER BY x.n DESC LIMIT ?`,
      )
      .all(this.clock.now() - 90 * 86_400_000, limit) as (EntryRow & { times: number })[];
    return rows.map((r) => ({ ...rowToEntry(r), times: r.times }));
  }

  favorites(usr: string): Food[] {
    const ids = (this.db(usr).prepare("SELECT food_id FROM favorites ORDER BY created_at DESC").all() as { food_id: string }[]).map((r) => r.food_id);
    return ids.map((i) => this.food(usr, i)).filter((f): f is Food => f !== null);
  }

  myFoods(usr: string, kind: "food" | "recipe"): MyFood[] {
    return (this.db(usr).prepare("SELECT * FROM my_foods WHERE kind = ? AND archived = 0 ORDER BY lower(name)").all(kind) as MyFoodRow[]).map(myRowToFood);
  }

  /**
   * A barcode: their own foods, then the shared database, then Open Food Facts (kept for next time). Null when no one
   * knows it (the screens then offer to make the food from its label).
   */
  async barcode(usr: string, raw: string): Promise<Food | null> {
    const code = canonicalBarcode(raw);
    if (!validBarcode(code) && !validBarcode(raw.replace(/\D/g, ""))) throw new NutritionError("invalid", "That isn't a product barcode.");
    const mine = this.db(usr).prepare("SELECT * FROM my_foods WHERE barcode = ? AND archived = 0 LIMIT 1").get(code) as MyFoodRow | undefined;
    if (mine) return myRowToFood(mine);
    const known = this.catalog.byBarcode(code);
    if (known) return known;
    if (!this.remote.lookup) return null;
    const found = await this.remote.lookup(code);
    if (found) this.catalog.saveProduct(found);
    return found;
  }

  /** Open Food Facts' own search, for what the local database doesn't have (slow and limited: a button, never as you type). */
  async searchRemote(q: string): Promise<Food[]> {
    if (!this.remote.search || !q.trim()) return [];
    const found = await this.remote.search(q.trim());
    for (const f of found) this.catalog.saveProduct(f);
    return found;
  }

  createFood(usr: string, input: FoodInput, via: Via): MyFood {
    const per = withEnergy(cleanNutrients(input.nutrients));
    const per100 = scale(per, 100 / input.servingGrams);
    const fid = id();
    const now = this.clock.now();
    const barcode = input.barcode ? canonicalBarcode(input.barcode) : null;
    const servings: Serving[] = [{ label: input.servingLabel?.trim() || "1 serving", grams: input.servingGrams }];
    this.db(usr)
      .prepare("INSERT INTO my_foods (id, kind, name, brand, barcode, per100, servings, notes, created_via, created_at, updated_at) VALUES (?, 'food', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(fid, input.name, input.brand ?? null, barcode || null, JSON.stringify(per100), JSON.stringify(servings), input.notes ?? null, via, now, now);
    this.changed(usr, "foods");
    return this.food(usr, `my:${fid}`) as MyFood;
  }

  updateFood(usr: string, foodId: string, input: FoodInput): MyFood {
    const f = this.food(usr, foodId);
    if (!f || f.source !== "my") throw new NutritionError("not_found");
    const per100 = scale(withEnergy(cleanNutrients(input.nutrients)), 100 / input.servingGrams);
    const servings: Serving[] = [{ label: input.servingLabel?.trim() || "1 serving", grams: input.servingGrams }];
    this.db(usr)
      .prepare("UPDATE my_foods SET name = ?, brand = ?, barcode = ?, per100 = ?, servings = ?, notes = ?, updated_at = ? WHERE id = ?")
      .run(input.name, input.brand ?? null, input.barcode ? canonicalBarcode(input.barcode) : null, JSON.stringify(per100), JSON.stringify(servings), input.notes ?? null, this.clock.now(), foodId.slice(3));
    this.changed(usr, "foods");
    return this.food(usr, foodId) as MyFood;
  }

  /** Remove a food or recipe of theirs: kept for the diary's history (archived), gone from search. */
  archiveFood(usr: string, foodId: string) {
    const [kind, rest] = foodId.split(":", 2);
    if ((kind !== "my" && kind !== "recipe") || !rest) throw new NutritionError("not_found");
    const r = this.db(usr).prepare("UPDATE my_foods SET archived = 1, updated_at = ? WHERE id = ?").run(this.clock.now(), rest);
    if (!r.changes) throw new NutritionError("not_found");
    this.db(usr).prepare("DELETE FROM favorites WHERE food_id = ?").run(foodId);
    this.changed(usr, "foods");
  }

  /** One ingredient or diary item resolved: its unit, grams, nutrients and where they came from. */
  resolve(usr: string, item: { foodId?: string; name?: string; brand?: string; amount?: number; unit?: string; grams?: number; nutrients?: Record<string, number> }) {
    if (item.foodId) {
      const food = this.food(usr, item.foodId);
      if (!food) throw new NutritionError("not_found", `No food ${item.foodId}.`);
      let amount = item.amount ?? 1;
      let unit: Unit;
      if (item.grams !== undefined) {
        unit = { label: "g", grams: 1 };
        amount = item.grams;
      } else if (item.unit && /^(g|grams?|ml)$/i.test(item.unit.trim())) unit = { label: item.unit.trim().toLowerCase() === "ml" ? "ml" : "g", grams: 1 };
      else if (item.unit) {
        const want = item.unit.trim().toLowerCase();
        const s = food.servings.find((x) => x.label.toLowerCase() === want) ?? food.servings.find((x) => x.label.toLowerCase().includes(want));
        if (!s) throw new NutritionError("invalid", `${food.name} has no serving "${item.unit}"; use one of: ${[...food.servings.map((x) => x.label), "g"].join(", ")}.`);
        unit = { label: s.label, grams: s.grams };
      } else if (food.servings[0]) unit = { label: food.servings[0].label, grams: food.servings[0].grams };
      else {
        unit = { label: "g", grams: 1 };
        if (item.amount === undefined) amount = 100;
      }
      return { food, name: item.name?.trim() || food.name, brand: food.brand, amount, unit, per100: food.per100, base: null, nutrients: computeNutrients(amount, unit, food.per100, null) };
    }
    if (!item.name) throw new NutritionError("invalid", "Each item needs a foodId or a name with its nutrients.");
    const total = withEnergy(cleanNutrients(item.nutrients ?? {}));
    if (total.kcal === undefined) throw new NutritionError("invalid", `Give "${item.name}" its calories (or its protein, carbs and fat).`);
    const amount = item.amount ?? 1;
    const grams = item.grams ?? null;
    // the numbers given are for the whole amount: one unit's are those over the amount
    const unit: Unit = grams ? { label: "g", grams: 1 } : { label: item.unit?.trim() || "serving", grams: null };
    const n = grams ? grams : amount;
    const base = scale(total, 1 / n);
    return { food: null, name: item.name.trim(), brand: item.brand?.trim() || null, amount: n, unit, per100: grams ? scale(total, 100 / grams) : null, base: grams ? null : base, nutrients: total };
  }

  // ───── The diary

  entry(usr: string, entryId: string): Entry | null {
    const r = this.db(usr).prepare("SELECT * FROM entries WHERE id = ?").get(entryId) as EntryRow | undefined;
    return r ? rowToEntry(r) : null;
  }

  entries(usr: string, d: string): Entry[] {
    return (this.db(usr).prepare("SELECT * FROM entries WHERE day = ? ORDER BY pos, created_at").all(d) as EntryRow[]).map(rowToEntry);
  }

  /** Log one or more things eaten. */
  log(usr: string, input: LogInput, via: Via, photo?: string | null): Entry[] {
    const s = this.settings(usr);
    const now = this.now(usr);
    const d = input.day ?? now.day;
    const [h, m] = (input.time ?? now.time).split(":").map(Number);
    const meal = input.meal && s.meals.some((x) => x.id === input.meal) ? input.meal : mealAt(h, m, s.meals);
    if (input.meal && !s.meals.some((x) => x.id === input.meal)) throw new NutritionError("invalid", `No meal "${input.meal}"; the meals are ${s.meals.map((x) => x.id).join(", ")}.`);
    const db = this.db(usr);
    const ids: string[] = [];
    tx(db, () => {
      let pos = ((db.prepare("SELECT max(pos) AS p FROM entries WHERE day = ? AND meal = ?").get(d, meal) as { p: number | null }).p ?? 0) + 1;
      for (const item of input.items) {
        const r = this.resolve(usr, item);
        const eid = id();
        const t = this.clock.now();
        const source = r.food ? (r.food.kind === "recipe" ? "recipe" : "food") : (input.source ?? (via === "agent" ? "ai" : "quick"));
        db.prepare(
          `INSERT INTO entries (id, day, meal, time, pos, name, brand, food_id, amount, unit, unit_grams, per100, base, nutrients, source, note, photo, created_via, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          eid, d, meal, input.time ?? null, pos++, r.name, r.brand, r.food?.id ?? null, r.amount, r.unit.label, r.unit.grams,
          r.per100 ? JSON.stringify(r.per100) : null, r.base ? JSON.stringify(r.base) : null, JSON.stringify(r.nutrients),
          source, item.note ?? null, photo ?? null, via, t, t,
        );
        if (r.food && (r.food.source === "usda" || r.food.source === "off")) this.catalog.bump(r.food.id);
        ids.push(eid);
      }
    });
    this.changed(usr, "diary");
    return ids.map((i) => this.entry(usr, i)!);
  }

  updateEntry(usr: string, entryId: string, patch: EntryPatch): Entry {
    const db = this.db(usr);
    const r = db.prepare("SELECT * FROM entries WHERE id = ?").get(entryId) as EntryRow | undefined;
    if (!r) throw new NutritionError("not_found");
    const s = this.settings(usr);
    if (patch.meal && !s.meals.some((x) => x.id === patch.meal)) throw new NutritionError("invalid", "No such meal.");
    let unit: Unit = { label: r.unit, grams: r.unit_grams };
    let per100 = r.per100 ? cleanNutrients(json(r.per100)) : null;
    let base = r.base ? cleanNutrients(json(r.base)) : null;
    if (patch.unit !== undefined && patch.unit !== r.unit) {
      const food = r.food_id ? this.food(usr, r.food_id) : null;
      if (/^(g|ml)$/i.test(patch.unit) && per100) unit = { label: patch.unit.toLowerCase(), grams: 1 };
      else if (food) {
        const sv = food.servings.find((x) => x.label === patch.unit);
        if (!sv) throw new NutritionError("invalid", "No such serving.");
        unit = { label: sv.label, grams: sv.grams };
      } else unit = { label: patch.unit, grams: unit.grams };
    }
    const amount = patch.amount ?? r.amount;
    if (patch.nutrients) {
      // new numbers for the whole entry (a quick add or an estimate corrected)
      const total = withEnergy(cleanNutrients(patch.nutrients));
      if (unit.grams) per100 = scale(total, 100 / (amount * unit.grams));
      else base = scale(total, 1 / amount);
    }
    const nutrients = computeNutrients(amount, unit, per100, base);
    db.prepare(
      `UPDATE entries SET day = ?, meal = ?, time = ?, amount = ?, unit = ?, unit_grams = ?, per100 = ?, base = ?, nutrients = ?, name = ?, note = ?, updated_at = ? WHERE id = ?`,
    ).run(
      patch.day ?? r.day, patch.meal ?? r.meal, patch.time === undefined ? r.time : patch.time, amount, unit.label, unit.grams,
      per100 ? JSON.stringify(per100) : null, base ? JSON.stringify(base) : null, JSON.stringify(nutrients),
      patch.name ?? r.name, patch.note === undefined ? r.note : patch.note, this.clock.now(), entryId,
    );
    this.changed(usr, "diary");
    return this.entry(usr, entryId)!;
  }

  deleteEntries(usr: string, entryIds: string[]): number {
    const db = this.db(usr);
    let n = 0;
    tx(db, () => {
      for (const e of entryIds) {
        const r = db.prepare("SELECT photo FROM entries WHERE id = ?").get(e) as { photo: string | null } | undefined;
        if (!r) continue;
        db.prepare("DELETE FROM entries WHERE id = ?").run(e);
        n++;
        if (r.photo && !(db.prepare("SELECT 1 FROM entries WHERE photo = ?").get(r.photo))) this.removePhotoFile(usr, r.photo);
      }
    });
    if (!n) throw new NutritionError("not_found");
    this.changed(usr, "diary");
    return n;
  }

  /** Copy a day's meal (or the whole day) onto another day: the same items, new entries. */
  copy(usr: string, from: { day: string; meal?: string }, to: { day: string; meal?: string }, via: Via): Entry[] {
    const src = this.entries(usr, from.day).filter((e) => !from.meal || e.meal === from.meal);
    if (!src.length) throw new NutritionError("not_found", "There's nothing to copy there.");
    return this.copyRows(usr, src.map((e) => e.id), to, via);
  }

  /** Copy chosen entries (a recent food logged again, a swipe to today) onto a day and meal. */
  copyEntries(usr: string, entryIds: string[], to: { day: string; meal?: string }, via: Via): Entry[] {
    const db = this.db(usr);
    if (!entryIds.length || entryIds.some((e) => !db.prepare("SELECT 1 FROM entries WHERE id = ?").get(e))) throw new NutritionError("not_found");
    return this.copyRows(usr, entryIds, to, via);
  }

  private copyRows(usr: string, ids: string[], to: { day: string; meal?: string }, via: Via): Entry[] {
    if (to.meal && !this.settings(usr).meals.some((m) => m.id === to.meal)) throw new NutritionError("invalid", "No such meal.");
    const src = ids.map((i) => ({ id: i }));
    const db = this.db(usr);
    const out: string[] = [];
    tx(db, () => {
      for (const e of src) {
        const r = db.prepare("SELECT * FROM entries WHERE id = ?").get(e.id) as EntryRow;
        const nid = id();
        const t = this.clock.now();
        const meal = to.meal ?? r.meal;
        const pos = ((db.prepare("SELECT max(pos) AS p FROM entries WHERE day = ? AND meal = ?").get(to.day, meal) as { p: number | null }).p ?? 0) + 1;
        db.prepare(
          `INSERT INTO entries (id, day, meal, time, pos, name, brand, food_id, amount, unit, unit_grams, per100, base, nutrients, source, note, photo, created_via, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        ).run(nid, to.day, meal, pos, r.name, r.brand, r.food_id, r.amount, r.unit, r.unit_grams, r.per100, r.base, r.nutrients, r.source, r.note, via, t, t);
        out.push(nid);
      }
    });
    this.changed(usr, "diary");
    return out.map((i) => this.entry(usr, i)!);
  }

  /** Move entries to another meal or day, in the order given. */
  move(usr: string, entryIds: string[], to: { day?: string; meal?: string }) {
    const db = this.db(usr);
    const s = this.settings(usr);
    if (to.meal && !s.meals.some((m) => m.id === to.meal)) throw new NutritionError("invalid", "No such meal.");
    tx(db, () => {
      entryIds.forEach((e, i) => {
        const r = db.prepare("SELECT day, meal FROM entries WHERE id = ?").get(e) as { day: string; meal: string } | undefined;
        if (!r) throw new NutritionError("not_found");
        db.prepare("UPDATE entries SET day = ?, meal = ?, pos = ?, updated_at = ? WHERE id = ?").run(to.day ?? r.day, to.meal ?? r.meal, i + 1, this.clock.now(), e);
      });
    });
    this.changed(usr, "diary");
  }

  /** A day's flag (complete: everything eaten is logged; the coach leaves incomplete days out) and its note. */
  setDay(usr: string, d: string, patch: { complete?: boolean | null; note?: string | null }) {
    const db = this.db(usr);
    const r = db.prepare("SELECT * FROM days WHERE day = ?").get(d) as { complete: number | null; note: string | null } | undefined;
    const complete = patch.complete === undefined ? (r?.complete ?? null) : patch.complete === null ? null : patch.complete ? 1 : 0;
    const note = patch.note === undefined ? (r?.note ?? null) : patch.note?.trim() || null;
    db.prepare("INSERT INTO days (day, complete, note) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET complete = excluded.complete, note = excluded.note").run(d, complete, note);
    this.changed(usr, "diary");
  }

  dayFlags(usr: string, d: string): { complete: boolean | null; note: string | null } {
    const r = this.db(usr).prepare("SELECT complete, note FROM days WHERE day = ?").get(d) as { complete: number | null; note: string | null } | undefined;
    return { complete: r?.complete === null || r?.complete === undefined ? null : !!r.complete, note: r?.note ?? null };
  }

  // ───── Recipes

  saveRecipe(usr: string, input: RecipeInput, via: Via, recipeId?: string): MyFood {
    if (input.idea && !ideaOf(input.idea)) throw new NutritionError("invalid", `No built-in recipe "${input.idea}".`);
    const before = recipeId ? (this.food(usr, recipeId) as MyFood | null)?.cooking : null;
    const { steps = before?.steps, category = before?.category, fridgeDays = before?.fridgeDays, freezerDays = before?.freezerDays, idea = before?.idea } = input;
    const cooking = JSON.stringify({ steps, category, fridgeDays, freezerDays, idea } satisfies Cooking);
    const ingredients: Ingredient[] = input.ingredients.map((i) => {
      const r = this.resolve(usr, i);
      return { foodId: r.food?.id ?? null, name: r.name, amount: r.amount, unit: r.unit, grams: r.unit.grams ? r.amount * r.unit.grams : null, nutrients: r.nutrients };
    });
    const total = add(...ingredients.map((i) => i.nutrients));
    const weighed = ingredients.length && ingredients.every((i) => i.grams !== null) ? ingredients.reduce((a, i) => a + (i.grams ?? 0), 0) : null;
    const yieldGrams = input.yieldGrams ?? weighed ?? input.servings * 100;
    const per100 = scale(total, 100 / yieldGrams);
    const servings: Serving[] = [{ label: "1 serving", grams: Math.round((yieldGrams / input.servings) * 10) / 10 }];
    const db = this.db(usr);
    const now = this.clock.now();
    const rid = recipeId ? recipeId.replace(/^recipe:/, "") : id();
    if (recipeId) {
      const r = db.prepare("UPDATE my_foods SET name = ?, per100 = ?, servings = ?, ingredients = ?, yield_grams = ?, recipe_servings = ?, notes = ?, cooking = ?, updated_at = ? WHERE id = ? AND kind = 'recipe'").run(input.name, JSON.stringify(per100), JSON.stringify(servings), JSON.stringify(ingredients), input.yieldGrams ?? null, input.servings, input.notes ?? null, cooking, now, rid);
      if (!r.changes) throw new NutritionError("not_found");
    } else
      db.prepare("INSERT INTO my_foods (id, kind, name, per100, servings, ingredients, yield_grams, recipe_servings, notes, cooking, created_via, created_at, updated_at) VALUES (?, 'recipe', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        rid, input.name, JSON.stringify(per100), JSON.stringify(servings), JSON.stringify(ingredients), input.yieldGrams ?? null, input.servings, input.notes ?? null, cooking, via, now, now,
      );
    this.changed(usr, "foods");
    return this.food(usr, `recipe:${rid}`) as MyFood;
  }

  /** Recipe fields the screens edit one at a time: the ingredients as they are, plus or minus one. */
  recipeAsInput(r: MyFood): RecipeInput {
    return {
      ...r.cooking,
      name: r.name,
      servings: r.makes ?? 1,
      yieldGrams: r.yieldGrams,
      notes: r.notes,
      ingredients: (r.ingredients ?? []).map((i) =>
        i.foodId ? { foodId: i.foodId, amount: i.amount, unit: i.unit.label } : { name: i.name, amount: i.amount, unit: i.unit.label, nutrients: i.nutrients as Record<string, number> },
      ),
    };
  }

  // ───── Saved meals

  savedMeals(usr: string): SavedMeal[] {
    return (this.db(usr).prepare("SELECT * FROM meals ORDER BY lower(name)").all() as { id: string; name: string; items: string; notes: string | null }[]).map((r) => {
      const items = (json(r.items) as ItemInput[] | null) ?? [];
      const n = add(...items.map((i) => this.resolved(usr, i)?.nutrients ?? {}));
      const g = (v: number | undefined) => Math.round((v ?? 0) * 10) / 10;
      return { id: r.id, name: r.name, items, kcal: Math.round(n.kcal ?? 0), protein: g(n.protein), carbs: g(n.carbs), fat: g(n.fat), notes: r.notes };
    });
  }

  /** What an item is now, or null when its food is gone. */
  private resolved(usr: string, i: ItemInput) {
    try {
      return this.resolve(usr, i);
    } catch {
      return null;
    }
  }

  savedMeal(usr: string, mealId: string): SavedMealDetail {
    const m = this.savedMeals(usr).find((x) => x.id === mealId);
    if (!m) throw new NutritionError("not_found");
    const parts = m.items.map((i) => this.resolved(usr, i)).filter((r) => r !== null);
    const recipes = parts.map((r) => r.food).filter((f): f is MyFood => !!f && "ingredients" in f && f.kind === "recipe");
    return {
      ...m,
      parts: parts.map((r) => ({ foodId: r.food?.id ?? null, name: r.name, amount: r.amount, unit: r.unit, kcal: Math.round(r.nutrients.kcal ?? 0), recipe: r.food?.kind === "recipe" })),
      recipes: [...new Map(recipes.map((f) => [f.id, { id: f.id, name: f.name, notes: f.notes }])).values()],
    };
  }

  updateSavedMeal(usr: string, mealId: string, patch: { name?: string; notes?: string | null; items?: ItemInput[] }): SavedMealDetail {
    const m = this.savedMeal(usr, mealId);
    for (const i of patch.items ?? []) this.resolve(usr, i);
    this.db(usr).prepare("UPDATE meals SET name = ?, notes = ?, items = ?, updated_at = ? WHERE id = ?").run(patch.name ?? m.name, patch.notes === undefined ? m.notes : patch.notes?.trim() || null, JSON.stringify(patch.items ?? m.items), this.clock.now(), mealId);
    this.changed(usr, "foods");
    return this.savedMeal(usr, mealId);
  }

  /** A meal to log again made from a list of items, nothing in the diary (a meal plan's). */
  createMeal(usr: string, name: string, items: ItemInput[], notes: string | null = null): SavedMeal {
    for (const i of items) this.resolve(usr, i);
    return this.keepMeal(usr, name, items, notes);
  }

  /** Save a day's meal as a meal to log again. */
  saveMeal(usr: string, name: string, from: { day: string; meal: string } | { entryIds: string[] }): SavedMeal {
    const src = "entryIds" in from ? from.entryIds.map((e) => this.entry(usr, e)).filter((e): e is Entry => e !== null) : this.entries(usr, from.day).filter((e) => e.meal === from.meal);
    if (!src.length) throw new NutritionError("not_found", "There's nothing in that meal.");
    const items: ItemInput[] = src.map((e) =>
      e.foodId && this.food(usr, e.foodId)
        ? { foodId: e.foodId, amount: e.amount, unit: e.unit.label }
        : { name: e.name, amount: e.amount, unit: e.unit.label, grams: e.unit.grams ? e.amount * e.unit.grams : undefined, nutrients: e.nutrients as Record<string, number> },
    );
    return this.keepMeal(usr, name, items);
  }

  private keepMeal(usr: string, name: string, items: ItemInput[], notes: string | null = null): SavedMeal {
    const mid = id();
    const now = this.clock.now();
    this.db(usr).prepare("INSERT INTO meals (id, name, items, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(mid, name.trim().slice(0, 80) || "Meal", JSON.stringify(items), notes?.trim() || null, now, now);
    this.changed(usr, "foods");
    return this.savedMeals(usr).find((m) => m.id === mid)!;
  }

  deleteSavedMeal(usr: string, mealId: string) {
    const r = this.db(usr).prepare("DELETE FROM meals WHERE id = ?").run(mealId);
    if (!r.changes) throw new NutritionError("not_found");
    const p = this.storedPlan(usr);
    if (p.items.some((i) => i.savedMealId === mealId)) this.keepPlan(usr, { ...p, items: p.items.filter((i) => i.savedMealId !== mealId) });
    this.changed(usr, "foods");
  }

  // ───── The meal plan

  private meta<T>(usr: string, key: string): T | null {
    const r = this.db(usr).prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return r ? (json(r.value) as T | null) : null;
  }

  private setMeta(usr: string, key: string, value: unknown) {
    this.db(usr).prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  private storedPlan(usr: string): StoredPlan {
    return { items: [], prep: [], tips: [], ...this.meta<Partial<StoredPlan>>(usr, "meal_plan") };
  }

  private keepPlan(usr: string, p: StoredPlan) {
    this.setMeta(usr, "meal_plan", p);
  }

  /** The week as planned: each day's meals in the order the person eats them, and what they add up to. */
  mealPlan(usr: string): MealPlan {
    const p = this.storedPlan(usr);
    const saved = new Map(this.savedMeals(usr).map((m) => [m.id, m]));
    const order = this.settings(usr).meals.map((m) => m.id);
    const days = Array.from({ length: 7 }, (_, k) => {
      const items = p.items
        .filter((i) => i.weekday === k + 1 && saved.has(i.savedMealId) && order.includes(i.meal))
        .sort((a, b) => order.indexOf(a.meal) - order.indexOf(b.meal))
        .map((i) => {
          const m = saved.get(i.savedMealId)!;
          return { id: i.id, meal: i.meal, savedMealId: m.id, name: m.name, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat };
        });
      const total = (key: "kcal" | "protein" | "carbs" | "fat") => Math.round(items.reduce((a, i) => a + i[key], 0));
      return { weekday: k + 1, kcal: total("kcal"), protein: total("protein"), carbs: total("carbs"), fat: total("fat"), items };
    });
    return { weekday: weekdayOf(this.today(usr)), empty: days.every((d) => !d.items.length), days, prep: [...p.prep].sort((a, b) => a.weekday - b.weekday), tips: p.tips };
  }

  private planItems(usr: string, given: PlanInput["items"], via: Via = "app"): PlanItem[] {
    const input = given.map((i) => (i.savedMealId.startsWith("recipe:") || ideaOf(i.savedMealId) ? { ...i, savedMealId: this.mealOfRecipe(usr, i.savedMealId, via).id } : i));
    const saved = new Set(this.savedMeals(usr).map((m) => m.id));
    const meals = new Set(this.settings(usr).meals.map((m) => m.id));
    return input.flatMap((i) => {
      if (!saved.has(i.savedMealId)) throw new NutritionError("not_found", `No saved meal ${i.savedMealId}.`);
      if (!meals.has(i.meal)) throw new NutritionError("invalid", `No meal "${i.meal}": use one of ${[...meals].join(", ")}.`);
      return [...new Set(i.weekdays)].map((weekday) => ({ id: id(), weekday, meal: i.meal, savedMealId: i.savedMealId }));
    });
  }

  /** The whole week at once; `prep` and `tips` left out stay as they are. */
  setMealPlan(usr: string, input: PlanInput): MealPlan {
    const p = this.storedPlan(usr);
    this.keepPlan(usr, { items: this.planItems(usr, input.items), prep: input.prep ?? p.prep, tips: input.tips ?? p.tips });
    this.setMeta(usr, "shopping_done", []);
    this.changed(usr, "foods");
    return this.mealPlan(usr);
  }

  addToPlan(usr: string, input: z.infer<typeof PlanItemInput>): MealPlan {
    return this.changePlan(usr, { add: [input], remove: [] });
  }

  /** Some planned meals taken off and others put on, all or nothing. */
  changePlan(usr: string, { add, remove }: { add: z.infer<typeof PlanItemInput>[]; remove: string[] }): MealPlan {
    const p = this.storedPlan(usr);
    if (remove.some((r) => !p.items.some((i) => i.id === r))) throw new NutritionError("not_found");
    const items = p.items.filter((i) => !remove.includes(i.id));
    for (const n of this.planItems(usr, add)) if (!items.some((i) => i.weekday === n.weekday && i.meal === n.meal && i.savedMealId === n.savedMealId)) items.push(n);
    this.keepPlan(usr, { ...p, items });
    this.changed(usr, "foods");
    return this.mealPlan(usr);
  }

  removeFromPlan(usr: string, itemId: string) {
    this.changePlan(usr, { add: [], remove: [itemId] });
  }

  /** What a day's plan still has to eat: its meals without the ones already in the diary. A day that's over has none. */
  plannedOn(usr: string, d: string, entries: Entry[]): PlannedMeal[] {
    if (d < this.today(usr)) return [];
    const items = this.mealPlan(usr).days[weekdayOf(d) - 1].items;
    if (!items.length) return [];
    const saved = new Map(this.savedMeals(usr).map((m) => [m.id, m]));
    const eaten = (p: PlannedMeal) => saved.get(p.savedMealId)!.items.every((i) => entries.some((e) => e.meal === p.meal && (i.foodId ? e.foodId === i.foodId : e.name === i.name)));
    return items.filter((p) => !eaten(p));
  }

  /** Foods added up, each once, in a shop's order; a recipe is taken apart into its ingredients. */
  private basket(usr: string, items: ItemInput[], done: Set<string>): ShoppingItem[] {
    const all = new Map<string, { name: string; aisle: Aisle; uses: { amount: number; unit: string; grams: number | null }[] }>();
    const put = (foodId: string | null, name: string, category: string | null | undefined, amount: number, unit: Unit) => {
      const key = foodId ?? name.toLowerCase();
      const it = all.get(key) ?? { name: shopName(foodId) ?? name, aisle: aisleOf(category), uses: [] };
      it.uses.push({ amount, unit: unit.label, grams: unit.grams ? amount * unit.grams : null });
      all.set(key, it);
    };
    for (const i of items) {
      const r = this.resolved(usr, i);
      if (!r) continue;
      const f = r.food;
      if (f && "ingredients" in f && f.ingredients?.length) {
        const part = r.unit.grams ? (r.amount * r.unit.grams) / ((f.servings[0]?.grams ?? 100) * (f.makes ?? 1)) : r.amount / (f.makes ?? 1);
        for (const g of f.ingredients) put(g.foodId, g.name, g.foodId ? this.food(usr, g.foodId)?.category : null, g.amount * part, g.unit);
      } else put(f?.id ?? null, r.name, f?.category, r.amount, r.unit);
    }
    return [...all]
      .map(([key, it]) => {
        const grams = it.uses.every((x) => x.grams !== null) ? Math.round(it.uses.reduce((a, x) => a + x.grams!, 0)) : null;
        const oneUnit = it.uses.every((x) => x.unit === it.uses[0].unit);
        // one way of counting it stays; two (a cup here, grams there) are added up as weight
        const [amount, unit] = oneUnit || grams === null ? [it.uses.filter((x) => x.unit === it.uses[0].unit).reduce((a, x) => a + x.amount, 0), it.uses[0].unit] : [grams, "g"];
        return { key, name: it.name, aisle: it.aisle, amount: kitchen(amount), unit, grams, done: done.has(key) };
      })
      .sort((a, b) => AISLES.indexOf(a.aisle) - AISLES.indexOf(b.aisle) || a.name.localeCompare(b.name));
  }

  /** What the week's plan needs, or the meal prep. */
  shoppingList(usr: string, list: ShoppingFor = "week"): ShoppingItem[] {
    if (list === "prep") {
      const p = this.storedPrep(usr);
      return this.basket(usr, p.items.map((i) => ({ foodId: i.recipeId, amount: i.portions, unit: "1 serving" })), new Set(p.bought));
    }
    const saved = new Map(this.savedMeals(usr).map((m) => [m.id, m]));
    return this.basket(usr, this.mealPlan(usr).days.flatMap((d) => d.items).flatMap((p) => saved.get(p.savedMealId)!.items), new Set(this.meta<string[]>(usr, "shopping_done") ?? []));
  }

  tickShopping(usr: string, key: string, on: boolean, list: ShoppingFor = "week") {
    const items = this.shoppingList(usr, list);
    this.keepBought(usr, list, items.filter((i) => (i.key === key ? on : i.done)).map((i) => i.key));
  }

  clearShopping(usr: string, list: ShoppingFor = "week") {
    this.keepBought(usr, list, []);
  }

  private keepBought(usr: string, list: ShoppingFor, bought: string[]) {
    if (list === "prep") this.setMeta(usr, "meal_prep", { ...this.storedPrep(usr), bought });
    else this.setMeta(usr, "shopping_done", bought);
    this.changed(usr, "foods");
  }

  // ───── The recipes as a gallery: the person's own, then the built-in ones they don't have

  private ideaViews = new Map<string, RecipeView>();

  private view(usr: string, r: { name: string; makes: number; per: Nutrients; cooking: Cooking; notes: string | null; ingredients: { foodId: string | null; name: string; amount: number; unit: string }[] }, portions: number): Omit<RecipeView, "id" | "idea" | "image" | "ownPhoto"> {
    const factor = portions / r.makes;
    const said = r.cooking.steps?.length ? { steps: r.cooking.steps, tips: r.notes } : parseSteps(r.notes);
    const [one] = said.steps.length ? [weave([{ id: "r", name: r.name, factor, steps: said.steps }])] : [null];
    const g = (n: number | undefined) => Math.round((n ?? 0) * 10) / 10;
    return {
      name: r.name, category: r.cooking.category ?? "main", makes: r.makes, portions,
      kcal: Math.round(r.per.kcal ?? 0), protein: g(r.per.protein), carbs: g(r.per.carbs), fat: g(r.per.fat),
      minutes: one?.minutes ?? 0, hands: one?.hands ?? 0,
      fridgeDays: r.cooking.fridgeDays ?? KEEPS.fridge, freezerDays: r.cooking.freezerDays ?? KEEPS.freezer,
      ingredients: r.ingredients.map((i) => ({ name: shopName(i.foodId) ?? i.name, amount: kitchen(i.amount * factor), unit: i.unit })),
      steps: said.steps.map((s) => ({ ...s, text: scaleText(s.text, factor) })),
      tips: said.tips,
    };
  }

  ideaView(usr: string, slug: string, portions?: number): RecipeView {
    const known = this.ideaViews.get(`${slug}/${portions ?? ""}`);
    if (known) return known;
    const i = ideaOf(slug);
    if (!i) throw new NutritionError("not_found");
    const parts = i.ingredients.map((x) => this.resolved(usr, x)).filter((x) => x !== null);
    const v: RecipeView = {
      id: null, idea: slug, image: pictureOf(slug), ownPhoto: false,
      ...this.view(usr, { name: i.name, makes: i.servings, per: scale(add(...parts.map((p) => p.nutrients)), 1 / i.servings), cooking: i, notes: i.notes ?? null, ingredients: parts.map((p) => ({ foodId: p.food?.id ?? null, name: p.name, amount: p.amount, unit: p.unit.label })) }, portions ?? i.servings),
    };
    if (this.ideaViews.size < 400) this.ideaViews.set(`${slug}/${portions ?? ""}`, v);
    return v;
  }

  recipe(usr: string, recipeId: string): MyFood {
    const f = this.food(usr, recipeId.startsWith("recipe:") ? recipeId : `recipe:${recipeId}`);
    if (!f || !("ingredients" in f) || f.kind !== "recipe" || f.archived) throw new NutritionError("not_found", `No recipe ${recipeId}.`);
    return f;
  }

  recipeView(usr: string, recipeId: string, portions?: number): RecipeView {
    const r = this.recipe(usr, recipeId);
    const makes = r.makes ?? 1;
    return {
      id: r.id, idea: r.cooking?.idea ?? null, image: r.image, ownPhoto: !!r.ownPhoto,
      ...this.view(usr, { name: r.name, makes, per: scale(r.per100, (r.servings[0]?.grams ?? 100) / 100), cooking: r.cooking ?? {}, notes: r.notes, ingredients: (r.ingredients ?? []).map((i) => ({ ...i, unit: i.unit.label })) }, portions ?? makes),
    };
  }

  /** The built-in recipes the person hasn't made theirs. */
  ideas(usr: string): Idea[] {
    const mine = new Set(this.myFoods(usr, "recipe").map((r) => r.cooking?.idea));
    return IDEAS.filter((i) => !mine.has(i.slug));
  }

  gallery(usr: string): GalleryItem[] {
    const own = this.myFoods(usr, "recipe").map((r) => this.recipeView(usr, r.id));
    return [...own, ...this.ideas(usr).map((i) => this.ideaView(usr, i.slug))].map((v) => ({
      key: v.id ?? v.idea!, id: v.id, idea: v.idea, name: v.name, category: v.category, image: v.image, kcal: v.kcal, protein: v.protein, minutes: v.minutes, hands: v.hands, freezerDays: v.freezerDays,
    }));
  }

  /** A built-in recipe becomes the person's, to change as they like; once. */
  keepIdea(usr: string, slug: string, via: Via): MyFood {
    const had = this.myFoods(usr, "recipe").find((r) => r.cooking?.idea === slug);
    if (had) return this.recipe(usr, had.id);
    const i = ideaOf(slug);
    if (!i) throw new NutritionError("not_found", `No built-in recipe "${slug}".`);
    const { slug: _s, ...input } = i;
    return this.saveRecipe(usr, { ...input, idea: slug }, via);
  }

  /** `ref`: a recipe's id or a built-in one's name. */
  private recipeFrom(usr: string, ref: string, via: Via): MyFood {
    return ideaOf(ref) ? this.keepIdea(usr, ref, via) : this.recipe(usr, ref);
  }

  /** The person's own picture of a recipe; null goes back to the built-in one, if it has one. */
  setRecipePhoto(usr: string, recipeId: string, bytes: Uint8Array | null): MyFood {
    const r = this.recipe(usr, recipeId);
    const name = bytes ? this.savePhoto(usr, bytes) : null;
    this.db(usr).prepare("UPDATE my_foods SET photo = ?, updated_at = ? WHERE id = ?").run(name, this.clock.now(), r.id.slice("recipe:".length));
    if (r.ownPhoto) this.removePhotoFile(usr, r.ownPhoto);
    this.changed(usr, "foods");
    return this.recipe(usr, r.id);
  }

  /** The saved meal that is one serving of a recipe (what the week's plan holds), made when there is none. */
  mealOfRecipe(usr: string, ref: string, via: Via): SavedMeal {
    const r = this.recipeFrom(usr, ref, via);
    return this.savedMeals(usr).find((m) => m.items.length === 1 && m.items[0].foodId === r.id && (m.items[0].amount ?? 1) === 1 && !m.items[0].grams) ?? this.keepMeal(usr, r.name, [{ foodId: r.id, amount: 1, unit: "1 serving" }]);
  }

  // ───── Meal prep

  private storedPrep(usr: string): StoredPrep {
    const today = this.today(usr);
    return { start: addDays(today, 1), days: 5, before: true, freeze: true, items: [], done: [], bought: [], ...this.meta<Partial<StoredPrep>>(usr, "meal_prep") };
  }

  /** Whatever changes what is cooked starts its cooking ticks again; what is bought stays bought. */
  private keepPrep(usr: string, p: StoredPrep): MealPrep {
    this.setMeta(usr, "meal_prep", { ...p, done: [] });
    this.changed(usr, "foods");
    return this.mealPrep(usr);
  }

  /** Lunch and dinner in turn, breakfast and snacks where they belong. */
  private prepMeal(usr: string, r: MyFood, items: PrepItem[]): string {
    const meals = this.settings(usr).meals.map((m) => m.id);
    const want = r.cooking?.category === "breakfast" ? "breakfast" : r.cooking?.category === "snack" ? "snacks" : items.some((i) => i.meal === "lunch") && !items.some((i) => i.meal === "dinner") ? "dinner" : "lunch";
    return meals.includes(want) ? want : meals[0];
  }

  setPrep(usr: string, input: PrepInput, via: Via): MealPrep {
    const items: PrepItem[] = [];
    for (const i of input.items) {
      const r = this.recipeFrom(usr, i.recipe, via);
      if (i.meal && !this.settings(usr).meals.some((m) => m.id === i.meal)) throw new NutritionError("invalid", `No meal "${i.meal}".`);
      items.push({ id: id(), recipeId: r.id, portions: i.portions ?? input.days, meal: i.meal ?? this.prepMeal(usr, r, items) });
    }
    return this.keepPrep(usr, { ...input, items, done: [], bought: [] });
  }

  /** The period or how it's kept. Other days: the portions follow. */
  changePrep(usr: string, patch: Partial<Pick<PrepInput, "start" | "days" | "before" | "freeze">>): MealPrep {
    const p = this.storedPrep(usr);
    const days = patch.days ?? p.days;
    const items = days === p.days ? p.items : p.items.map(({ on: _on, ...i }) => ({ ...i, portions: Math.min(60, Math.max(1, Math.round((i.portions * days) / p.days))) }));
    return this.keepPrep(usr, { ...p, ...patch, items });
  }

  addToPrep(usr: string, ref: string, via: Via): MealPrep {
    const p = this.storedPrep(usr);
    const r = this.recipeFrom(usr, ref, via);
    if (p.items.some((i) => i.recipeId === r.id)) return this.mealPrep(usr);
    if (p.items.length >= 12) throw new NutritionError("invalid");
    return this.keepPrep(usr, { ...p, items: [...p.items, { id: id(), recipeId: r.id, portions: p.days, meal: this.prepMeal(usr, r, p.items) }] });
  }

  /** A dish's portions or meal, or another recipe in its place. */
  changePrepItem(usr: string, itemId: string, patch: { portions?: number; meal?: string; recipe?: string }, via: Via): MealPrep {
    const p = this.storedPrep(usr);
    if (!p.items.some((i) => i.id === itemId)) throw new NutritionError("not_found");
    if (patch.meal && !this.settings(usr).meals.some((m) => m.id === patch.meal)) throw new NutritionError("invalid");
    const recipeId = patch.recipe ? this.recipeFrom(usr, patch.recipe, via).id : undefined;
    return this.keepPrep(usr, {
      ...p,
      items: p.items.map(({ on, ...i }) => (i.id !== itemId ? { ...i, on } : { ...i, portions: patch.portions ?? i.portions, meal: patch.meal ?? i.meal, recipeId: recipeId ?? i.recipeId, on: patch.portions === undefined || patch.portions === i.portions ? on : undefined })),
    });
  }

  removeFromPrep(usr: string, itemId: string): MealPrep {
    const p = this.storedPrep(usr);
    if (!p.items.some((i) => i.id === itemId)) throw new NutritionError("not_found");
    return this.keepPrep(usr, { ...p, items: p.items.filter((i) => i.id !== itemId) });
  }

  tickPrep(usr: string, stepId: string, on: boolean) {
    const p = this.storedPrep(usr);
    this.setMeta(usr, "meal_prep", { ...p, done: on ? [...new Set([...p.done, stepId])].slice(-400) : p.done.filter((k) => k !== stepId) });
    this.changed(usr, "foods");
  }

  /** The dishes from the week's plan: every recipe it has on those days, as often as it has it. */
  prepFromPlan(usr: string): MealPrep {
    const p = this.storedPrep(usr);
    const week = this.mealPlan(usr).days;
    const saved = new Map(this.savedMeals(usr).map((m) => [m.id, m]));
    const items: PrepItem[] = [];
    for (let k = 0; k < p.days; k++)
      for (const planned of week[weekdayOf(addDays(p.start, k)) - 1].items)
        for (const i of saved.get(planned.savedMealId)!.items) {
          if (!i.foodId?.startsWith("recipe:") || !this.food(usr, i.foodId)) continue;
          const it = items.find((x) => x.recipeId === i.foodId) ?? { id: id(), recipeId: i.foodId, portions: 0, meal: planned.meal, on: [] };
          if (!it.portions) items.push(it);
          for (let n = Math.max(1, Math.round(i.unit && /serving/i.test(i.unit) ? (i.amount ?? 1) : 1)); n > 0; n--) {
            it.portions++;
            it.on!.push(k);
          }
        }
    if (!items.length) throw new NutritionError("not_found", "The meal plan has no recipes on those days.");
    return this.keepPrep(usr, { ...p, items: items.slice(0, 12) });
  }

  /** The days (from the first) each portion of a dish is eaten: spread over the period, as many a day as it takes. */
  private eatenOn(i: PrepItem, days: number): { offset: number; portions: number }[] {
    const a = Math.ceil(i.portions / days);
    const on = i.on?.length === i.portions ? i.on : Array.from({ length: i.portions }, (_, k) => Math.floor(k / a));
    return [...new Set(on)].map((offset) => ({ offset, portions: on.filter((o) => o === offset).length }));
  }

  /** The prep worked out: when to cook what, how it keeps, and each session's steps woven together. */
  mealPrep(usr: string): MealPrep {
    const p = this.storedPrep(usr);
    const items = p.items.flatMap((i) => {
      try {
        const v = this.recipeView(usr, i.recipeId);
        return [{ i, v, r: this.recipe(usr, i.recipeId), left: this.eatenOn(i, p.days) }];
      } catch {
        return []; // the recipe is gone
      }
    });
    const sessions: PrepSession[] = [];
    const done = new Set(p.done);
    for (let cook = p.before ? -1 : 0; items.some((x) => x.left.length) && sessions.length < 15; cook = Math.min(...items.flatMap((x) => x.left.map((d) => d.offset)))) {
      const batches: Batch[] = [];
      const dishes: PrepSession["dishes"] = [];
      const cut = new Map<string, { name: string; grams: number; in: number }>();
      for (const x of items.filter((y) => y.left.length)) {
        // a day at least, or a dish that keeps none would never be cooked
        const s = store(x.left, cook, Math.max(x.v.fridgeDays, cook < 0 ? 1 : 0), p.freeze ? x.v.freezerDays : 0);
        x.left = s.later;
        const portions = s.fridge + s.freezer;
        if (!portions) continue;
        const factor = portions / x.v.makes;
        const own = x.r.cooking?.steps?.length ? x.r.cooking.steps : parseSteps(x.r.notes).steps;
        batches.push({ id: x.i.id, name: x.v.name, factor, steps: own });
        dishes.push({ id: x.i.id, name: x.v.name, image: x.v.image, portions, fridge: s.fridge, freezer: s.freezer, frozen: s.frozen.map((o) => addDays(p.start, o)), eatBy: addDays(p.start, cook + Math.max(1, x.v.fridgeDays)) });
        for (const g of x.r.ingredients ?? []) {
          if (!g.foodId || !g.grams || aisleOf(this.food(usr, g.foodId)?.category) !== "produce" || /, (frozen|canned|dry)\b|juice/i.test(shopName(g.foodId) ?? g.name)) continue;
          const c = cut.get(g.foodId) ?? { name: shopName(g.foodId) ?? g.name, grams: 0, in: 0 };
          cut.set(g.foodId, { ...c, grams: c.grams + g.grams * factor, in: c.in + 1 });
        }
      }
      if (!batches.length) continue;
      const w = weave(batches);
      const key = String(cook);
      sessions.push({
        ...w, key, day: addDays(p.start, cook), heat: w.doing.find((d) => d.key === "heat")?.temp ?? null, saves: Math.max(0, w.oneByOne - w.minutes), dishes,
        together: [...cut.values()].filter((c) => c.in > 1).map((c) => ({ name: c.name, grams: kitchen(c.grams) })),
        steps: w.doing.map((d) => ({ ...d, id: `${key}:${d.key}`, done: done.has(`${key}:${d.key}`) })),
      });
    }
    const total = (k: "kcal" | "protein") => Math.round(items.reduce((a, x) => a + x.v[k] * x.i.portions, 0));
    return {
      empty: !items.length, start: p.start, end: addDays(p.start, p.days - 1), days: p.days, before: p.before, freeze: p.freeze,
      items: items.map(({ i, v }) => ({ ...i, on: i.on ?? null, name: v.name, image: v.image, kcal: v.kcal, protein: v.protein })),
      portions: items.reduce((a, x) => a + x.i.portions, 0), kcal: total("kcal"), protein: total("protein"), sessions,
    };
  }

  /** The prepared dishes on the week's plan, in place of what was at those meals on those days. */
  prepToPlan(usr: string, via: Via): MealPlan {
    const p = this.storedPrep(usr);
    const plan = this.storedPlan(usr);
    const put: PlanItem[] = [];
    // a dish taken from the plan is on it already
    for (const i of p.items.filter((x) => !x.on)) {
      const saved = this.mealOfRecipe(usr, i.recipeId, via);
      // with a second portion the same day, it takes the other main meal
      for (const d of this.eatenOn(i, p.days).filter((x) => x.offset < 7))
        for (let n = 0; n < Math.min(d.portions, 2); n++) put.push({ id: id(), weekday: weekdayOf(addDays(p.start, d.offset)), meal: n === 0 ? i.meal : i.meal === "dinner" ? "lunch" : "dinner", savedMealId: saved.id });
    }
    this.keepPlan(usr, { ...plan, items: [...plan.items.filter((o) => !put.some((n) => n.weekday === o.weekday && n.meal === o.meal)), ...put] });
    this.changed(usr, "foods");
    return this.mealPlan(usr);
  }

  logSavedMeal(usr: string, mealId: string, to: { day?: string; meal?: string }, via: Via): Entry[] {
    const m = this.savedMeals(usr).find((x) => x.id === mealId);
    if (!m) throw new NutritionError("not_found");
    return this.log(usr, { day: to.day, meal: to.meal, items: m.items, source: "quick" }, via);
  }

  // ───── Water

  addWater(usr: string, d: string, ml: number) {
    if (!(ml > -5000 && ml < 5000) || ml === 0) throw new NutritionError("invalid");
    this.db(usr).prepare("INSERT INTO water (id, day, ml, at) VALUES (?, ?, ?, ?)").run(id(), d, ml, this.clock.now());
    this.changed(usr, "diary");
    return this.water(usr, d);
  }

  water(usr: string, d: string): number {
    return Math.max(0, (this.db(usr).prepare("SELECT coalesce(sum(ml), 0) AS ml FROM water WHERE day = ?").get(d) as { ml: number }).ml);
  }

  // ───── Exercise

  addExercise(usr: string, input: { day?: string; name: string; minutes?: number | null; kcal: number; steps?: number | null }, via: Via) {
    const d = input.day ?? this.today(usr);
    if (!(input.kcal >= 0 && input.kcal < 20000)) throw new NutritionError("invalid");
    const eid = id();
    this.db(usr).prepare("INSERT INTO exercise (id, day, name, minutes, kcal, steps, created_via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(eid, d, input.name.trim().slice(0, 80) || "Exercise", input.minutes ?? null, input.kcal, input.steps ?? null, via, this.clock.now());
    this.changed(usr, "diary");
    return eid;
  }

  exercise(usr: string, d: string): { id: string; name: string; minutes: number | null; kcal: number; steps: number | null }[] {
    return this.db(usr).prepare("SELECT id, name, minutes, kcal, steps FROM exercise WHERE day = ? ORDER BY created_at").all(d) as never;
  }

  deleteExercise(usr: string, exerciseId: string) {
    if (!this.db(usr).prepare("DELETE FROM exercise WHERE id = ?").run(exerciseId).changes) throw new NutritionError("not_found");
    this.changed(usr, "diary");
  }

  // ───── The phone's health data (src/health.ts)

  /** Each day given replaces the one sent before, its weight too (never one the person typed). */
  saveHealth(usr: string, input: HealthInput): number {
    const db = this.db(usr);
    const now = this.clock.now();
    const put = db.prepare("INSERT INTO health (day, active, resting, steps, workouts, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(day) DO UPDATE SET active = excluded.active, resting = excluded.resting, steps = excluded.steps, workouts = excluded.workouts, source = excluded.source, updated_at = excluded.updated_at");
    const weigh = db.prepare("INSERT INTO weights (day, kg, body_fat, note, created_at, source) VALUES (?, ?, ?, NULL, ?, 'health') ON CONFLICT(day) DO UPDATE SET kg = excluded.kg, body_fat = excluded.body_fat WHERE weights.source = 'health'");
    const unweigh = db.prepare("DELETE FROM weights WHERE day = ? AND source = 'health'");
    tx(db, () => {
      for (const d of input.days) {
        put.run(d.day, d.activeKcal ?? null, d.restingKcal ?? null, d.steps === undefined ? null : Math.round(d.steps), JSON.stringify(d.workouts.map((w) => ({ ...w, kcal: w.kcal ?? null }))), input.source, now);
        const kg = d.weightKg !== undefined && d.weightKg > 20 && d.weightKg < 400 ? d.weightKg : null;
        const fat = d.bodyFatPct !== undefined && d.bodyFatPct > 2 && d.bodyFatPct < 70 ? d.bodyFatPct : null;
        if (kg === null) unweigh.run(d.day);
        else weigh.run(d.day, kg, fat, now);
      }
    });
    this.changed(usr, "body");
    return input.days.length;
  }

  healthBetween(usr: string, from: string, to: string): Map<string, HealthDay> {
    const rows = this.db(usr).prepare("SELECT * FROM health WHERE day >= ? AND day <= ? ORDER BY day").all(from, to) as { day: string; active: number | null; resting: number | null; steps: number | null; workouts: string; source: string; updated_at: number }[];
    return new Map(rows.map((r) => [r.day, { day: r.day, activeKcal: r.active, restingKcal: r.resting, steps: r.steps, workouts: (json(r.workouts) as Workout[] | null) ?? [], source: r.source, updatedAt: r.updated_at }]));
  }

  /** What they usually burn: the two weeks before `d`'s week, so the targets move on Mondays and not every morning. */
  usualBurn(usr: string, d: string): ReturnType<typeof usual> {
    const monday = weekOf(d);
    return usual([...this.healthBetween(usr, addDays(monday, -USUAL_DAYS), addDays(monday, -1)).values()]);
  }

  healthUpdatedAt(usr: string): number | null {
    return (this.db(usr).prepare("SELECT max(updated_at) AS at FROM health").get() as { at: number | null }).at;
  }

  /** Everything the phone sent, gone (what they typed stays). */
  deleteHealth(usr: string) {
    const db = this.db(usr);
    tx(db, () => db.exec("DELETE FROM health; DELETE FROM weights WHERE source = 'health'"));
    this.changed(usr, "body");
  }

  // ───── The body

  logWeight(usr: string, d: string, kg: number, bodyFat: number | null = null, note: string | null = null) {
    if (!(kg > 20 && kg < 400)) throw new NutritionError("invalid", "A weight between 20 and 400 kg.");
    if (bodyFat !== null && !(bodyFat > 2 && bodyFat < 70)) throw new NutritionError("invalid", "A body fat between 2 and 70 %.");
    this.db(usr).prepare("INSERT INTO weights (day, kg, body_fat, note, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day) DO UPDATE SET kg = excluded.kg, body_fat = coalesce(excluded.body_fat, weights.body_fat), note = coalesce(excluded.note, weights.note), source = NULL").run(d, kg, bodyFat, note, this.clock.now());
    this.changed(usr, "body");
  }

  deleteWeight(usr: string, d: string) {
    if (!this.db(usr).prepare("DELETE FROM weights WHERE day = ?").run(d).changes) throw new NutritionError("not_found");
    this.changed(usr, "body");
  }

  weights(usr: string, from = "0000-00-00", to = "9999-99-99"): { day: string; kg: number; bodyFat: number | null; note: string | null }[] {
    return (this.db(usr).prepare("SELECT day, kg, body_fat, note FROM weights WHERE day >= ? AND day <= ? ORDER BY day").all(from, to) as { day: string; kg: number; body_fat: number | null; note: string | null }[]).map((r) => ({ day: r.day, kg: r.kg, bodyFat: r.body_fat, note: r.note }));
  }

  latestWeight(usr: string, upTo = "9999-99-99"): { day: string; kg: number; bodyFat: number | null } | null {
    const r = this.db(usr).prepare("SELECT day, kg, body_fat FROM weights WHERE day <= ? ORDER BY day DESC LIMIT 1").get(upTo) as { day: string; kg: number; body_fat: number | null } | undefined;
    if (!r) return null;
    const bf = this.db(usr).prepare("SELECT body_fat FROM weights WHERE day <= ? AND body_fat IS NOT NULL ORDER BY day DESC LIMIT 1").get(upTo) as { body_fat: number } | undefined;
    return { day: r.day, kg: r.kg, bodyFat: bf?.body_fat ?? null };
  }

  logMeasurement(usr: string, d: string, kind: MeasurementKind, cm: number) {
    if (!MEASUREMENTS.includes(kind) || !(cm > 5 && cm < 400)) throw new NutritionError("invalid");
    const db = this.db(usr);
    db.prepare("DELETE FROM measurements WHERE day = ? AND kind = ?").run(d, kind);
    db.prepare("INSERT INTO measurements (id, day, kind, cm, created_at) VALUES (?, ?, ?, ?, ?)").run(id(), d, kind, cm, this.clock.now());
    this.changed(usr, "body");
  }

  measurements(usr: string): { id: string; day: string; kind: MeasurementKind; cm: number }[] {
    return this.db(usr).prepare("SELECT id, day, kind, cm FROM measurements ORDER BY day").all() as never;
  }

  deleteMeasurement(usr: string, mid: string) {
    if (!this.db(usr).prepare("DELETE FROM measurements WHERE id = ?").run(mid).changes) throw new NutritionError("not_found");
    this.changed(usr, "body");
  }

  // ───── Photos (a meal's, the body's): JPEG, PNG or WebP, kept in their folder, served only to them

  savePhoto(usr: string, bytes: Uint8Array): string {
    const kind = photoKind(bytes);
    if (!kind) throw new NutritionError("invalid", "A photo is a JPEG, PNG or WebP image.");
    if (bytes.length > 15 * 1024 * 1024) throw new NutritionError("invalid", "A photo is 15 MB at most.");
    const name = `${id()}.${kind}`;
    const dir = this.people.photosDir(usr);
    if (dir) {
      const file = join(dir, name);
      writeFileSync(`${file}.tmp`, bytes);
      renameSync(`${file}.tmp`, file);
    } else memoryPhotos.set(`${usr}/${name}`, bytes);
    return name;
  }

  photo(usr: string, name: string): { bytes: Uint8Array; type: string } | null {
    if (!/^[A-Za-z0-9_-]{12}\.(jpeg|png|webp)$/.test(name)) return null;
    const type = `image/${name.split(".")[1]}`;
    const dir = this.people.photosDir(usr);
    if (!dir) {
      const b = memoryPhotos.get(`${usr}/${name}`);
      return b ? { bytes: b, type } : null;
    }
    try {
      return { bytes: readFileSync(join(dir, name)), type };
    } catch {
      return null;
    }
  }

  private removePhotoFile(usr: string, name: string) {
    const dir = this.people.photosDir(usr);
    if (!dir) memoryPhotos.delete(`${usr}/${name}`);
    else rmSync(join(dir, name), { force: true });
  }

  /** A photo on a meal's entries (an agent logging from a picture keeps it with the meal). */
  attachPhoto(usr: string, entryIds: string[], bytes: Uint8Array): string {
    const name = this.savePhoto(usr, bytes);
    const db = this.db(usr);
    tx(db, () => {
      for (const e of entryIds) if (!db.prepare("UPDATE entries SET photo = ? WHERE id = ?").run(name, e).changes) throw new NutritionError("not_found");
    });
    this.changed(usr, "diary");
    return name;
  }

  addProgressPhoto(usr: string, d: string, bytes: Uint8Array, pose: string | null) {
    const name = this.savePhoto(usr, bytes);
    this.db(usr).prepare("INSERT INTO progress_photos (id, day, pose, created_at) VALUES (?, ?, ?, ?)").run(name, d, pose, this.clock.now());
    this.changed(usr, "body");
    return name;
  }

  progressPhotos(usr: string): { id: string; day: string; pose: string | null; url: string }[] {
    return (this.db(usr).prepare("SELECT id, day, pose FROM progress_photos ORDER BY day DESC").all() as { id: string; day: string; pose: string | null }[]).map((p) => ({ ...p, url: `/api/photos/${p.id}` }));
  }

  deleteProgressPhoto(usr: string, pid: string) {
    if (!this.db(usr).prepare("DELETE FROM progress_photos WHERE id = ?").run(pid).changes) throw new NutritionError("not_found");
    this.removePhotoFile(usr, pid);
    this.changed(usr, "body");
  }

  // ───── Fasting

  currentFast(usr: string): { id: string; startedAt: number; targetHours: number; endsAt: number } | null {
    const r = this.db(usr).prepare("SELECT * FROM fasts WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1").get() as { id: string; started_at: number; target_hours: number } | undefined;
    return r ? { id: r.id, startedAt: r.started_at, targetHours: r.target_hours, endsAt: r.started_at + r.target_hours * 3_600_000 } : null;
  }

  startFast(usr: string, targetHours?: number, startedAt?: number) {
    if (this.currentFast(usr)) throw new NutritionError("invalid", "A fast is already going.");
    const hours = targetHours ?? this.settings(usr).fastHours;
    if (!(hours >= 1 && hours <= 168)) throw new NutritionError("invalid");
    const at = startedAt ?? this.clock.now();
    if (at > this.clock.now() + 60_000) throw new NutritionError("invalid", "A fast can't start in the future.");
    this.db(usr).prepare("INSERT INTO fasts (id, started_at, ended_at, target_hours) VALUES (?, ?, NULL, ?)").run(id(), at, hours);
    this.changed(usr, "fast");
    return this.currentFast(usr)!;
  }

  endFast(usr: string) {
    const f = this.currentFast(usr);
    if (!f) throw new NutritionError("not_found", "No fast is going.");
    this.db(usr).prepare("UPDATE fasts SET ended_at = ? WHERE id = ?").run(this.clock.now(), f.id);
    this.changed(usr, "fast");
  }

  fasts(usr: string, limit = 30): { id: string; startedAt: number; endedAt: number | null; targetHours: number; hours: number; reached: boolean }[] {
    const now = this.clock.now();
    return (this.db(usr).prepare("SELECT * FROM fasts ORDER BY started_at DESC LIMIT ?").all(limit) as { id: string; started_at: number; ended_at: number | null; target_hours: number }[]).map((r) => {
      const hours = ((r.ended_at ?? now) - r.started_at) / 3_600_000;
      return { id: r.id, startedAt: r.started_at, endedAt: r.ended_at, targetHours: r.target_hours, hours: Math.round(hours * 10) / 10, reached: hours >= r.target_hours };
    });
  }

  deleteFast(usr: string, fid: string) {
    if (!this.db(usr).prepare("DELETE FROM fasts WHERE id = ?").run(fid).changes) throw new NutritionError("not_found");
    this.changed(usr, "fast");
  }

  // ───── Check-ins (the coach's; the maths are in src/expenditure.ts, the assembling in src/reports.ts)

  checkins(usr: string): { week: string; at: number; expenditure: number | null; trendKg: number | null; kcal: number; protein: number | null; carbs: number | null; fat: number | null; applied: boolean; data: unknown }[] {
    return (this.db(usr).prepare("SELECT * FROM checkins ORDER BY week DESC").all() as { week: string; at: number; expenditure: number | null; trend_kg: number | null; kcal: number; protein: number | null; carbs: number | null; fat: number | null; applied: number; data: string }[]).map((r) => ({
      week: r.week, at: r.at, expenditure: r.expenditure, trendKg: r.trend_kg, kcal: r.kcal, protein: r.protein, carbs: r.carbs, fat: r.fat, applied: !!r.applied, data: json(r.data),
    }));
  }

  lastApplied(usr: string): { kcal: number; protein: number | null; carbs: number | null; fat: number | null } | null {
    const r = this.db(usr).prepare("SELECT kcal, protein, carbs, fat FROM checkins WHERE applied = 1 ORDER BY week DESC LIMIT 1").get() as { kcal: number; protein: number | null; carbs: number | null; fat: number | null } | undefined;
    return r ?? null;
  }

  saveCheckin(usr: string, c: { week: string; expenditure: number | null; trendKg: number | null; kcal: number; data: unknown }, apply: boolean) {
    this.db(usr)
      .prepare(
        `INSERT INTO checkins (week, at, expenditure, trend_kg, kcal, applied, data) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(week) DO UPDATE SET at = excluded.at, expenditure = excluded.expenditure, trend_kg = excluded.trend_kg, kcal = excluded.kcal, applied = excluded.applied, data = excluded.data`,
      )
      .run(c.week, this.clock.now(), c.expenditure, c.trendKg, c.kcal, apply ? 1 : 0, JSON.stringify(c.data));
    if (apply) {
      const s = this.settings(usr);
      if (s.plan.mode !== "coach") this.writeSettings(usr, { ...s, plan: { ...s.plan, mode: "coach" } });
    }
    this.changed(usr, "settings");
  }

  // ───── Days in bulk (the reports)

  /** kcal eaten per day (days with any entry), and whether each was marked incomplete. */
  intakeByDay(usr: string, from: string, to: string): Map<string, { nutrients: Nutrients; incomplete: boolean }> {
    const rows = this.db(usr).prepare("SELECT day, nutrients FROM entries WHERE day >= ? AND day <= ?").all(from, to) as { day: string; nutrients: string }[];
    const flags = new Map((this.db(usr).prepare("SELECT day, complete FROM days WHERE day >= ? AND day <= ?").all(from, to) as { day: string; complete: number | null }[]).map((r) => [r.day, r.complete]));
    const out = new Map<string, { nutrients: Nutrients; incomplete: boolean }>();
    for (const r of rows) {
      const cur = out.get(r.day) ?? { nutrients: {}, incomplete: flags.get(r.day) === 0 };
      cur.nutrients = add(cur.nutrients, cleanNutrients(json(r.nutrients)));
      out.set(r.day, cur);
    }
    return out;
  }

  entriesBetween(usr: string, from: string, to: string): Entry[] {
    return (this.db(usr).prepare("SELECT * FROM entries WHERE day >= ? AND day <= ? ORDER BY day, pos").all(from, to) as EntryRow[]).map(rowToEntry);
  }

  waterBetween(usr: string, from: string, to: string): Map<string, number> {
    return new Map((this.db(usr).prepare("SELECT day, sum(ml) AS ml FROM water WHERE day >= ? AND day <= ? GROUP BY day").all(from, to) as { day: string; ml: number }[]).map((r) => [r.day, r.ml]));
  }

  exerciseBetween(usr: string, from: string, to: string): Map<string, number> {
    return new Map((this.db(usr).prepare("SELECT day, sum(kcal) AS kcal FROM exercise WHERE day >= ? AND day <= ? GROUP BY day").all(from, to) as { day: string; kcal: number }[]).map((r) => [r.day, r.kcal]));
  }

  /** The days with something logged, newest first (the streak). */
  loggedDays(usr: string, limit = 400): string[] {
    return (this.db(usr).prepare("SELECT DISTINCT day FROM entries ORDER BY day DESC LIMIT ?").all(limit) as { day: string }[]).map((r) => r.day);
  }

  firstDay(usr: string): string | null {
    const a = this.db(usr).prepare("SELECT min(day) AS d FROM entries").get() as { d: string | null };
    const b = this.db(usr).prepare("SELECT min(day) AS d FROM weights").get() as { d: string | null };
    return [a.d, b.d].filter((x): x is string => !!x).sort()[0] ?? null;
  }

  /** Every entry they've made whose name matches (the Home search). */
  searchDiary(usr: string, q: string, limit = 20): Entry[] {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    return (this.db(usr).prepare("SELECT * FROM entries WHERE name LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY day DESC LIMIT ?").all(like, like, limit) as EntryRow[]).map(rowToEntry);
  }
}

/** Photos of the in-memory people (the tests). */
const memoryPhotos = new Map<string, Uint8Array>();

/** A photo's type by its first bytes (never its name). */
export function photoKind(b: Uint8Array): "jpeg" | "png" | "webp" | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "webp";
  return null;
}
