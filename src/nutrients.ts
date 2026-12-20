/**
 * The nutrients Nutrition tracks: one catalogue for the food database's import (USDA nutrient numbers), Open Food
 * Facts (its `nutriments` keys, in grams), the screens, the reports and the agents. Amounts are kept in the unit
 * named here (kcal, g, mg, µg), always for the amount stated (per 100 g on a food, the whole entry on the diary).
 *
 * `dv` is the adult Daily Value (FDA, 21 CFR 101.9; Health Canada's where it is the only one), the default target
 * of each micronutrient; `max` an upper limit where one is the point (sodium, saturated fat, added sugars).
 */

export type Group = "energy" | "macro" | "carb" | "fat" | "mineral" | "vitamin" | "other";
export type Unit = "kcal" | "g" | "mg" | "µg";

export type NutrientDef = {
  id: NutrientId;
  unit: Unit;
  group: Group;
  /** the English name; the screens translate `nutrition.nutrient.<id>` */
  name: string;
  /** daily value (a target to reach) */
  dv?: number;
  /** a limit to stay under (the DV is a ceiling for these) */
  limit?: boolean;
  /** USDA FoodData Central nutrient numbers (`nutrient.number`), the first one found wins */
  usda: string[];
  /** Open Food Facts `nutriments` key (`<key>_100g`, in grams except energy-kcal), with the factor to this unit */
  off?: { key: string; factor: number };
};

export const NUTRIENT_IDS = [
  "kcal", "protein", "carbs", "fat",
  "fiber", "sugar", "addedSugar", "sugarAlcohol", "starch",
  "satFat", "transFat", "monoFat", "polyFat", "omega3", "omega6", "cholesterol",
  "sodium", "potassium", "calcium", "iron", "magnesium", "phosphorus", "zinc", "copper", "manganese", "selenium", "iodine", "chloride",
  "vitA", "vitC", "vitD", "vitE", "vitK", "thiamin", "riboflavin", "niacin", "vitB6", "folate", "vitB12", "biotin", "pantothenic", "choline",
  "caffeine", "alcohol", "water",
] as const;
export type NutrientId = (typeof NUTRIENT_IDS)[number];
export type Nutrients = Partial<Record<NutrientId, number>>;

const G = 1, MG = 1000, UG = 1_000_000;

export const NUTRIENTS: NutrientDef[] = [
  { id: "kcal", unit: "kcal", group: "energy", name: "Calories", usda: ["208", "957", "958"], off: { key: "energy-kcal", factor: 1 } },
  { id: "protein", unit: "g", group: "macro", name: "Protein", dv: 50, usda: ["203"], off: { key: "proteins", factor: G } },
  { id: "carbs", unit: "g", group: "macro", name: "Carbs", dv: 275, usda: ["205", "205.2"], off: { key: "carbohydrates", factor: G } },
  { id: "fat", unit: "g", group: "macro", name: "Fat", dv: 78, usda: ["204", "298"], off: { key: "fat", factor: G } },
  { id: "fiber", unit: "g", group: "carb", name: "Fiber", dv: 28, usda: ["291", "293"], off: { key: "fiber", factor: G } },
  { id: "sugar", unit: "g", group: "carb", name: "Sugars", usda: ["269", "269.3"], off: { key: "sugars", factor: G } },
  { id: "addedSugar", unit: "g", group: "carb", name: "Added sugars", dv: 50, limit: true, usda: ["539"], off: { key: "added-sugars", factor: G } },
  { id: "sugarAlcohol", unit: "g", group: "carb", name: "Sugar alcohols", usda: ["299"], off: { key: "polyols", factor: G } },
  { id: "starch", unit: "g", group: "carb", name: "Starch", usda: ["209"], off: { key: "starch", factor: G } },
  { id: "satFat", unit: "g", group: "fat", name: "Saturated fat", dv: 20, limit: true, usda: ["606"], off: { key: "saturated-fat", factor: G } },
  { id: "transFat", unit: "g", group: "fat", name: "Trans fat", limit: true, usda: ["605"], off: { key: "trans-fat", factor: G } },
  { id: "monoFat", unit: "g", group: "fat", name: "Monounsaturated fat", usda: ["645"], off: { key: "monounsaturated-fat", factor: G } },
  { id: "polyFat", unit: "g", group: "fat", name: "Polyunsaturated fat", usda: ["646"], off: { key: "polyunsaturated-fat", factor: G } },
  { id: "omega3", unit: "g", group: "fat", name: "Omega-3", usda: ["851", "629", "621", "631"], off: { key: "omega-3-fat", factor: G } },
  { id: "omega6", unit: "g", group: "fat", name: "Omega-6", usda: ["675", "618"], off: { key: "omega-6-fat", factor: G } },
  { id: "cholesterol", unit: "mg", group: "fat", name: "Cholesterol", dv: 300, limit: true, usda: ["601"], off: { key: "cholesterol", factor: MG } },
  { id: "sodium", unit: "mg", group: "mineral", name: "Sodium", dv: 2300, limit: true, usda: ["307"], off: { key: "sodium", factor: MG } },
  { id: "potassium", unit: "mg", group: "mineral", name: "Potassium", dv: 4700, usda: ["306"], off: { key: "potassium", factor: MG } },
  { id: "calcium", unit: "mg", group: "mineral", name: "Calcium", dv: 1300, usda: ["301"], off: { key: "calcium", factor: MG } },
  { id: "iron", unit: "mg", group: "mineral", name: "Iron", dv: 18, usda: ["303"], off: { key: "iron", factor: MG } },
  { id: "magnesium", unit: "mg", group: "mineral", name: "Magnesium", dv: 420, usda: ["304"], off: { key: "magnesium", factor: MG } },
  { id: "phosphorus", unit: "mg", group: "mineral", name: "Phosphorus", dv: 1250, usda: ["305"], off: { key: "phosphorus", factor: MG } },
  { id: "zinc", unit: "mg", group: "mineral", name: "Zinc", dv: 11, usda: ["309"], off: { key: "zinc", factor: MG } },
  { id: "copper", unit: "mg", group: "mineral", name: "Copper", dv: 0.9, usda: ["312"], off: { key: "copper", factor: MG } },
  { id: "manganese", unit: "mg", group: "mineral", name: "Manganese", dv: 2.3, usda: ["315"], off: { key: "manganese", factor: MG } },
  { id: "selenium", unit: "µg", group: "mineral", name: "Selenium", dv: 55, usda: ["317"], off: { key: "selenium", factor: UG } },
  { id: "iodine", unit: "µg", group: "mineral", name: "Iodine", dv: 150, usda: ["314"], off: { key: "iodine", factor: UG } },
  { id: "chloride", unit: "mg", group: "mineral", name: "Chloride", dv: 2300, usda: [], off: { key: "chloride", factor: MG } },
  { id: "vitA", unit: "µg", group: "vitamin", name: "Vitamin A", dv: 900, usda: ["320"], off: { key: "vitamin-a", factor: UG } },
  { id: "vitC", unit: "mg", group: "vitamin", name: "Vitamin C", dv: 90, usda: ["401"], off: { key: "vitamin-c", factor: MG } },
  { id: "vitD", unit: "µg", group: "vitamin", name: "Vitamin D", dv: 20, usda: ["328", "324:0.025"], off: { key: "vitamin-d", factor: UG } },
  { id: "vitE", unit: "mg", group: "vitamin", name: "Vitamin E", dv: 15, usda: ["323"], off: { key: "vitamin-e", factor: MG } },
  { id: "vitK", unit: "µg", group: "vitamin", name: "Vitamin K", dv: 120, usda: ["430"], off: { key: "vitamin-k", factor: UG } },
  { id: "thiamin", unit: "mg", group: "vitamin", name: "Thiamin (B1)", dv: 1.2, usda: ["404"], off: { key: "vitamin-b1", factor: MG } },
  { id: "riboflavin", unit: "mg", group: "vitamin", name: "Riboflavin (B2)", dv: 1.3, usda: ["405"], off: { key: "vitamin-b2", factor: MG } },
  { id: "niacin", unit: "mg", group: "vitamin", name: "Niacin (B3)", dv: 16, usda: ["406"], off: { key: "vitamin-pp", factor: MG } },
  { id: "vitB6", unit: "mg", group: "vitamin", name: "Vitamin B6", dv: 1.7, usda: ["415"], off: { key: "vitamin-b6", factor: MG } },
  { id: "folate", unit: "µg", group: "vitamin", name: "Folate", dv: 400, usda: ["435", "417"], off: { key: "vitamin-b9", factor: UG } },
  { id: "vitB12", unit: "µg", group: "vitamin", name: "Vitamin B12", dv: 2.4, usda: ["418"], off: { key: "vitamin-b12", factor: UG } },
  { id: "biotin", unit: "µg", group: "vitamin", name: "Biotin (B7)", dv: 30, usda: ["416"], off: { key: "biotin", factor: UG } },
  { id: "pantothenic", unit: "mg", group: "vitamin", name: "Pantothenic acid (B5)", dv: 5, usda: ["410"], off: { key: "pantothenic-acid", factor: MG } },
  { id: "choline", unit: "mg", group: "vitamin", name: "Choline", dv: 550, usda: ["421"], off: { key: "choline", factor: MG } },
  { id: "caffeine", unit: "mg", group: "other", name: "Caffeine", usda: ["262"], off: { key: "caffeine", factor: MG } },
  { id: "alcohol", unit: "g", group: "other", name: "Alcohol", usda: ["221"], off: { key: "alcohol", factor: G } },
  { id: "water", unit: "g", group: "other", name: "Water", usda: ["255"] },
];

export const NUTRIENT: Record<NutrientId, NutrientDef> = Object.fromEntries(NUTRIENTS.map((n) => [n.id, n])) as Record<NutrientId, NutrientDef>;
export const MACROS = ["kcal", "protein", "carbs", "fat"] as const;
export const MICROS = NUTRIENTS.filter((n) => n.group !== "energy" && n.group !== "macro").map((n) => n.id);

export const isNutrientId = (s: unknown): s is NutrientId => typeof s === "string" && (NUTRIENT_IDS as readonly string[]).includes(s);

/** Rounded the way people read them: kcal and grams of macros whole above 10, one decimal below; µg and mg to 3 significant digits. */
export function roundAmount(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const a = Math.abs(v);
  if (a >= 100) return Math.round(v);
  if (a >= 10) return Math.round(v * 10) / 10;
  if (a >= 1) return Math.round(v * 100) / 100;
  return Math.round(v * 1000) / 1000;
}

/** `n` times every amount. */
export function scale(n: Nutrients, factor: number): Nutrients {
  const out: Nutrients = {};
  for (const id of NUTRIENT_IDS) {
    const v = n[id];
    if (typeof v === "number" && Number.isFinite(v)) out[id] = v * factor;
  }
  return out;
}

/** The sum of many; a nutrient none of them has stays absent (unknown is not zero). */
export function add(...all: Nutrients[]): Nutrients {
  const out: Nutrients = {};
  for (const n of all)
    for (const id of NUTRIENT_IDS) {
      const v = n[id];
      if (typeof v === "number" && Number.isFinite(v)) out[id] = (out[id] ?? 0) + v;
    }
  return out;
}

export function rounded(n: Nutrients): Nutrients {
  const out: Nutrients = {};
  for (const id of NUTRIENT_IDS) if (typeof n[id] === "number") out[id] = roundAmount(n[id]!);
  return out;
}

/** Every key a nutrient, every value a finite number ≥ 0 and sane (a food is never 10 kg of protein per 100 g): what was read or sent, cleaned. */
export function cleanNutrients(v: unknown, max = 100_000): Nutrients {
  const out: Nutrients = {};
  if (typeof v !== "object" || v === null) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!isNutrientId(k)) continue;
    const n = typeof x === "string" ? Number(x) : x;
    if (typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max) out[k] = n;
  }
  return out;
}

/** Energy from the macros when a source gives none (Atwater: 4, 4, 9, alcohol 7). */
export function withEnergy(n: Nutrients): Nutrients {
  if (typeof n.kcal === "number") return n;
  if (n.protein === undefined && n.carbs === undefined && n.fat === undefined) return n;
  return { ...n, kcal: 4 * (n.protein ?? 0) + 4 * (n.carbs ?? 0) + 9 * (n.fat ?? 0) + 7 * (n.alcohol ?? 0) };
}
