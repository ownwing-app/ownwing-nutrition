import { absolute, act, field, hstack, icon, shape, text, vstack, type Action, type Block, type Color, type Expr } from "@ownwing/sdk/ui";
import type { WorkoutType } from "../health.js";
import type { Translator } from "@ownwing/sdk/i18n";
import { NUTRIENT, type NutrientId } from "../nutrients.js";
import type { Meal, Settings } from "../service.js";

/**
 * What every screen shares: the person's units turned into expression factors, the words for meals and nutrients,
 * cards, bars and the page's column. Screens are built per request with the person's settings, so a unit's factor is
 * a literal in the expression (the data stays metric on the wire).
 */

/** A string as an expression literal: translated text goes into expressions through this, never by hand. */
export const lit = (s: string) => JSON.stringify(s);

/** A translated message with `{name}` holes filled in the expression (values known only on the device). */
export function fill(message: string, values: Record<string, string>): Expr {
  let e = lit(message);
  for (const [k, v] of Object.entries(values)) e = `replace(${e}, ${lit(`{${k}}`)}, ${v})`;
  return `=${e}`;
}

/** The same with the placeholders kept for `t.t` (ICU sees `{x}` and leaves it). */
export const holes = (...names: string[]) => Object.fromEntries(names.map((n) => [n, `{${n}}`]));

/** A page's column (ownwing-design tokens.md § Pages): 760 at most and centred, the page gutter inside it. */
export const PAGE_PADDING = { horizontal: "=if(env.sizeClass == 'regular', 28, 16)", vertical: "lg" } as const;
export const column = (children: Block[], spacing: "md" | "lg" = "lg"): Block =>
  vstack([vstack(children, { spacing, align: "stretch", padding: PAGE_PADDING, maxWidth: 760, width: "fill", alignSelf: "center" })], { align: "center" });

/** A window wide enough for two columns (a laptop's, a tablet on its side). */
export const WIDE = "env.width >= 1000";
/** A phone in portrait: what needs a wide row (six segments) is drawn another way. */
export const NARROW = "env.width < 600";

/** A page that spreads to two columns in a wide window: 1,160 at most, else the 760 column. */
export const wideColumn = (children: Block[], spacing: "md" | "lg" = "lg"): Block =>
  vstack([vstack(children, { spacing, align: "stretch", padding: PAGE_PADDING, maxWidth: `=if(${WIDE}, 1160, 760)`, width: "fill", alignSelf: "center" })], { align: "center" });

/**
 * Two columns side by side in a wide window (`first` takes `ratio[0]` of 12), one after the other below: put what
 * should come first on a phone in `first`.
 */
export function split(first: Block[], second: Block[], ratio: [number, number] = [5, 7]): Block {
  const col = (children: Block[], span: number) => vstack(children, { spacing: "lg", align: "stretch", span: `=if(${WIDE}, ${span}, 12)` } as never);
  return { type: "grid", columns: 12, spacing: "lg", rowSpacing: "lg", children: [col(first, ratio[0]), col(second, ratio[1])] } as Block;
}

/** Cards in a grid: two across in a wide window, one below; a block with `wide: true` takes the whole row. */
export function tiles(children: (Block & { wide?: boolean })[]): Block {
  return {
    type: "grid",
    columns: 2,
    spacing: "lg",
    rowSpacing: "lg",
    // each in a bare stack, so a short card keeps its height beside a taller one
    children: children.map(({ wide, ...b }) => vstack([b as Block], { align: "stretch", span: wide ? 2 : `=if(${WIDE}, 1, 2)` } as never)),
  } as Block;
}

export const card = (children: Block[], props: Record<string, unknown> = {}): Block =>
  vstack(children, { spacing: "md", align: "stretch", padding: "lg", background: "surface", cornerRadius: "card", ...props });

/** A card's title, an optional line under it, and an optional block at its end (a number, a button). */
export function cardHeader(title: string, sub?: string | Expr, end?: Block): Block {
  return hstack(
    [
      vstack([text(title, { style: "headline", lines: 1 }), ...(sub ? [text(sub, { style: "footnote", color: "ink2" })] : [])], { spacing: "xxs", align: "start", grow: 1 }),
      ...(end ? [end] : []),
    ],
    { spacing: "md", align: "center" },
  );
}

/** A big number with its unit and a caption, aligned to `align` (a card's headline figure). */
export function figure(value: Expr, unit: string | Expr, caption: string | Expr, align: "start" | "end" | "center" = "start", color: Color = "ink"): Block {
  return vstack(
    [
      hstack([text(value, { style: "title2", weight: "bold", monospacedDigits: true, color, lines: 1 }), text(unit, { style: "subheadline", color: "ink2", lines: 1 })], { spacing: "xxs", align: "baseline" }),
      text(caption, { style: "caption", color: "ink2", lines: 1 }),
    ],
    { spacing: "xxs", align },
  );
}

/** The person's units, as factors from the metric data and their labels. */
export type U = { wf: number; wu: string; ef: number; eu: string; vf: number; vu: string; vstep: number; hu: "cm" | "in" };
export function unitsOf(t: Translator, s: Settings): U {
  const lb = s.units.weight === "lb";
  const kj = s.units.energy === "kJ";
  const oz = s.units.water === "oz";
  return {
    wf: lb ? 2.20462 : 1,
    wu: lb ? t.t("nutrition.unit.lb", "lb") : t.t("nutrition.unit.kg", "kg"),
    ef: kj ? 4.184 : 1,
    eu: kj ? t.t("nutrition.unit.kj", "kJ") : t.t("nutrition.unit.kcal", "kcal"),
    vf: oz ? 0.033814 : 1,
    vu: oz ? t.t("nutrition.unit.floz", "fl oz") : t.t("nutrition.unit.ml", "ml"),
    vstep: oz ? 236.588 : 250,
    hu: s.units.height,
  };
}

/** An energy amount (kcal on the wire) in the person's unit, as a number. */
export const energy = (u: U, kcal: string) => (u.ef === 1 ? `round(${kcal})` : `round((${kcal}) * ${u.ef})`);
export const energyText = (u: U, kcal: string) => `formatNumber(${energy(u, kcal)})`;
export const weightText = (u: U, kg: string, decimals = 1) => `formatNumber(round((${kg}) * ${u.wf}, ${decimals}), {maxDecimals: ${decimals}, minDecimals: ${decimals}})`;
/** An amount and its unit, as one phrase: "150 g", "2 × 1 cup", or a counted label alone when the amount is 1 ("1 slice"). */
export const amountText = (amount: string, label: string) =>
  `if(startsWith(${label}, '1 '), if(${amount} == 1, ${label}, formatNumber(${amount}, {maxDecimals: 2}) + ' × ' + ${label}), formatNumber(${amount}, {maxDecimals: 2}) + ' ' + ${label})`;
/** The same, written on the server. */
export const amountPlain = (amount: number, label: string) => {
  const n = String(Math.round(amount * 100) / 100);
  return label.startsWith("1 ") ? (amount === 1 ? label : `${n} × ${label}`) : `${n} ${label}`;
};
export const gramsText = (g: string) => `formatNumber(round(${g}), {maxDecimals: 0})`;

/** A meal's name: the person's own, else the default in their language. */
export function mealLabel(t: Translator, m: Pick<Meal, "id" | "name">): string {
  if (m.name) return m.name;
  switch (m.id) {
    case "breakfast":
      return t.t("nutrition.meal.breakfast", "Breakfast");
    case "lunch":
      return t.t("nutrition.meal.lunch", "Lunch");
    case "dinner":
      return t.t("nutrition.meal.dinner", "Dinner");
    case "snacks":
      return t.t("nutrition.meal.snacks", "Snacks");
    default:
      return m.id;
  }
}

/** The meals as picker options. */
export const mealOptions = (t: Translator, s: Settings) => s.meals.map((m) => ({ value: m.id, label: mealLabel(t, m) }));

/** A nutrient's name in the person's language. */
export function nutrientName(t: Translator, id: NutrientId): string {
  const names: Record<NutrientId, () => string> = {
    kcal: () => t.t("nutrition.nutrient.kcal", "Calories"),
    protein: () => t.t("nutrition.nutrient.protein", "Protein"),
    carbs: () => t.t("nutrition.nutrient.carbs", "Carbs"),
    fat: () => t.t("nutrition.nutrient.fat", "Fat"),
    fiber: () => t.t("nutrition.nutrient.fiber", "Fiber"),
    sugar: () => t.t("nutrition.nutrient.sugar", "Sugars"),
    addedSugar: () => t.t("nutrition.nutrient.added_sugar", "Added sugars"),
    sugarAlcohol: () => t.t("nutrition.nutrient.sugar_alcohol", "Sugar alcohols"),
    starch: () => t.t("nutrition.nutrient.starch", "Starch"),
    satFat: () => t.t("nutrition.nutrient.sat_fat", "Saturated fat"),
    transFat: () => t.t("nutrition.nutrient.trans_fat", "Trans fat"),
    monoFat: () => t.t("nutrition.nutrient.mono_fat", "Monounsaturated fat"),
    polyFat: () => t.t("nutrition.nutrient.poly_fat", "Polyunsaturated fat"),
    omega3: () => t.t("nutrition.nutrient.omega3", "Omega-3"),
    omega6: () => t.t("nutrition.nutrient.omega6", "Omega-6"),
    cholesterol: () => t.t("nutrition.nutrient.cholesterol", "Cholesterol"),
    sodium: () => t.t("nutrition.nutrient.sodium", "Sodium"),
    potassium: () => t.t("nutrition.nutrient.potassium", "Potassium"),
    calcium: () => t.t("nutrition.nutrient.calcium", "Calcium"),
    iron: () => t.t("nutrition.nutrient.iron", "Iron"),
    magnesium: () => t.t("nutrition.nutrient.magnesium", "Magnesium"),
    phosphorus: () => t.t("nutrition.nutrient.phosphorus", "Phosphorus"),
    zinc: () => t.t("nutrition.nutrient.zinc", "Zinc"),
    copper: () => t.t("nutrition.nutrient.copper", "Copper"),
    manganese: () => t.t("nutrition.nutrient.manganese", "Manganese"),
    selenium: () => t.t("nutrition.nutrient.selenium", "Selenium"),
    iodine: () => t.t("nutrition.nutrient.iodine", "Iodine"),
    chloride: () => t.t("nutrition.nutrient.chloride", "Chloride"),
    vitA: () => t.t("nutrition.nutrient.vit_a", "Vitamin A"),
    vitC: () => t.t("nutrition.nutrient.vit_c", "Vitamin C"),
    vitD: () => t.t("nutrition.nutrient.vit_d", "Vitamin D"),
    vitE: () => t.t("nutrition.nutrient.vit_e", "Vitamin E"),
    vitK: () => t.t("nutrition.nutrient.vit_k", "Vitamin K"),
    thiamin: () => t.t("nutrition.nutrient.thiamin", "Thiamin (B1)"),
    riboflavin: () => t.t("nutrition.nutrient.riboflavin", "Riboflavin (B2)"),
    niacin: () => t.t("nutrition.nutrient.niacin", "Niacin (B3)"),
    vitB6: () => t.t("nutrition.nutrient.vit_b6", "Vitamin B6"),
    folate: () => t.t("nutrition.nutrient.folate", "Folate (B9)"),
    vitB12: () => t.t("nutrition.nutrient.vit_b12", "Vitamin B12"),
    biotin: () => t.t("nutrition.nutrient.biotin", "Biotin (B7)"),
    pantothenic: () => t.t("nutrition.nutrient.pantothenic", "Pantothenic acid (B5)"),
    choline: () => t.t("nutrition.nutrient.choline", "Choline"),
    caffeine: () => t.t("nutrition.nutrient.caffeine", "Caffeine"),
    alcohol: () => t.t("nutrition.nutrient.alcohol", "Alcohol"),
    water: () => t.t("nutrition.nutrient.water", "Water"),
  };
  return names[id]();
}

/** A nutrient unit as shown (µg stays µg in every language). */
/** A workout the phone sent (src/health.ts WORKOUTS), in the person's language. */
export function workoutName(t: Translator, type: WorkoutType): string {
  switch (type) {
    case "running": return t.t("nutrition.workout.running", "Running");
    case "walking": return t.t("nutrition.workout.walking", "Walking");
    case "hiking": return t.t("nutrition.workout.hiking", "Hiking");
    case "cycling": return t.t("nutrition.workout.cycling", "Cycling");
    case "swimming": return t.t("nutrition.workout.swimming", "Swimming");
    case "strength": return t.t("nutrition.workout.strength", "Strength training");
    case "core": return t.t("nutrition.workout.core", "Core training");
    case "hiit": return t.t("nutrition.workout.hiit", "Interval training");
    case "yoga": return t.t("nutrition.workout.yoga", "Yoga");
    case "pilates": return t.t("nutrition.workout.pilates", "Pilates");
    case "rowing": return t.t("nutrition.workout.rowing", "Rowing");
    case "elliptical": return t.t("nutrition.workout.elliptical", "Elliptical");
    case "stairs": return t.t("nutrition.workout.stairs", "Stairs");
    case "dance": return t.t("nutrition.workout.dance", "Dance");
    case "football": return t.t("nutrition.workout.football", "Football");
    case "basketball": return t.t("nutrition.workout.basketball", "Basketball");
    case "tennis": return t.t("nutrition.workout.tennis", "Tennis");
    case "martialArts": return t.t("nutrition.workout.martial_arts", "Martial arts");
    case "climbing": return t.t("nutrition.workout.climbing", "Climbing");
    default: return t.t("nutrition.workout.other", "Workout");
  }
}

/** A number to type: a faint 0 shows where, in a row whose label is long too. */
export const numberField = (props: Omit<Parameters<typeof field>[0], "kind">): Block => field({ kind: "number", placeholder: "0", ...props });

export const unitLabel = (t: Translator, id: NutrientId, u: U): string => {
  const unit = NUTRIENT[id].unit;
  if (unit === "kcal") return u.eu;
  if (unit === "g") return t.t("nutrition.unit.g", "g");
  if (unit === "mg") return t.t("nutrition.unit.mg", "mg");
  return "µg";
};

/** An expression map from nutrient id to its translated name (for lists that come from the server). */
export const nutrientNameMap = (t: Translator, ids: readonly NutrientId[]) => `{${ids.map((id) => `${id}: ${lit(nutrientName(t, id))}`).join(", ")}}`;

/** The colours of the macros, everywhere. */
export const MACRO_COLOR = { kcal: "accent", protein: "blue", carbs: "yellow", fat: "purple", fiber: "green" } as const;

/** A thin bar: `value` of `max` filled with `color`, red past the end when `limit`. */
export function bar(value: string, max: string, color: Color, height = 6): Block {
  return absolute(
    [
      shape({ shape: "capsule", fill: "surface3", frame: { x: 0, y: 0, width: "=box.width", height } }),
      shape({
        shape: "capsule",
        fill: color as Color,
        frame: { x: 0, y: 0, width: `=if((${max}) > 0, max(${height}, min(1, (${value}) / (${max})) * box.width), 0)`, height },
      }),
    ],
    { width: "fill", height, a11y: { hidden: true } },
  );
}

/** A macro tile: its name, eaten / target and a bar. */
export function macroTile(label: string, color: Color, eaten: string, target: string, unit: string): Block {
  return vstack(
    [
      hstack([shape({ shape: "circle", fill: color, width: 8, height: 8 }), text(label, { style: "footnote", color: "ink2", lines: 1 })], { spacing: "xs" }),
      hstack(
        [text(`=formatNumber(round(${eaten}))`, { style: "title3", weight: "semibold", monospacedDigits: true }), text(`=' / ' + formatNumber(round(${target})) + ' ' + ${lit(unit)}`, { style: "caption", color: "ink3", lines: 1 })],
        { spacing: "xxs", align: "baseline" },
      ),
      bar(eaten, target, color),
    ],
    { spacing: "xs", align: "stretch", grow: 1, a11y: { label, value: `=formatNumber(round(${eaten})) + ' / ' + formatNumber(round(${target})) + ' ' + ${lit(unit)}` } },
  );
}

/** A small label over a big number (the diary's summary). */
export function stat(label: string, value: Expr, color: Color = "ink"): Block {
  return vstack([text(value, { style: "title3", weight: "semibold", monospacedDigits: true, color, align: "center", lines: 1 }), text(label, { style: "caption", color: "ink2", align: "center", lines: 1 })], {
    spacing: "xxs",
    align: "center",
    grow: 1,
    minWidth: 64,
    a11y: { label, value },
  });
}

/** An icon button (the day bar's arrows). */
export const iconButton = (glyph: "chevronStart" | "chevronEnd" | "more" | "add" | "camera" | "search", label: string, action: Action | Action[], props: Record<string, unknown> = {}): Block => ({
  type: "button",
  label,
  icon: glyph,
  iconOnly: true,
  style: "plain",
  action,
  ...props,
}) as Block;

export const icn = icon;

/** The answer's error, else a fallback, as a toast. */
export const failed = (t: Translator): Action => act.toast(`=coalesce(result.body.error, ${lit(t.t("nutrition.err.not_saved", "That didn't save. Try again."))})`, "error");

/** "Day" in words: Today, Yesterday, Tomorrow, else the date. */
export const dayWords = (t: Translator, d: string) =>
  `if(${d} == today(), ${lit(t.t("nutrition.day.today", "Today"))}, if(${d} == addDays(today(), -1), ${lit(t.t("nutrition.day.yesterday", "Yesterday"))}, if(${d} == addDays(today(), 1), ${lit(t.t("nutrition.day.tomorrow", "Tomorrow"))}, formatDate(${d}, 'weekdayDay'))))`;
