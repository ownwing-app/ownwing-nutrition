import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ToolError, contextOf, createMcpHandler, ownwingTool, parseResourceUri, resourceUri, Subscriptions, type AgentContext } from "@ownwing/sdk/mcp";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Food } from "./foods.js";
import { NUTRIENTS, NUTRIENT, rounded, type Nutrients } from "./nutrients.js";
import { OffBusyError, OffUnavailableError } from "./off.js";
import { applyCheckIn, daySummary, history, nutrientsReport, weeklyCheckIn, type DaySummary } from "./reports.js";
import { ideaOf } from "./ideas.js";
import { EntryPatch, FoodInput, ItemInput, LogInput, MEASUREMENTS, Nutrition, NutritionError, PlanInput, PrepInput, RecipeInput, SettingsPatch, type Change, type Entry, type MealPlan, type MealPrep, type MyFood } from "./service.js";
import { targetsOn } from "./reports.js";

/**
 * Nutrition's MCP server, for AI apps (tools/agent/design/mcp.md § 5; manifest `mcp`). The OwnWing MCP gateway calls
 * it with a token it traded OwnWing for (this app's audience, the person's roles, `access` read or write, `act` the
 * agent). The person talks to an AI app (a photo of a plate, of a label, a sentence); the AI does the seeing and the
 * estimating, these tools log it exactly. They call the same service layer as the screens (src/service.ts,
 * src/reports.ts), so what an agent logs shows on every device at once. Tools are plain snake_case (`get_day`,
 * `log_food`…); the gateway shows them as `nutrition_get_day`, …
 */

const APP = "nutrition";
const ROLE = "use";

const INSTRUCTIONS = `Nutrition: the person's private calorie, food and nutrition tracker (diary, foods, recipes, weight, water, exercise, fasting, targets and a weekly coach). You log what they eat for them, from a photo or a sentence, and read their day back. Everything you write shows at once on their phone and on the web.

Units: kcal for energy; grams (g) for protein, carbs, fat, fiber, sugar, satFat and the other macro-like nutrients; milligrams (mg) for sodium, potassium, calcium, iron, cholesterol…; micrograms (µg) for vitamins A, D, K, B12, folate, selenium… (list_nutrients gives every key, its unit and its daily value). Weight is kg (or lb with the lb argument), water ml (or oz), lengths cm (or inches). Days are YYYY-MM-DD in the person's time zone; omit "day" for today. Foods in the databases are per 100 g.

Logging workflow:
1. A packaged or known food ("a Snickers", "a banana", a barcode, a label you can name): search_foods (their own foods and recipes come first, then the shared database); lookup_barcode for a barcode; search_open_food_facts only when search_foods has nothing. Log it with log_food using the food_id plus a serving label from its servings (unit) with amount, or grams. Prefer a real food_id over your own estimate when a good match exists.
2. A photo of a plate or a sentence about a home-cooked meal: estimate each component's weight in grams and its nutrients, and log them as SEPARATE items in one log_food call, each with name, grams and nutrients for the WHOLE amount eaten. Always give kcal, protein, carbs and fat; add fiber, sugar, satFat and sodium (mg) when you can estimate them. Be realistic, not optimistic: count cooking oil, butter and sauces. If the portion is unclear, say your assumption in the reply.
3. A photo of a nutrition label: create_food with the per-serving values exactly as printed (serving_grams, nutrients) and its barcode if visible; then log_food it with food_id from the result. The food is then reusable. Never invent values the label does not print.
4. The meal photo can be kept with attach_meal_photo (entry_ids from log_food).
5. ALWAYS confirm with get_day after logging (or use the totals log_food returns) and tell the person what was logged and what is left today.
Corrections: update_entry (change amount or nutrients; the numbers are recomputed), delete_entries, move_entries, copy_meal. Meals are breakfast, lunch, dinner, snacks (get_settings lists the person's own); omit meal to pick by the time of day. Also: log_weight, log_measurement, log_water, log_exercise, start_fast / end_fast, set_day (mark a day complete when everything eaten is logged: the coach ignores incomplete days), weekly_checkin / apply_checkin, get_history and nutrient_report for trends. To adjust a plan: change_meal_plan and change_meal_prep change only what you name (set_meal_plan and set_meal_prep replace everything); tick_shopping marks what is bought. To remove: delete_food (also recipes), delete_saved_meal, delete_record (a weigh-in, exercise, measurement or fast); say what you will delete before you do.
Burned: when their phone sends its health data, get_day exercise.health and get_history have what they really burned (active_kcal includes the workouts; do not log those again with log_exercise). A meal plan: create_recipe for what they cook, then save_meal with items for each box or plate (notes: how it's made, a step a line), then set_meal_plan to put them on the days of the week with what to prepare and your advice. The diary shows each day's planned meals above the meals, one tap to log. get_shopping_list says what the week needs.`;

// ───────────── shapes

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a day as YYYY-MM-DD");
const dayArg = (what = "Default today") => DAY.optional().describe(`YYYY-MM-DD, in the person's time zone. ${what}`);
const NUT = z.record(z.string(), z.number());
const SERVING = z.object({ label: z.string(), grams: z.number() });
const MACROS4 = z.object({ kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number() });

const ENTRY = z.object({
  id: z.string(),
  day: DAY,
  meal: z.string(),
  time: z.string().nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  food_id: z.string().nullable(),
  amount: z.number(),
  unit: z.string(),
  grams: z.number().nullable(),
  kcal: z.number(),
  protein: z.number(),
  carbs: z.number(),
  fat: z.number(),
  nutrients: NUT,
  source: z.string(),
  note: z.string().nullable(),
  has_photo: z.boolean(),
  uri: z.string(),
});

const FOOD = z.object({
  id: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  kind: z.enum(["food", "recipe"]),
  source: z.string(),
  barcode: z.string().nullable(),
  servings: z.array(SERVING),
  per100: MACROS4,
});

const FOOD_FULL = FOOD.extend({
  category: z.string().nullable(),
  per100_nutrients: NUT,
  ingredients: z.array(z.object({ food_id: z.string().nullable(), name: z.string(), amount: z.number(), unit: z.string(), grams: z.number().nullable(), nutrients: NUT })).nullable(),
  yield_grams: z.number().nullable(),
  notes: z.string().nullable(),
  favorite: z.boolean(),
});

const MACRO5 = z.object({ kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), fiber: z.number() });
const TOTALS = z.object({ day: DAY, eaten: MACRO5, target: MACRO5, remaining: MACRO5, uri: z.string() });

const DAY_OUT = z.object({
  day: DAY,
  today: DAY,
  is_today: z.boolean(),
  targets: z.object({ kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), fiber: z.number(), water_ml: z.number() }),
  eaten: MACRO5,
  remaining: MACRO5,
  meals: z.array(z.object({ id: z.string(), name: z.string().nullable(), kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), entries: z.array(ENTRY) })),
  water: z.object({ ml: z.number(), goal_ml: z.number() }),
  exercise: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), minutes: z.number().nullable(), kcal: z.number(), steps: z.number().nullable() })), health: z.object({ active_kcal: z.number().nullable(), resting_kcal: z.number().nullable(), steps: z.number().nullable(), workouts: z.array(z.object({ type: z.string(), start: z.string(), minutes: z.number(), kcal: z.number().nullable() })) }).nullable().describe("What their phone and watch measured that day (null: nothing sent). active_kcal includes the workouts"), kcal: z.number(), added_back_kcal: z.number() }),
  complete: z.boolean().nullable(),
  note: z.string().nullable(),
  weight_kg: z.number().nullable(),
  fasting: z.object({ started_at: z.string(), ends_at: z.string(), target_hours: z.number() }).nullable(),
  units: z.object({ weight: z.string(), height: z.string(), water: z.string(), energy: z.string() }),
  streak: z.number(),
  entry_count: z.number(),
  nutrients: NUT,
  uri: z.string(),
});

const CHECKIN = z.object({
  week: z.string(),
  expenditure_kcal: z.number().nullable(),
  trend_kg: z.number().nullable(),
  weekly_change_kg: z.number().nullable(),
  confidence: z.number(),
  kcal: z.number(),
  previous_kcal: z.number().nullable(),
  protein: z.number(),
  carbs: z.number(),
  fat: z.number(),
  reasons: z.array(z.string()),
  applied: z.boolean(),
});

const PLAN_OUT = {
  days: z.array(z.object({ weekday: z.number(), kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), items: z.array(z.object({ id: z.string(), meal: z.string(), saved_meal_id: z.string(), name: z.string(), kcal: z.number(), protein: z.number() })) })),
  prep: z.array(z.object({ weekday: z.number(), text: z.string() })),
  tips: z.array(z.object({ title: z.string(), text: z.string() })),
};
const showPlan = (p: MealPlan) => ({
  days: p.days.map((d) => ({ ...d, items: d.items.map((i) => ({ id: i.id, meal: i.meal, saved_meal_id: i.savedMealId, name: i.name, kcal: i.kcal, protein: i.protein })) })),
  prep: p.prep,
  tips: p.tips,
});

const REASONS: Record<string, string> = {
  start: "Little data yet: the estimate leans on the formula.",
  noData: "Not enough logged data: the target stays as it was.",
  capped: "The change is capped to a safe step from the last target.",
  floor: "Held at the lowest target the app sets on its own.",
  onTrack: "On track: the target follows the measured expenditure.",
  faster: "Weight is moving faster than the goal's rate: the target goes up.",
  slower: "Weight is moving slower than the goal's rate: the target goes down.",
};

// ───────────────────────────────────────── helpers

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const iso = (ms: number) => new Date(ms).toISOString();
const LB = 0.45359237;
const OZ = 29.5735295625;
const IN = 2.54;

/** `fooBar` → `foo_bar` for the keys of a service schema; the agent sees snake_case. */
const SNAKE: Record<string, string> = { fiberPer1000: "fiber_per_1000" };
const snake = (k: string) => SNAKE[k] ?? k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
const snakeShape = (shape: Record<string, unknown>): Record<string, z.ZodType> => Object.fromEntries(Object.entries(shape).map(([k, v]) => [snake(k), v as z.ZodType]));
const camelKeys = (o: Record<string, unknown>, deep: string[] = []): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) continue;
    const key = camel(k);
    out[key] = deep.includes(key) && Array.isArray(v) ? v.map((x) => camelKeys(x as Record<string, unknown>)) : v;
  }
  return out;
};

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new ToolError("invalid_arguments", r.error.issues.map((i) => `${i.path.map((p) => (typeof p === "number" ? `[${p}]` : snake(String(p)))).join(".") || "input"}: ${i.message}`).join("; "));
  return r.data;
}

/** The service's and Open Food Facts' refusals as the tools' error codes; nothing else leaks. */
async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ToolError) throw e;
    if (e instanceof NutritionError) {
      if (e.code === "not_found") throw new ToolError("not_found", e.message === "not_found" ? "No such item." : e.message);
      if (e.code === "invalid") throw new ToolError("invalid_arguments", e.message === "invalid" ? "That isn't a valid value." : e.message);
      throw new ToolError("app_error", e.message === e.code ? (e.code === "busy" ? "Busy: try again in a minute." : "Unavailable right now.") : e.message);
    }
    if (e instanceof OffBusyError) throw new ToolError("app_error", "Open Food Facts is rate-limiting requests: wait a minute and try again, or log the food with your own estimate (log_food with nutrients) or create_food from its label.");
    if (e instanceof OffUnavailableError) throw new ToolError("app_error", "Open Food Facts is unavailable right now (unavailable): search the person's foods with search_foods, or log your own estimate.");
    throw e;
  }
}

function usrOf(ctx: AgentContext): string {
  if (!ctx.usr) throw new ToolError("forbidden", "Nutrition needs the person's username.");
  return ctx.usr;
}

const dayUri = (d: string) => resourceUri(APP, "day", d);
const entryUri = (id: string) => resourceUri(APP, "entry", id);

const per100Of = (f: Food) => {
  const n = rounded(f.per100);
  return { kcal: Math.round(n.kcal ?? 0), protein: n.protein ?? 0, carbs: n.carbs ?? 0, fat: n.fat ?? 0 };
};

const showFood = (f: Food) => ({
  id: f.id,
  name: f.name,
  brand: f.brand,
  kind: f.kind,
  source: f.source,
  barcode: f.barcode,
  servings: f.servings.map((s) => ({ label: s.label, grams: r1(s.grams) })),
  per100: per100Of(f),
});

const showEntry = (e: Entry) => ({
  id: e.id,
  day: e.day,
  meal: e.meal,
  time: e.time,
  name: e.name,
  brand: e.brand,
  food_id: e.foodId,
  amount: e.amount,
  unit: e.unit.label,
  grams: e.grams,
  kcal: e.kcal,
  protein: e.protein,
  carbs: e.carbs,
  fat: e.fat,
  nutrients: e.nutrients as Record<string, number>,
  source: e.source,
  note: e.note,
  has_photo: !!e.photo,
  uri: entryUri(e.id),
});

const macro5 = (n: Nutrients) => ({ kcal: Math.round(n.kcal ?? 0), protein: r1(n.protein ?? 0), carbs: r1(n.carbs ?? 0), fat: r1(n.fat ?? 0), fiber: r1(n.fiber ?? 0) });

const whole = (v: number | null) => (v === null ? null : Math.round(v));
const showHealth = (h: DaySummary["exercise"]["health"]) =>
  h && { active_kcal: whole(h.activeKcal), resting_kcal: whole(h.restingKcal), steps: h.steps, workouts: h.workouts.map((w) => ({ type: w.type, start: w.start, minutes: Math.round(w.minutes), kcal: whole(w.kcal) })) };

function showDay(s: DaySummary) {
  const t = s.targets;
  const target = { kcal: Math.round(t.kcal), protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat), fiber: Math.round(t.fiber) };
  return {
    day: s.day,
    today: s.today,
    is_today: s.isToday,
    targets: { ...target, water_ml: Math.round(t.waterMl) },
    eaten: s.eaten,
    remaining: { kcal: s.remaining, protein: r1(target.protein - s.eaten.protein), carbs: r1(target.carbs - s.eaten.carbs), fat: r1(target.fat - s.eaten.fat), fiber: r1(target.fiber - s.eaten.fiber) },
    meals: s.meals.map((m) => ({ id: m.id, name: m.name, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat, entries: m.entries.map(showEntry) })),
    water: { ml: s.water.ml, goal_ml: Math.round(s.water.goal) },
    exercise: { items: s.exercise.items, health: showHealth(s.exercise.health), kcal: s.exercise.kcal, added_back_kcal: s.exercise.addedBack },
    complete: s.complete,
    note: s.note,
    weight_kg: s.weight?.kg ?? null,
    fasting: s.fast ? { started_at: iso(s.fast.startedAt), ends_at: iso(s.fast.endsAt), target_hours: s.fast.targetHours } : null,
    units: s.units,
    streak: s.streak,
    entry_count: s.entryCount,
    nutrients: s.totals as Record<string, number>,
    uri: dayUri(s.day),
  };
}

/** The day's totals and what is left, small enough to return after every write. */
function totalsOf(n: Nutrition, usr: string, day: string) {
  const d = showDay(daySummary(n, usr, day));
  return { day, eaten: d.eaten, target: { kcal: d.targets.kcal, protein: d.targets.protein, carbs: d.targets.carbs, fat: d.targets.fat, fiber: d.targets.fiber }, remaining: d.remaining, uri: d.uri };
}

const showCheckIn = (c: ReturnType<typeof weeklyCheckIn>, applied: boolean) => ({
  week: c.week,
  expenditure_kcal: c.expenditure === null ? null : Math.round(c.expenditure),
  trend_kg: c.trendKg === null ? null : r2(c.trendKg),
  weekly_change_kg: c.weeklyChangeKg === null ? null : r2(c.weeklyChangeKg),
  confidence: r2(c.confidence),
  kcal: Math.round(c.kcal),
  previous_kcal: c.previousKcal === null ? null : Math.round(c.previousKcal),
  protein: Math.round(c.protein),
  carbs: Math.round(c.carbs),
  fat: Math.round(c.fat),
  reasons: c.reasons.map((r) => REASONS[r] ?? r),
  applied,
});

const daysIn = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const validDay = (d: string) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
function range(from: string, to: string, max = 400) {
  if (!validDay(from) || !validDay(to)) throw new ToolError("invalid_arguments", "from and to are real days as YYYY-MM-DD.");
  if (from > to) throw new ToolError("invalid_arguments", "from is after to.");
  if (daysIn(from, to) > max) throw new ToolError("invalid_arguments", `At most ${max} days at a time.`);
}
const needDay = (d: string) => {
  if (!validDay(d)) throw new ToolError("invalid_arguments", `"${d}" isn't a real day (YYYY-MM-DD).`);
  return d;
};

// ───────────────────────────────────────── the server

export function createNutritionMcp(config: Config, nutrition: Nutrition) {
  const subscriptions = new Subscriptions();
  const { publicKey, issuer, clientId } = config.signIn;

  /** Tell watching agents these days changed (the service's `onChange` only knows "the diary", so today). */
  const announce = (usr: string, days: string[]) => {
    for (const d of new Set(days)) void subscriptions.publish(dayUri(d), { usr });
  };

  const build = (): McpServer => {
    const server = new McpServer({ name: "nutrition", version: "0.1.0" }, { instructions: INSTRUCTIONS });

    type Def = {
      name: string;
      title: string;
      description: string;
      access: "read" | "write";
      destructive?: boolean;
      idempotent?: boolean;
      inputSchema: Record<string, unknown>;
      outputSchema: Record<string, z.ZodType>;
      targets?: (args: any, result: any) => string[];
      run: (args: any, usr: string, ctx: AgentContext) => unknown;
    };
    const tool = (def: Def) =>
      ownwingTool<any, any>(server, {
        role: ROLE,
        ...def,
        run: (args, ctx) => guard(() => def.run(args, usrOf(ctx), ctx)) as Promise<any>,
      });
    const out = (shape: Record<string, z.ZodType>) => shape;
    const today = (usr: string) => nutrition.today(usr);
    const dayOf = (usr: string, d?: string) => (d ? needDay(d) : today(usr));
    const entryUris = (entries: { id: string; day: string }[]) => [...entries.map((e) => entryUri(e.id)), ...[...new Set(entries.map((e) => e.day))].map(dayUri)];

    // ───── read

    tool({
      name: "get_day",
      title: "Read a day",
      description:
        "The person's diary for one day (default today): targets (kcal; protein, carbs, fat, fiber in g), what was eaten, what remains (kcal and g, negative when over), every meal with its entries (id, name, amount, unit, grams, kcal, protein/carbs/fat in g, all nutrients, source food|quick|ai|recipe|meal), water (ml), exercise (kcal), the complete flag, the note, weight and the logging streak in days. Call it after logging to confirm.",
      access: "read",
      inputSchema: { day: dayArg() },
      outputSchema: out(DAY_OUT.shape),
      run: ({ day }: { day?: string }, usr) => showDay(daySummary(nutrition, usr, dayOf(usr, day))),
    });

    tool({
      name: "search_foods",
      title: "Search foods",
      description:
        "Search foods by name or brand: the person's own foods and recipes first, then foods they logged, then the shared database (USDA generics and packaged products). Returns id, name, brand, source, servings [{label, grams}] and per-100 g kcal/protein/carbs/fat (g). Log one with log_food using its id and a serving label as `unit`, or `grams`. `open_food_facts_available` says search_open_food_facts exists for what is missing here.",
      access: "read",
      inputSchema: { query: z.string().trim().min(1).max(120), limit: z.number().int().min(1).max(30).optional().describe("Default 10") },
      outputSchema: out({ foods: z.array(FOOD), open_food_facts_available: z.boolean() }),
      run: ({ query, limit }: { query: string; limit?: number }, usr) => ({ foods: nutrition.search(usr, query, limit ?? 10).map(showFood), open_food_facts_available: true }),
    });

    tool({
      name: "search_open_food_facts",
      title: "Search Open Food Facts",
      description:
        "Search Open Food Facts (the world's packaged-product database) for what search_foods does not have. Slow and rate-limited: use it only after search_foods found nothing, once per question, never in a loop; if it says to wait, wait a minute or log your own estimate. Found products are kept, so they appear in search_foods next time. Same shape as search_foods.",
      access: "read",
      inputSchema: { query: z.string().trim().min(2).max(120) },
      outputSchema: out({ foods: z.array(FOOD) }),
      run: async ({ query }: { query: string }) => ({ foods: (await nutrition.searchRemote(query)).slice(0, 20).map(showFood) }),
    });

    tool({
      name: "lookup_barcode",
      title: "Look up a barcode",
      description:
        "A packaged food by its barcode (EAN-13, EAN-8, UPC-A, digits only): the person's own foods, then the shared database, then Open Food Facts (kept for next time). Returns the food, or null with a hint when nobody knows it: then create_food from the label (with barcode) and log it.",
      access: "read",
      inputSchema: { barcode: z.string().trim().min(6).max(20) },
      outputSchema: out({ found: z.boolean(), food: FOOD.nullable(), hint: z.string() }),
      run: async ({ barcode }: { barcode: string }, usr) => {
        const f = await nutrition.barcode(usr, barcode);
        return f
          ? { found: true, food: showFood(f), hint: "Log it with log_food using food_id and a serving label from servings as `unit` (or grams)." }
          : { found: false, food: null, hint: "Unknown barcode. If you can read its nutrition label, create_food with the per-serving values and this barcode, then log_food it; otherwise log your own estimate." };
      },
    });

    tool({
      name: "get_food",
      title: "Read a food",
      description: "One food or recipe in full: every nutrient per 100 g (kcal, g, mg or µg: see list_nutrients), its servings and, for a recipe, its ingredients. food_id is `usda:…`, `off:…`, `my:…` or `recipe:…`.",
      access: "read",
      inputSchema: { food_id: z.string().max(80) },
      outputSchema: out(FOOD_FULL.shape),
      run: ({ food_id }: { food_id: string }, usr) => {
        const f = nutrition.food(usr, food_id) as (Food & Partial<MyFood>) | null;
        if (!f) throw new ToolError("not_found", `No food ${food_id}.`);
        return {
          ...showFood(f),
          category: f.category,
          per100_nutrients: rounded(f.per100) as Record<string, number>,
          ingredients: f.ingredients ? f.ingredients.map((i) => ({ food_id: i.foodId, name: i.name, amount: i.amount, unit: i.unit.label, grams: i.grams === null ? null : r1(i.grams), nutrients: rounded(i.nutrients) as Record<string, number> })) : null,
          yield_grams: f.yieldGrams ?? null,
          notes: f.notes ?? null,
          favorite: nutrition.isFavorite(usr, f.id),
        };
      },
    });

    const RECENT = z.object({ entries: z.array(ENTRY) });
    tool({
      name: "recent_foods",
      title: "Recently eaten",
      description: "What the person logged most recently, one entry per distinct food, newest first (each with its amount, unit and nutrients): the quickest way to re-log a usual with log_food (food_id when set, else name + nutrients).",
      access: "read",
      inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("Default 15") },
      outputSchema: out(RECENT.shape),
      run: ({ limit }: { limit?: number }, usr) => ({ entries: nutrition.recents(usr, limit ?? 15).map(showEntry) }),
    });

    tool({
      name: "frequent_foods",
      title: "Most often eaten",
      description: "What the person logged most often over the last 90 days, with how many times (`times`).",
      access: "read",
      inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("Default 15") },
      outputSchema: out({ foods: z.array(ENTRY.extend({ times: z.number() })) }),
      run: ({ limit }: { limit?: number }, usr) => ({ foods: nutrition.frequents(usr, limit ?? 15).map((e) => ({ ...showEntry(e), times: e.times })) }),
    });

    tool({
      name: "list_my_foods",
      title: "List their own foods or recipes",
      description: "The foods (made from labels with create_food) or the recipes the person made, with servings and per-100 g macros.",
      access: "read",
      inputSchema: { kind: z.enum(["food", "recipe"]) },
      outputSchema: out({ foods: z.array(FOOD) }),
      run: ({ kind }: { kind: "food" | "recipe" }, usr) => ({ foods: nutrition.myFoods(usr, kind).map(showFood) }),
    });

    tool({
      name: "list_saved_meals",
      title: "List saved meals",
      description: "Meals the person saved to log again in one go (log_saved_meal): id, name, total kcal and the items.",
      access: "read",
      inputSchema: {},
      outputSchema: out({
        meals: z.array(z.object({ id: z.string(), name: z.string(), kcal: z.number(), notes: z.string().nullable(), items: z.array(z.object({ food_id: z.string().nullable(), name: z.string().nullable(), amount: z.number().nullable(), unit: z.string().nullable(), grams: z.number().nullable() })) })),
      }),
      run: (_a: unknown, usr) => ({
        meals: nutrition.savedMeals(usr).map((m) => ({ id: m.id, name: m.name, kcal: m.kcal, notes: m.notes, items: m.items.map((i) => ({ food_id: i.foodId ?? null, name: i.name ?? null, amount: i.amount ?? null, unit: i.unit ?? null, grams: i.grams ?? null })) })),
      }),
    });

    tool({
      name: "get_meal_plan",
      title: "Read the meal plan",
      description: "The person's week of planned meals (1 Monday … 7 Sunday) with each day's totals, what to prepare on which day, and the suggestions kept with it.",
      access: "read",
      inputSchema: {},
      outputSchema: PLAN_OUT,
      run: (_a: unknown, usr) => showPlan(nutrition.mealPlan(usr)),
    });

    tool({
      name: "get_shopping_list",
      title: "Read the shopping list",
      description: "What the week's meal plan needs (list \"week\"), or the meal prep (list \"prep\"): recipes taken apart into raw ingredients, by aisle, with what is already ticked.",
      access: "read",
      inputSchema: { list: z.enum(["week", "prep"]).optional().describe("Default week") },
      outputSchema: out({ items: z.array(z.object({ name: z.string(), aisle: z.string(), amount: z.number(), unit: z.string(), grams: z.number().nullable(), done: z.boolean() })) }),
      run: ({ list }: { list?: "week" | "prep" }, usr) => ({ items: nutrition.shoppingList(usr, list).map(({ key: _key, ...i }) => i) }),
    });

    tool({
      name: "list_recipes",
      title: "The recipe gallery",
      description: "The person's recipes and the built-in ones they don't have yet (food_id null: give `ref` to the other tools and it becomes theirs), each with its kind, kcal and protein a serving, and minutes. Read one with get_recipe.",
      access: "read",
      inputSchema: {},
      outputSchema: out({ recipes: z.array(z.object({ ref: z.string(), food_id: z.string().nullable(), name: z.string(), category: z.string(), kcal: z.number(), protein: z.number(), minutes: z.number(), hands_on_minutes: z.number(), has_picture: z.boolean() })) }),
      run: (_a: unknown, usr) => ({ recipes: nutrition.gallery(usr).map((g) => ({ ref: g.key, food_id: g.id, name: g.name, category: g.category, kcal: g.kcal, protein: g.protein, minutes: g.minutes, hands_on_minutes: g.hands, has_picture: g.image !== null })) }),
    });

    tool({
      name: "get_recipe",
      title: "Read a recipe",
      description: "A recipe for some portions (default: what it makes): what to buy, the steps with their minutes, how long it keeps, and one serving's nutrition. ref: from list_recipes.",
      access: "read",
      inputSchema: { ref: z.string().max(80), portions: z.number().int().min(1).max(60).optional() },
      outputSchema: out({
        name: z.string(), food_id: z.string().nullable(), makes: z.number(), portions: z.number(), kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), minutes: z.number(), hands_on_minutes: z.number(), fridge_days: z.number(), freezer_days: z.number(),
        ingredients: z.array(z.object({ name: z.string(), amount: z.number(), unit: z.string() })),
        steps: z.array(z.object({ text: z.string(), minutes: z.number(), hands: z.boolean(), uses: z.string().nullable(), temp: z.number().nullable() })),
        tips: z.string().nullable(),
      }),
      run: ({ ref, portions }: { ref: string; portions?: number }, usr) => {
        const v = ideaOf(ref) ? nutrition.ideaView(usr, ref, portions) : nutrition.recipeView(usr, ref, portions);
        return { name: v.name, food_id: v.id, makes: v.makes, portions: v.portions, kcal: v.kcal, protein: v.protein, carbs: v.carbs, fat: v.fat, minutes: v.minutes, hands_on_minutes: v.hands, fridge_days: v.fridgeDays, freezer_days: v.freezerDays, ingredients: v.ingredients, steps: v.steps, tips: v.tips };
      },
    });

    const PREP_OUT = out({
      start: DAY, end: DAY, days: z.number(), cook_the_day_before: z.boolean(), freeze: z.boolean(), portions: z.number(), kcal: z.number(), protein: z.number(),
      items: z.array(z.object({ recipe: z.string(), name: z.string(), portions: z.number(), meal: z.string() })),
      sessions: z.array(z.object({
        day: DAY, minutes: z.number(), hands_on_minutes: z.number(), saved_minutes: z.number(),
        dishes: z.array(z.object({ name: z.string(), portions: z.number(), fridge: z.number(), freezer: z.number(), eat_by: DAY })),
        steps: z.array(z.object({ at_minute: z.number(), minutes: z.number(), recipe: z.string().nullable(), text: z.string(), hands: z.boolean() })),
      })),
    });
    const showPrep = (p: MealPrep) => ({
      start: p.start, end: p.end, days: p.days, cook_the_day_before: p.before, freeze: p.freeze, portions: p.portions, kcal: p.kcal, protein: p.protein,
      items: p.items.map((i) => ({ recipe: i.recipeId, name: i.name, portions: i.portions, meal: i.meal })),
      sessions: p.sessions.map((s) => ({
        day: s.day, minutes: s.minutes, hands_on_minutes: s.hands, saved_minutes: s.saves,
        dishes: s.dishes.map((d) => ({ name: d.name, portions: d.portions, fridge: d.fridge, freezer: d.freezer, eat_by: d.eatBy })),
        steps: s.steps.map((x) => ({ at_minute: x.at, minutes: x.minutes, recipe: x.recipe, text: x.recipe === null ? `Heat the oven${x.temp ? ` to ${x.temp} °C` : ""}` : x.text, hands: x.hands })),
      })),
    });
    tool({
      name: "get_meal_prep",
      title: "Read the meal prep",
      description: "The meal prep: the days it feeds, its dishes and portions, and what follows from them: which day to cook, what goes in the fridge or the freezer, and one timeline for each cooking session. Its shopping: get_shopping_list {list: \"prep\"}.",
      access: "read",
      inputSchema: {},
      outputSchema: PREP_OUT,
      run: (_a: unknown, usr) => showPrep(nutrition.mealPrep(usr)),
    });

    tool({
      name: "get_history",
      title: "History over a range",
      description:
        "Per day over a range (at most 400 days): kcal and protein/carbs/fat (g) eaten (null when nothing was logged), the kcal target, weight and its smoothed trend (kg), the coach's estimated expenditure (kcal/day), water (ml), exercise (kcal burned moving), and from their phone resting energy (kcal) and steps; plus averages over the logged days, the weight change, the expenditure estimate with its confidence (0 to 1) and the trend's weekly change (kg).",
      access: "read",
      inputSchema: { from: DAY, to: DAY },
      outputSchema: out({
        from: DAY,
        to: DAY,
        days: z.array(z.object({ day: DAY, kcal: z.number().nullable(), protein: z.number().nullable(), carbs: z.number().nullable(), fat: z.number().nullable(), target_kcal: z.number(), weight_kg: z.number().nullable(), trend_kg: z.number().nullable(), expenditure_kcal: z.number().nullable(), water_ml: z.number(), exercise_kcal: z.number(), resting_kcal: z.number().nullable(), steps: z.number().nullable() })),
        averages: z.object({ kcal: z.number().nullable(), protein: z.number().nullable(), carbs: z.number().nullable(), fat: z.number().nullable(), target_kcal: z.number(), logged_days: z.number() }),
        weight: z.object({ start_kg: z.number().nullable(), end_kg: z.number().nullable(), change_kg: z.number().nullable(), trend_start_kg: z.number().nullable(), trend_end_kg: z.number().nullable() }),
        expenditure_kcal: z.number().nullable(),
        confidence: z.number(),
        weekly_change_kg: z.number().nullable(),
      }),
      run: ({ from, to }: { from: string; to: string }, usr) => {
        range(from, to);
        const h = history(nutrition, usr, from, to);
        const n2 = (v: number | null) => (v === null ? null : r2(v));
        return {
          from: h.from,
          to: h.to,
          days: h.days.map((d) => ({ day: d.day, kcal: d.kcal, protein: d.protein, carbs: d.carbs, fat: d.fat, target_kcal: d.target, weight_kg: n2(d.weightKg), trend_kg: n2(d.trendKg), expenditure_kcal: d.expenditure === null ? null : Math.round(d.expenditure), water_ml: d.waterMl, exercise_kcal: d.exerciseKcal, resting_kcal: d.restingKcal, steps: d.steps })),
          averages: { kcal: h.averages.kcal, protein: h.averages.protein, carbs: h.averages.carbs, fat: h.averages.fat, target_kcal: h.averages.target, logged_days: h.averages.loggedDays },
          weight: { start_kg: n2(h.weight.start), end_kg: n2(h.weight.end), change_kg: n2(h.weight.change), trend_start_kg: n2(h.weight.trendStart), trend_end_kg: n2(h.weight.trendEnd) },
          expenditure_kcal: h.expenditure === null ? null : Math.round(h.expenditure),
          confidence: r2(h.confidence),
          weekly_change_kg: n2(h.weeklyChangeKg),
        };
      },
    });

    tool({
      name: "nutrient_report",
      title: "Nutrients against targets",
      description:
        "Every nutrient over a range (at most 400 days): the daily average over the days logged, its target (the daily value or the person's own; `limit` true means a ceiling such as sodium), the percent of target, and the five foods that gave most. Units as in list_nutrients. `average` is null when nothing logged has that nutrient.",
      access: "read",
      inputSchema: { from: DAY, to: DAY },
      outputSchema: out({
        from: DAY,
        to: DAY,
        days_logged: z.number(),
        nutrients: z.array(z.object({ id: z.string(), name: z.string(), unit: z.string(), group: z.string(), average: z.number().nullable(), target: z.number().nullable(), limit: z.boolean(), pct: z.number().nullable(), top_foods: z.array(z.object({ name: z.string(), amount: z.number() })) })),
      }),
      run: ({ from, to }: { from: string; to: string }, usr) => {
        range(from, to);
        const r = nutrientsReport(nutrition, usr, from, to);
        return { from: r.from, to: r.to, days_logged: r.days, nutrients: r.rows.map((x) => ({ id: x.id, name: NUTRIENT[x.id].name, unit: x.unit, group: x.group, average: x.amount, target: x.target === null ? null : r2(x.target), limit: x.limit, pct: x.pct, top_foods: x.top })) };
      },
    });

    tool({
      name: "get_settings",
      title: "Read the settings",
      description:
        "The person's profile (sex, birth date, height cm, activity), goal (lose, maintain or gain; rate_kg per week; target_kg), mode (formula, coach or manual) and macro split, today's targets (kcal; protein, carbs, fat, fiber in g; water ml), their meals (ids to use as `meal`, and names), units, exercise add-back, fasting hours and time zone.",
      access: "read",
      inputSchema: {},
      outputSchema: out({
        profile: z.object({ sex: z.string().nullable(), birth_date: z.string().nullable(), height_cm: z.number().nullable(), activity: z.string() }),
        goal: z.object({ kind: z.string(), rate_kg: z.number(), target_kg: z.number().nullable() }),
        mode: z.string(),
        macros: z.object({ preset: z.string(), protein_per_kg: z.number().nullable(), protein_pct: z.number(), fat_pct: z.number(), carbs_pct: z.number().nullable() }),
        manual: z.object({ kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number() }),
        targets_today: z.object({ day: DAY, kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), fiber: z.number(), water_ml: z.number(), source: z.string(), burned_kcal: z.number().nullable().describe("What they burn in a usual day, before the goal"), burned_source: z.string().nullable().describe("health (their phone and watch measured it) or formula (BMR × activity)") }),
        meals: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
        units: z.object({ weight: z.string(), height: z.string(), water: z.string(), energy: z.string() }),
        exercise_add_back: z.string(),
        fast_hours: z.number(),
        checkin_day: z.number(),
        time_zone: z.string(),
        onboarded: z.boolean(),
      }),
      run: (_a: unknown, usr) => {
        const s = nutrition.settings(usr);
        const d = today(usr);
        const t = targetsOn(nutrition, usr, d, s);
        const p = s.plan;
        return {
          profile: { sex: p.sex, birth_date: p.birthDate, height_cm: p.heightCm, activity: p.activity },
          goal: { kind: p.goal.kind, rate_kg: p.goal.rateKg, target_kg: p.goal.targetKg },
          mode: p.mode,
          macros: { preset: p.macros.preset, protein_per_kg: p.macros.proteinPerKg, protein_pct: p.macros.proteinPct, fat_pct: p.macros.fatPct, carbs_pct: p.macros.carbsPct },
          manual: p.manual,
          targets_today: { day: d, kcal: Math.round(t.kcal), protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat), fiber: Math.round(t.fiber), water_ml: Math.round(t.waterMl), source: t.source, burned_kcal: t.tdee, burned_source: t.tdeeSource },
          meals: s.meals,
          units: s.units,
          exercise_add_back: s.exerciseAddBack,
          fast_hours: s.fastHours,
          checkin_day: s.checkinDay,
          time_zone: s.timeZone,
          onboarded: s.onboarded,
        };
      },
    });

    tool({
      name: "weekly_checkin",
      title: "The coach's weekly check-in",
      description: "What the coach recommends now (not applied): the new daily kcal target, protein/carbs/fat (g), the measured expenditure (kcal/day), the weight trend and the reasons in words. Call apply_checkin to make it the person's target.",
      access: "read",
      inputSchema: {},
      outputSchema: out(CHECKIN.shape),
      run: (_a: unknown, usr) => showCheckIn(weeklyCheckIn(nutrition, usr), false),
    });

    tool({
      name: "list_nutrients",
      title: "The nutrient catalogue",
      description: "Every nutrient Nutrition tracks, with the key to use in `nutrients` (kcal, protein, carbs, fat, fiber, sugar, satFat, sodium, …), its name, unit (kcal, g, mg or µg), group and the adult daily value (null when none). Amounts you send are in these units.",
      access: "read",
      inputSchema: {},
      outputSchema: out({ nutrients: z.array(z.object({ id: z.string(), name: z.string(), unit: z.string(), group: z.string(), dv: z.number().nullable(), is_limit: z.boolean() })) }),
      run: () => ({ nutrients: NUTRIENTS.map((n) => ({ id: n.id, name: n.name, unit: n.unit, group: n.group, dv: n.dv ?? null, is_limit: !!n.limit })) }),
    });

    tool({
      name: "get_fasting",
      title: "Fasting",
      description: "The current fast (when it started, its target in hours, when it ends, hours so far) or null, and the recent fasts with their length and whether they reached the target.",
      access: "read",
      inputSchema: {},
      outputSchema: out({
        current: z.object({ id: z.string(), started_at: z.string(), ends_at: z.string(), target_hours: z.number(), elapsed_hours: z.number() }).nullable(),
        recent: z.array(z.object({ id: z.string(), started_at: z.string(), ended_at: z.string().nullable(), target_hours: z.number(), hours: z.number(), reached: z.boolean() })),
      }),
      run: (_a: unknown, usr) => {
        const f = nutrition.currentFast(usr);
        return {
          current: f ? { id: f.id, started_at: iso(f.startedAt), ends_at: iso(f.endsAt), target_hours: f.targetHours, elapsed_hours: r1(Math.max(0, nutrition.clock.now() - f.startedAt) / 3_600_000) } : null,
          recent: nutrition.fasts(usr, 10).map((x) => ({ id: x.id, started_at: iso(x.startedAt), ended_at: x.endedAt === null ? null : iso(x.endedAt), target_hours: x.targetHours, hours: r1(x.hours), reached: x.reached })),
        };
      },
    });

    // ───── write: the diary

    const ITEM = z.object(snakeShape(ItemInput.shape));
    tool({
      name: "log_food",
      title: "Log food",
      description:
        "Log what was eaten into one meal of one day. Each item is EITHER a database food ({food_id, and amount + unit (a serving label from the food's servings, or 'g'/'ml') or grams}) OR your own numbers ({name, nutrients, and optionally amount/unit/grams}). For your own numbers `nutrients` are the totals for the WHOLE amount eaten, in the units of list_nutrients: always kcal, protein, carbs, fat (g); add fiber, sugar, satFat (g), sodium (mg)… when you can estimate them; give grams when you know the weight. For a plate, log each component as its own item. `meal` is breakfast, lunch, dinner, snacks (or one of the person's meals); omitted, it follows the time of day. Returns the created entries and the day's new totals and remaining.",
      access: "write",
      inputSchema: {
        day: dayArg(),
        meal: z.string().regex(/^[a-z0-9-]{1,24}$/).optional().describe("A meal id from get_settings (breakfast, lunch, dinner, snacks). Default by the time of day"),
        time: z.string().regex(/^\d{2}:\d{2}$/).optional().describe("HH:MM, 24 h, when it was eaten (also picks the meal)"),
        items: z.array(ITEM).min(1).max(40),
      },
      outputSchema: out({ entries: z.array(ENTRY), day: TOTALS }),
      targets: (_a, r) => entryUris(r.entries),
      run: (a: Record<string, unknown>, usr) => {
        const input = check(LogInput, { ...camelKeys({ ...a, items: undefined }), items: (a.items as Record<string, unknown>[]).map((i) => camelKeys(i)) });
        const entries = nutrition.log(usr, input, "agent");
        announce(usr, entries.map((e) => e.day));
        return { entries: entries.map(showEntry), day: totalsOf(nutrition, usr, entries[0]!.day) };
      },
    });

    /** The bytes of a picture sent as base64. */
    const photoFrom = (image_base64: string): Uint8Array => {
      const b64 = image_base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
      if (b64.length > Math.ceil((15 * 1024 * 1024 * 4) / 3) + 8) throw new ToolError("too_large", "A photo is 15 MB at most.");
      if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) throw new ToolError("invalid_arguments", "image_base64 isn't base64.");
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      if (bytes.length > 15 * 1024 * 1024) throw new ToolError("too_large", "A photo is 15 MB at most.");
      return bytes;
    };

    tool({
      name: "attach_meal_photo",
      title: "Keep a photo with a meal",
      description: "Store the photo of the meal with the entries it shows (entry_ids from log_food), so it appears in the diary. image_base64 is the JPEG, PNG or WebP bytes, base64 (no data: prefix), 15 MB at most.",
      access: "write",
      inputSchema: { entry_ids: z.array(z.string().max(40)).min(1).max(40), image_base64: z.string().min(8), mime: z.enum(["image/jpeg", "image/png", "image/webp"]).optional().describe("Informational: the bytes decide the type") },
      outputSchema: out({ attached_to: z.number(), photo: z.string() }),
      targets: ({ entry_ids }) => entry_ids.map(entryUri),
      run: ({ entry_ids, image_base64 }: { entry_ids: string[]; image_base64: string }, usr) => {
        const bytes = photoFrom(image_base64);
        const days = entry_ids.map((i) => nutrition.entry(usr, i)?.day).filter((d): d is string => !!d);
        const name = nutrition.attachPhoto(usr, entry_ids, bytes);
        announce(usr, days);
        return { attached_to: entry_ids.length, photo: name };
      },
    });

    tool({
      name: "update_entry",
      title: "Change an entry",
      description:
        "Change one diary entry (entry_id from get_day or log_food). Send only what changes: amount (of its unit; the nutrients are recomputed), unit (a serving of its food, or g/ml), nutrients (new TOTALS for the whole entry, for a quick or AI entry you are correcting), name, note, meal, day, time (HH:MM or null). Returns the entry and the day's totals.",
      access: "write",
      idempotent: true,
      inputSchema: { entry_id: z.string().max(40), ...snakeShape(EntryPatch.shape) },
      outputSchema: out({ entry: ENTRY, day: TOTALS }),
      targets: (_a, r) => entryUris([r.entry]),
      run: ({ entry_id, ...rest }: { entry_id: string } & Record<string, unknown>, usr) => {
        const before = nutrition.entry(usr, entry_id);
        if (!before) throw new ToolError("not_found", "No such entry.");
        const patch = check(EntryPatch, camelKeys(rest));
        const e = nutrition.updateEntry(usr, entry_id, patch);
        announce(usr, [before.day, e.day]);
        return { entry: showEntry(e), day: totalsOf(nutrition, usr, e.day) };
      },
    });

    tool({
      name: "delete_entries",
      title: "Delete entries",
      description: "Delete diary entries by id (from get_day or log_food). Permanent. Returns how many were deleted and the totals of the days affected.",
      access: "write",
      destructive: true,
      idempotent: true,
      inputSchema: { entry_ids: z.array(z.string().max(40)).min(1).max(100) },
      outputSchema: out({ deleted: z.number(), days: z.array(TOTALS) }),
      targets: ({ entry_ids }, r) => [...entry_ids.map(entryUri), ...r.days.map((d: { uri: string }) => d.uri)],
      run: ({ entry_ids }: { entry_ids: string[] }, usr) => {
        const days = [...new Set(entry_ids.map((i) => nutrition.entry(usr, i)?.day).filter((d): d is string => !!d))];
        const n = nutrition.deleteEntries(usr, entry_ids);
        for (const i of entry_ids) void subscriptions.gone(entryUri(i));
        announce(usr, days);
        return { deleted: n, days: days.map((d) => totalsOf(nutrition, usr, d)) };
      },
    });

    tool({
      name: "copy_meal",
      title: "Copy a meal or a day",
      description: "Copy the entries of a meal (or the whole day when from_meal is omitted) onto another day and meal (default: today, same meal). New entries; the originals stay.",
      access: "write",
      inputSchema: { from_day: DAY, from_meal: z.string().max(24).optional(), to_day: dayArg("Default today"), to_meal: z.string().max(24).optional().describe("Default: each entry's own meal") },
      outputSchema: out({ entries: z.array(ENTRY), day: TOTALS }),
      targets: (_a, r) => entryUris(r.entries),
      run: ({ from_day, from_meal, to_day, to_meal }: { from_day: string; from_meal?: string; to_day?: string; to_meal?: string }, usr) => {
        const to = dayOf(usr, to_day);
        const entries = nutrition.copy(usr, { day: needDay(from_day), meal: from_meal }, { day: to, meal: to_meal }, "agent");
        announce(usr, [to]);
        return { entries: entries.map(showEntry), day: totalsOf(nutrition, usr, to) };
      },
    });

    tool({
      name: "move_entries",
      title: "Move entries",
      description: "Move entries to another meal and/or day, in the order given.",
      access: "write",
      idempotent: true,
      inputSchema: { entry_ids: z.array(z.string().max(40)).min(1).max(100), day: dayArg("Omit to keep each entry's day"), meal: z.string().max(24).optional().describe("Omit to keep each entry's meal") },
      outputSchema: out({ entries: z.array(ENTRY) }),
      targets: (_a, r) => entryUris(r.entries),
      run: ({ entry_ids, day, meal }: { entry_ids: string[]; day?: string; meal?: string }, usr) => {
        const before = entry_ids.map((i) => nutrition.entry(usr, i)?.day).filter((d): d is string => !!d);
        nutrition.move(usr, entry_ids, { day: day ? needDay(day) : undefined, meal });
        const entries = entry_ids.map((i) => nutrition.entry(usr, i)!).filter(Boolean);
        announce(usr, [...before, ...entries.map((e) => e.day)]);
        return { entries: entries.map(showEntry) };
      },
    });

    // ───── write: foods, recipes, meals

    const foodTargets = (_a: unknown, r: { food: { id: string } }) => [resourceUri(APP, "food", r.food.id)];
    const showMy = (usr: string, f: MyFood) => ({ ...showFood(f), per100_nutrients: rounded(f.per100) as Record<string, number>, favorite: nutrition.isFavorite(usr, f.id) });
    const MY_OUT = FOOD.extend({ per100_nutrients: NUT, favorite: z.boolean() });

    tool({
      name: "create_food",
      title: "Create a food from a label",
      description:
        "Create a reusable food of the person's own, typically from a nutrition label photo. nutrients are PER SERVING exactly as printed (kcal, protein, carbs, fat in g; fiber, sugar, satFat in g; sodium in mg; others as in list_nutrients); serving_grams is the serving's weight in g (or ml); serving_label like '1 bar' or '2 cookies'; barcode if visible. Per-100 g values are derived. Then log it with log_food {food_id}.",
      access: "write",
      inputSchema: snakeShape(FoodInput.shape),
      outputSchema: out({ food: MY_OUT }),
      targets: foodTargets,
      run: (a: Record<string, unknown>, usr) => ({ food: showMy(usr, nutrition.createFood(usr, check(FoodInput, camelKeys(a)), "agent")) }),
    });

    tool({
      name: "update_food",
      title: "Correct a food",
      description: "Replace one of the person's own foods (food_id `my:…`) with corrected values: the same fields as create_food, all of them (per serving). Past diary entries keep what they logged.",
      access: "write",
      idempotent: true,
      inputSchema: { food_id: z.string().max(80), ...snakeShape(FoodInput.shape) },
      outputSchema: out({ food: MY_OUT }),
      targets: foodTargets,
      run: ({ food_id, ...a }: { food_id: string } & Record<string, unknown>, usr) => ({ food: showMy(usr, nutrition.updateFood(usr, food_id, check(FoodInput, camelKeys(a)))) }),
    });

    const ING = z.object(snakeShape((RecipeInput.shape.ingredients as unknown as { element: z.ZodObject }).element.shape));
    const recipeShape = { ...snakeShape(RecipeInput.shape), ingredients: z.array(ING).min(1).max(100).describe("Each: {food_id, amount + unit | grams} or {name, nutrients for its amount, grams}") };
    tool({
      name: "create_recipe",
      title: "Create a recipe",
      description: "Create a recipe: name, servings (how many it makes), ingredients (database foods with grams or a serving, or your own numbers like log_food), optional yield_grams (cooked weight), and steps with minutes, whether they need hands and the oven or stove (the app plans meal prep from them), category, fridge_days, freezer_days. Per-serving nutrition is derived. Then log_food {food_id: the recipe's id, amount: servings eaten}.",
      access: "write",
      inputSchema: recipeShape,
      outputSchema: out({ food: MY_OUT }),
      targets: foodTargets,
      run: (a: Record<string, unknown>, usr) => ({ food: showMy(usr, nutrition.saveRecipe(usr, check(RecipeInput, { ...camelKeys({ ...a, ingredients: undefined }), ingredients: (a.ingredients as Record<string, unknown>[]).map((i) => camelKeys(i)) }), "agent")) }),
    });

    tool({
      name: "update_recipe",
      title: "Change a recipe",
      description: "Replace a recipe (recipe_id `recipe:…`) with a new version: all the fields of create_recipe (steps, category, idea and the days it keeps stay when left out).",
      access: "write",
      idempotent: true,
      inputSchema: { recipe_id: z.string().max(80), ...recipeShape },
      outputSchema: out({ food: MY_OUT }),
      targets: foodTargets,
      run: ({ recipe_id, ...a }: { recipe_id: string } & Record<string, unknown>, usr) => {
        const f = nutrition.food(usr, recipe_id);
        if (!f || f.source !== "recipe") throw new ToolError("not_found", `No recipe ${recipe_id}.`);
        return { food: showMy(usr, nutrition.saveRecipe(usr, check(RecipeInput, { ...camelKeys({ ...a, ingredients: undefined }), ingredients: (a.ingredients as Record<string, unknown>[]).map((i) => camelKeys(i)) }), "agent", recipe_id)) };
      },
    });

    tool({
      name: "save_meal",
      title: "Save a meal to log again",
      description: "Save a meal as a named combination to log again with log_saved_meal: from a list of items (like log_food's; nothing goes in the diary: the way to set up a meal plan), from a day's meal ({day, meal}), or from specific entry_ids.",
      access: "write",
      inputSchema: { name: z.string().trim().min(1).max(80), notes: z.string().max(4000).optional().describe("With items: how it's made, one step a line"), day: dayArg("With meal: the day it is taken from. Default today"), meal: z.string().max(24).optional(), entry_ids: z.array(z.string().max(40)).min(1).max(40).optional(), items: z.array(z.object(snakeShape(ItemInput.shape))).min(1).max(40).optional().describe("Each: {food_id, amount + unit | grams} or {name, nutrients for its amount}") },
      outputSchema: out({ saved_meal: z.object({ id: z.string(), name: z.string(), kcal: z.number() }) }),
      run: ({ name, notes, day, meal, entry_ids, items }: { name: string; notes?: string; day?: string; meal?: string; entry_ids?: string[]; items?: Record<string, unknown>[] }, usr) => {
        if (!entry_ids && !meal && !items) throw new ToolError("invalid_arguments", "Give items, entry_ids, or day and meal.");
        const m = items ? nutrition.createMeal(usr, name, items.map((i) => check(ItemInput, camelKeys(i))), notes ?? null) : nutrition.saveMeal(usr, name, entry_ids ? { entryIds: entry_ids } : { day: dayOf(usr, day), meal: meal! });
        return { saved_meal: { id: m.id, name: m.name, kcal: m.kcal } };
      },
    });

    tool({
      name: "update_saved_meal",
      title: "Change a saved meal",
      description: "Change a saved meal (id from list_saved_meals): its name, how it's made (notes, one step a line), or its items (all of them, replacing the old). What is left out stays; it keeps its place in the meal plan.",
      access: "write",
      idempotent: true,
      inputSchema: { saved_meal_id: z.string().max(40), name: z.string().trim().min(1).max(80).optional(), notes: z.string().max(4000).nullable().optional(), items: z.array(z.object(snakeShape(ItemInput.shape))).min(1).max(40).optional() },
      outputSchema: out({ saved_meal: z.object({ id: z.string(), name: z.string(), kcal: z.number(), notes: z.string().nullable() }) }),
      run: ({ saved_meal_id, name, notes, items }: { saved_meal_id: string; name?: string; notes?: string | null; items?: Record<string, unknown>[] }, usr) => {
        const m = nutrition.updateSavedMeal(usr, saved_meal_id, { name, notes, items: items?.map((i) => check(ItemInput, camelKeys(i))) });
        return { saved_meal: { id: m.id, name: m.name, kcal: m.kcal, notes: m.notes } };
      },
    });

    tool({
      name: "set_meal_plan",
      title: "Set the week's meal plan",
      description: "Replace the person's week of meals (it repeats): items put saved meals on weekdays (1 Monday … 7 Sunday) at a meal; prep says what to prepare on which day; tips are your suggestions. prep or tips left out stay as they are. Read get_meal_plan first: this replaces every item (change_meal_plan changes only some).",
      access: "write",
      idempotent: true,
      inputSchema: { items: z.array(z.object(snakeShape((PlanInput.shape.items as unknown as { element: z.ZodObject }).element.shape))).max(100), prep: PlanInput.shape.prep, tips: PlanInput.shape.tips },
      outputSchema: PLAN_OUT,
      run: ({ items, prep, tips }: { items: Record<string, unknown>[]; prep?: PlanInput["prep"]; tips?: PlanInput["tips"] }, usr) => showPlan(nutrition.setMealPlan(usr, check(PlanInput, { items: items.map((i) => camelKeys(i)), prep, tips }))),
    });

    tool({
      name: "set_meal_prep",
      title: "Set the meal prep",
      description: "Replace the meal prep: the first day, how many days it feeds, the dishes (recipe: a ref from list_recipes; portions default one a day). The amounts, the shopping, the cooking days and the timeline are worked out from it.",
      access: "write",
      idempotent: true,
      inputSchema: PrepInput.shape,
      outputSchema: PREP_OUT,
      run: (a: Record<string, unknown>, usr) => showPrep(nutrition.setPrep(usr, check(PrepInput, a), "agent")),
    });

    tool({
      name: "change_meal_plan",
      title: "Change some planned meals",
      description: "Add or remove single meals of the week's plan, the rest stays: remove takes item ids from get_meal_plan; add puts a saved meal (or a recipe, one serving) on weekdays (1 Monday … 7 Sunday) at a meal. To swap a meal, remove it and add the other in one call.",
      access: "write",
      inputSchema: {
        add: z.array(z.object({ weekdays: PlanInput.shape.items.element.shape.weekdays, meal: PlanInput.shape.items.element.shape.meal, saved_meal_id: PlanInput.shape.items.element.shape.savedMealId })).max(50).optional(),
        remove: z.array(z.string().max(80)).max(100).optional(),
      },
      outputSchema: PLAN_OUT,
      run: ({ add, remove }: { add?: { weekdays: number[]; meal: string; saved_meal_id: string }[]; remove?: string[] }, usr) => showPlan(nutrition.changePlan(usr, { add: (add ?? []).map(({ saved_meal_id, ...i }) => ({ ...i, savedMealId: saved_meal_id })), remove: remove ?? [] })),
    });

    tool({
      name: "change_meal_prep",
      title: "Change the meal prep",
      description: "Change parts of the meal prep, the rest stays: its first day, its days (portions follow), cooking the day before, freezing; add recipes (refs from list_recipes), change a dish's portions or meal, or remove dishes (recipe ids from get_meal_prep). Everything is worked out again.",
      access: "write",
      inputSchema: {
        start: PrepInput.shape.start.optional(), days: PrepInput.shape.days.optional(), cook_the_day_before: z.boolean().optional(), freeze: z.boolean().optional(),
        remove: z.array(z.string().max(80)).max(12).optional(),
        add: z.array(z.string().max(80)).max(12).optional(),
        change: z.array(z.object({ recipe: z.string().max(80), portions: z.number().int().min(1).max(60).optional(), meal: z.string().max(24).optional() })).max(12).optional(),
      },
      outputSchema: PREP_OUT,
      run: ({ start, days, cook_the_day_before, freeze, remove, add, change }: { start?: string; days?: number; cook_the_day_before?: boolean; freeze?: boolean; remove?: string[]; add?: string[]; change?: { recipe: string; portions?: number; meal?: string }[] }, usr) => {
        const dish = (recipe: string) => {
          const i = nutrition.mealPrep(usr).items.find((x) => x.recipeId === recipe);
          if (!i) throw new ToolError("not_found", `${recipe} isn't in the meal prep.`);
          return i.id;
        };
        // every dish named is there before anything changes
        for (const r of [...(remove ?? []), ...(change ?? []).map((c) => c.recipe).filter((r) => !add?.includes(r))]) dish(r);
        const patch = Object.fromEntries(Object.entries({ start, days, before: cook_the_day_before, freeze }).filter(([, v]) => v !== undefined));
        if (Object.keys(patch).length) nutrition.changePrep(usr, patch);
        for (const r of remove ?? []) nutrition.removeFromPrep(usr, dish(r));
        for (const r of add ?? []) nutrition.addToPrep(usr, r, "agent");
        for (const { recipe, ...c } of change ?? []) nutrition.changePrepItem(usr, dish(recipe), c, "agent");
        return showPrep(nutrition.mealPrep(usr));
      },
    });

    tool({
      name: "put_prep_on_meal_plan",
      title: "Put the meal prep on the meal plan",
      description: "Put the meal prep's dishes on the week's meal plan, in place of what is planned at those meals on those days.",
      access: "write",
      idempotent: true,
      inputSchema: {},
      outputSchema: PLAN_OUT,
      run: (_a: unknown, usr) => showPlan(nutrition.prepToPlan(usr, "agent")),
    });

    tool({
      name: "tick_shopping",
      title: "Tick the shopping list",
      description: "Mark items of the shopping list as bought, or not (bought false), by their names from get_shopping_list. list as there: week (default) or prep.",
      access: "write",
      idempotent: true,
      inputSchema: { names: z.array(z.string().max(200)).min(1).max(200), bought: z.boolean().optional().describe("Default true"), list: z.enum(["week", "prep"]).optional() },
      outputSchema: out({ ticked: z.number(), left: z.number() }),
      run: ({ names, bought, list }: { names: string[]; bought?: boolean; list?: "week" | "prep" }, usr) => {
        const items = nutrition.shoppingList(usr, list);
        const missing = names.find((n) => !items.some((i) => i.name === n));
        if (missing !== undefined) throw new ToolError("not_found", `${missing} isn't on the list.`);
        const hit = items.filter((i) => names.includes(i.name));
        for (const i of hit) nutrition.tickShopping(usr, i.key, bought ?? true, list);
        return { ticked: hit.length, left: nutrition.shoppingList(usr, list).filter((i) => !i.done).length };
      },
    });

    tool({
      name: "keep_recipe",
      title: "Make a built-in recipe theirs",
      description: "Copy a built-in recipe (ref from list_recipes with food_id null) into the person's own, so update_recipe can change it. Returns its recipe_id.",
      access: "write",
      idempotent: true,
      inputSchema: { ref: z.string().max(80) },
      outputSchema: out({ recipe_id: z.string(), name: z.string() }),
      run: ({ ref }: { ref: string }, usr) => {
        const r = nutrition.keepIdea(usr, ref, "agent");
        return { recipe_id: r.id, name: r.name };
      },
    });

    tool({
      name: "delete_food",
      title: "Delete a food or a recipe",
      description: "Delete one of the person's own foods (`my:…`) or recipes (`recipe:…`). It leaves their lists; what was already logged with it stays in the diary. Built-in foods can't be deleted.",
      access: "write",
      destructive: true,
      inputSchema: { food_id: z.string().max(80) },
      outputSchema: out({ deleted: z.string() }),
      run: ({ food_id }: { food_id: string }, usr) => {
        nutrition.archiveFood(usr, food_id);
        return { deleted: food_id };
      },
    });

    tool({
      name: "delete_saved_meal",
      title: "Delete a saved meal",
      description: "Delete a saved meal (id from list_saved_meals), and take it off the meal plan. The diary keeps what was logged. Permanent.",
      access: "write",
      destructive: true,
      inputSchema: { saved_meal_id: z.string().max(80) },
      outputSchema: out({ deleted: z.string() }),
      run: ({ saved_meal_id }: { saved_meal_id: string }, usr) => {
        nutrition.deleteSavedMeal(usr, saved_meal_id);
        return { deleted: saved_meal_id };
      },
    });

    tool({
      name: "delete_record",
      title: "Delete a weigh-in, exercise, measurement or fast",
      description: "Delete one record: a weight by its day (YYYY-MM-DD), an exercise by its id (get_day), a measurement by its id (list_measurements), a fast by its id (get_fasting). Permanent.",
      access: "write",
      destructive: true,
      inputSchema: { kind: z.enum(["weight", "exercise", "measurement", "fast"]), id: z.string().min(1).max(80) },
      outputSchema: out({ kind: z.string(), deleted: z.string() }),
      run: ({ kind, id }: { kind: "weight" | "exercise" | "measurement" | "fast"; id: string }, usr) => {
        ({ weight: () => nutrition.deleteWeight(usr, id), exercise: () => nutrition.deleteExercise(usr, id), measurement: () => nutrition.deleteMeasurement(usr, id), fast: () => nutrition.deleteFast(usr, id) })[kind]();
        return { kind, deleted: id };
      },
    });

    tool({
      name: "list_measurements",
      title: "Read the body measurements",
      description: "The person's body measurements (waist, chest, …) in cm, each with its day and id.",
      access: "read",
      inputSchema: {},
      outputSchema: out({ measurements: z.array(z.object({ id: z.string(), day: DAY, kind: z.string(), cm: z.number() })) }),
      run: (_a: unknown, usr) => ({ measurements: nutrition.measurements(usr) }),
    });

    tool({
      name: "set_recipe_photo",
      title: "Give a recipe a picture",
      description: "Store a picture of a recipe (recipe_id `recipe:…`), in place of the one it has. image_base64 is the JPEG, PNG or WebP bytes, base64 (no data: prefix), 15 MB at most.",
      access: "write",
      idempotent: true,
      inputSchema: { recipe_id: z.string().max(80), image_base64: z.string().min(8) },
      outputSchema: out({ recipe_id: z.string(), photo: z.string() }),
      run: ({ recipe_id, image_base64 }: { recipe_id: string; image_base64: string }, usr) => {
        const r = nutrition.setRecipePhoto(usr, recipe_id, photoFrom(image_base64));
        return { recipe_id: r.id, photo: r.ownPhoto! };
      },
    });

    tool({
      name: "log_saved_meal",
      title: "Log a saved meal",
      description: "Log a saved meal (id from list_saved_meals) on a day and meal (default today, meal by the time of day).",
      access: "write",
      inputSchema: { saved_meal_id: z.string().max(40), day: dayArg(), meal: z.string().max(24).optional() },
      outputSchema: out({ entries: z.array(ENTRY), day: TOTALS }),
      targets: (_a, r) => entryUris(r.entries),
      run: ({ saved_meal_id, day, meal }: { saved_meal_id: string; day?: string; meal?: string }, usr) => {
        const d = dayOf(usr, day);
        const entries = nutrition.logSavedMeal(usr, saved_meal_id, { day: d, meal }, "agent");
        announce(usr, [d]);
        return { entries: entries.map(showEntry), day: totalsOf(nutrition, usr, d) };
      },
    });

    tool({
      name: "set_favorite",
      title: "Favorite a food",
      description: "Star or unstar a food (any food_id) so it comes up first for the person.",
      access: "write",
      idempotent: true,
      inputSchema: { food_id: z.string().max(80), favorite: z.boolean().optional().describe("Default true; false removes the star") },
      outputSchema: out({ food_id: z.string(), favorite: z.boolean() }),
      run: ({ food_id, favorite }: { food_id: string; favorite?: boolean }, usr) => {
        nutrition.setFavorite(usr, food_id, favorite ?? true);
        return { food_id, favorite: nutrition.isFavorite(usr, food_id) };
      },
    });

    // ───── write: body, water, exercise, fasting, days, settings

    tool({
      name: "log_weight",
      title: "Log weight",
      description: "Record the weight of a day (default today) in kg or lb (one of them), and optionally body fat in percent. One weight per day: logging again replaces it. Returns the weight in kg and the smoothed trend.",
      access: "write",
      idempotent: true,
      inputSchema: { day: dayArg(), kg: z.number().positive().optional(), lb: z.number().positive().optional(), body_fat: z.number().optional().describe("Percent, 2 to 70") },
      outputSchema: out({ day: DAY, kg: z.number(), body_fat: z.number().nullable(), trend_kg: z.number().nullable() }),
      targets: (_a, r) => [dayUri(r.day)],
      run: ({ day, kg, lb, body_fat }: { day?: string; kg?: number; lb?: number; body_fat?: number }, usr) => {
        if ((kg === undefined) === (lb === undefined)) throw new ToolError("invalid_arguments", "Give the weight as kg or as lb, not both.");
        const d = dayOf(usr, day);
        const value = r2(kg ?? lb! * LB);
        nutrition.logWeight(usr, d, value, body_fat ?? null);
        announce(usr, [d]);
        const w = nutrition.weights(usr, d, d)[0]!;
        const h = history(nutrition, usr, d, d).days[0];
        return { day: d, kg: w.kg, body_fat: w.bodyFat, trend_kg: h?.trendKg == null ? null : r2(h.trendKg) };
      },
    });

    tool({
      name: "log_measurement",
      title: "Log a body measurement",
      description: `Record a body measurement (${MEASUREMENTS.join(", ")}) on a day (default today) in cm or inches (one of them). One per kind and day: logging again replaces it.`,
      access: "write",
      idempotent: true,
      inputSchema: { day: dayArg(), kind: z.enum(MEASUREMENTS), cm: z.number().positive().optional(), inches: z.number().positive().optional() },
      outputSchema: out({ day: DAY, kind: z.string(), cm: z.number() }),
      run: ({ day, kind, cm, inches }: { day?: string; kind: (typeof MEASUREMENTS)[number]; cm?: number; inches?: number }, usr) => {
        if ((cm === undefined) === (inches === undefined)) throw new ToolError("invalid_arguments", "Give the length as cm or as inches, not both.");
        const d = dayOf(usr, day);
        const value = r1(cm ?? inches! * IN);
        nutrition.logMeasurement(usr, d, kind, value);
        return { day: d, kind, cm: value };
      },
    });

    tool({
      name: "log_water",
      title: "Log water",
      description: "Add water to a day (default today) in ml or oz (one of them). A negative amount undoes some (the day's total never goes below 0). Returns the day's total in ml and the goal.",
      access: "write",
      inputSchema: { day: dayArg(), ml: z.number().optional(), oz: z.number().optional() },
      outputSchema: out({ day: DAY, total_ml: z.number(), goal_ml: z.number() }),
      targets: (_a, r) => [dayUri(r.day)],
      run: ({ day, ml, oz }: { day?: string; ml?: number; oz?: number }, usr) => {
        if ((ml === undefined) === (oz === undefined)) throw new ToolError("invalid_arguments", "Give the amount as ml or as oz, not both.");
        const d = dayOf(usr, day);
        const total = nutrition.addWater(usr, d, Math.round(ml ?? oz! * OZ));
        announce(usr, [d]);
        return { day: d, total_ml: Math.round(total), goal_ml: Math.round(targetsOn(nutrition, usr, d).waterMl) };
      },
    });

    tool({
      name: "log_exercise",
      title: "Log exercise",
      description: "Record exercise on a day (default today): a name, the kcal burned, optional minutes and steps. Depending on the person's setting some of it goes back on the day's calories (see get_day exercise.added_back_kcal).",
      access: "write",
      inputSchema: { day: dayArg(), name: z.string().trim().min(1).max(80), minutes: z.number().min(0).max(1440).optional(), kcal: z.number().min(0).max(19999), steps: z.number().int().min(0).max(200000).optional() },
      outputSchema: out({ id: z.string(), day: DAY, day_exercise_kcal: z.number() }),
      targets: (_a, r) => [dayUri(r.day)],
      run: ({ day, name, minutes, kcal, steps }: { day?: string; name: string; minutes?: number; kcal: number; steps?: number }, usr) => {
        const d = dayOf(usr, day);
        const id = nutrition.addExercise(usr, { day: d, name, minutes, kcal, steps }, "agent");
        announce(usr, [d]);
        return { id, day: d, day_exercise_kcal: Math.round(nutrition.exercise(usr, d).reduce((a, e) => a + e.kcal, 0)) };
      },
    });

    const FAST = z.object({ id: z.string(), started_at: z.string(), ends_at: z.string(), target_hours: z.number() });
    tool({
      name: "start_fast",
      title: "Start a fast",
      description: "Start a fast now, or at started_at (ISO 8601, not in the future). target_hours default is the person's setting (1 to 168). Refused when a fast is already going.",
      access: "write",
      inputSchema: { target_hours: z.number().min(1).max(168).optional(), started_at: z.string().datetime({ offset: true }).optional() },
      outputSchema: out({ fast: FAST }),
      run: ({ target_hours, started_at }: { target_hours?: number; started_at?: string }, usr) => {
        const f = nutrition.startFast(usr, target_hours, started_at ? Date.parse(started_at) : undefined);
        return { fast: { id: f.id, started_at: iso(f.startedAt), ends_at: iso(f.endsAt), target_hours: f.targetHours } };
      },
    });

    tool({
      name: "end_fast",
      title: "End the fast",
      description: "End the current fast now. Returns its length in hours and whether it reached its target.",
      access: "write",
      inputSchema: {},
      outputSchema: out({ hours: z.number(), reached: z.boolean(), target_hours: z.number() }),
      run: (_a: unknown, usr) => {
        nutrition.endFast(usr);
        const f = nutrition.fasts(usr, 1)[0]!;
        return { hours: r1(f.hours), reached: f.reached, target_hours: f.targetHours };
      },
    });

    tool({
      name: "set_day",
      title: "Mark a day complete, add a note",
      description: "Set a day's flag and note. complete true says everything eaten that day is logged (the coach only learns from complete days); false marks it partial; null clears it. note is free text (empty string clears it).",
      access: "write",
      idempotent: true,
      inputSchema: { day: DAY, complete: z.boolean().nullable().optional(), note: z.string().max(1000).nullable().optional() },
      outputSchema: out({ day: DAY, complete: z.boolean().nullable(), note: z.string().nullable() }),
      targets: (_a, r) => [dayUri(r.day)],
      run: ({ day, complete, note }: { day: string; complete?: boolean | null; note?: string | null }, usr) => {
        nutrition.setDay(usr, needDay(day), { complete, note });
        announce(usr, [day]);
        return { day, ...nutrition.dayFlags(usr, day) };
      },
    });

    tool({
      name: "update_settings",
      title: "Change the settings",
      description:
        "Change settings; send only what changes. Profile: sex, birth_date, height_cm, activity (sedentary, light, moderate, active, very). Goal: goal (lose, maintain, gain), rate_kg per week, target_kg. mode: formula (from the body), coach (the weekly check-in's) or manual (manual_kcal, manual_protein, manual_carbs, manual_fat). Macros: preset (balanced, highProtein, lowCarb, keto, lowFat, custom), protein_per_kg, protein_pct, fat_pct, carbs_pct. meals: the person's whole list [{id, name}]. Units: weight_unit kg|lb, height_unit cm|in, water_unit ml|oz, energy_unit kcal|kJ. Also water_ml goal, fast_hours, checkin_day (0 Sunday), exercise_add_back none|half|all, micros {nutrientId: target or null}, schedule (7 kcal offsets, Sunday first). Returns today's targets.",
      access: "write",
      idempotent: true,
      inputSchema: snakeShape(SettingsPatch.shape),
      outputSchema: out({ targets_today: z.object({ day: DAY, kcal: z.number(), protein: z.number(), carbs: z.number(), fat: z.number(), fiber: z.number(), water_ml: z.number(), source: z.string() }), mode: z.string(), meals: z.array(z.object({ id: z.string(), name: z.string().nullable() })) }),
      run: (a: Record<string, unknown>, usr) => {
        const s = nutrition.updateSettings(usr, check(SettingsPatch, camelKeys(a)));
        const d = today(usr);
        const t = targetsOn(nutrition, usr, d, s);
        announce(usr, [d]);
        return { targets_today: { day: d, kcal: Math.round(t.kcal), protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat), fiber: Math.round(t.fiber), water_ml: Math.round(t.waterMl), source: t.source }, mode: s.plan.mode, meals: s.meals };
      },
    });

    tool({
      name: "apply_checkin",
      title: "Apply the weekly check-in",
      description: "Make the coach's weekly recommendation (see weekly_checkin) the person's target: switches the energy mode to coach. Only when the person agreed.",
      access: "write",
      inputSchema: {},
      outputSchema: out(CHECKIN.shape),
      run: (_a: unknown, usr) => {
        const c = applyCheckIn(nutrition, usr);
        announce(usr, [today(usr)]);
        return showCheckIn(c, true);
      },
    });

    // ───── resources

    // ownwing://nutrition/day/<YYYY-MM-DD>: a day, as get_day returns it
    server.registerResource(
      "day",
      new ResourceTemplate(`ownwing://${APP}/day/{day}`, { list: undefined }),
      { title: "A day", description: "One day of the diary (YYYY-MM-DD): targets, eaten, remaining, meals with entries, water, exercise.", mimeType: "application/json" },
      (uri, _vars, extra) => {
        const usr = usrOf(contextOf(extra));
        const p = parseResourceUri(uri.href, APP);
        if (p?.kind !== "day" || !validDay(p.id)) throw new ToolError("not_found", "No such day.");
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(showDay(daySummary(nutrition, usr, p.id))) }] };
      },
    );
    // ownwing://nutrition/entry/<id>: one diary entry
    server.registerResource(
      "entry",
      new ResourceTemplate(`ownwing://${APP}/entry/{id}`, { list: undefined }),
      { title: "A diary entry", description: "One entry of the diary by id: what, how much, its nutrients.", mimeType: "application/json" },
      (uri, _vars, extra) => {
        const usr = usrOf(contextOf(extra));
        const p = parseResourceUri(uri.href, APP);
        const e = p?.kind === "entry" ? nutrition.entry(usr, p.id) : null;
        if (!e) throw new ToolError("not_found", "No such entry.");
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(showEntry(e)) }] };
      },
    );
    return server;
  };

  const handler = createMcpHandler({
    publicKey: publicKey!,
    issuer,
    audience: clientId,
    create: build,
    subscriptions,
    canSee: (ctx, uri) => {
      const p = parseResourceUri(uri, APP);
      if (!p || !ctx.usr) return false;
      if (p.kind === "day") return validDay(p.id);
      if (p.kind === "entry") return nutrition.entry(ctx.usr, p.id) !== null;
      return false;
    },
  });

  return {
    handle: handler.handle,
    close: handler.close,
    subscriptions,
    /** The service's `onChange`: tell the agents watching this person's today. */
    notify: (change: Change) => {
      if (change.what !== "diary" && change.what !== "body" && change.what !== "settings") return;
      void subscriptions.publish(dayUri(nutrition.today(change.usr)), { usr: change.usr });
    },
  };
}
