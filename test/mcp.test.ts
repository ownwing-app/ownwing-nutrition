import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { testAgentToken, testIssuer } from "@ownwing/sdk/testing";
import { configFromEnv } from "../src/config.js";
import { Catalog, type Food } from "../src/foods.js";
import { ideaOf } from "../src/ideas.js";
import { createNutritionMcp } from "../src/mcp.js";
import { OffBusyError } from "../src/off.js";
import { daySummary } from "../src/reports.js";
import { Nutrition } from "../src/service.js";

const id = testIssuer("https://ownwing.example.com");
const config = configFromEnv({ NUTRITION_PUBLIC_URL: "https://nutrition.example.com", OWNWING_ID_ISSUER: id.issuer, OWNWING_ID_PUBLIC_KEY: id.publicKey });

const food = (over: Partial<Food> & { id: string; name: string }): Food => ({ source: "off", brand: null, barcode: null, category: null, per100: {}, servings: [], kind: "food", ...over });
const OATS = food({ id: "usda:1", source: "usda", name: "Oat flakes", per100: { kcal: 380, protein: 13, carbs: 60, fat: 7, fiber: 10 }, servings: [{ label: "1 cup", grams: 80 }] });
const BAR = food({ id: "off:3017620422003", name: "Choco bar", brand: "Spreadco", barcode: "3017620422003", per100: { kcal: 500, protein: 6, carbs: 55, fat: 28 }, servings: [{ label: "1 bar", grams: 40 }] });
const REMOTE_BAR = food({ id: "off:5449000000996", name: "Fizz cola", barcode: "5449000000996", per100: { kcal: 42, protein: 0, carbs: 10.6, fat: 0 }, servings: [{ label: "1 can", grams: 330 }] });

let nutrition: Nutrition;
let catalog: Catalog;
let mcp: ReturnType<typeof createNutritionMcp>;
let lookups: string[];
let busy: boolean;
const clock = { now: () => Date.parse("2026-12-20T12:30:00Z") };

beforeEach(() => {
  lookups = [];
  busy = false;
  catalog = new Catalog(null, ":memory:");
  catalog.saveProduct(OATS);
  catalog.saveProduct(BAR);
  nutrition = new Nutrition(
    ":memory:",
    catalog,
    {
      lookup: async (code) => {
        lookups.push(code);
        if (busy) throw new OffBusyError();
        return code === REMOTE_BAR.barcode ? REMOTE_BAR : null;
      },
      search: async () => [],
    },
    clock,
  );
  mcp = createNutritionMcp(config, nutrition);
  nutrition.onChange = mcp.notify;
});

afterEach(async () => {
  await mcp.close();
});

/** An agent connected the way the gateway connects: its exchanged token for `nutrition`. */
async function agent(o: { scope?: string; access?: "read" | "write"; sub?: string; usr?: string } = {}) {
  const token = testAgentToken(id, { audience: "nutrition", scope: o.scope ?? "use", access: o.access ?? "write", ...(o.sub ? { sub: o.sub } : {}), claims: { usr: o.usr ?? "ana", name: "Ana" } });
  const client = new Client({ name: "agent", version: "1" });
  const updated: string[] = [];
  client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => void updated.push(n.params.uri));
  const transport = new StreamableHTTPClientTransport(new URL("https://nutrition.example.com/mcp"), {
    fetch: ((u: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      return mcp.handle(new Request(u, { ...init, headers }));
    }) as typeof fetch,
  });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    // an answer that isn't what the tool declares: the agent sees an error though the work was done
    const said = JSON.stringify(r.content);
    if (r.isError && /output validation/i.test(said)) throw new Error(`${name}: ${said}`);
    return { error: r.isError ? ((r.structuredContent as { error?: { code: string } } | undefined)?.error?.code ?? "invalid_input") : null, message: (r.structuredContent as any)?.error?.message as string | undefined, data: r.structuredContent as any };
  };
  return { client, call, updated };
}

// a 1x1 PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("Nutrition's MCP server", () => {
  it("is closed to anyone without the gateway's token", async () => {
    const post = (headers: Record<string, string>) => mcp.handle(new Request("https://nutrition.example.com/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: "{}" }));
    expect((await post({})).status).toBe(401);
    const plain = id.sign({ sub: "owner", aud: "nutrition", usr: "ana", auth_time: 1, amr: ["device"], scope: "use" });
    expect((await post({ authorization: `Bearer ${plain}` })).status).toBe(401);
  });

  it("lists plain tools, read ones read-only, deletes destructive", async () => {
    const { client } = await agent();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["get_day", "search_foods", "search_open_food_facts", "lookup_barcode", "get_food", "recent_foods", "frequent_foods", "list_my_foods", "list_saved_meals", "list_recipes", "get_recipe", "get_meal_prep", "get_history", "nutrient_report", "get_settings", "weekly_checkin", "list_nutrients", "get_fasting", "log_food", "attach_meal_photo", "update_entry", "delete_entries", "copy_meal", "move_entries", "create_food", "update_food", "create_recipe", "update_recipe", "save_meal", "update_saved_meal", "get_meal_plan", "set_meal_plan", "change_meal_plan", "change_meal_prep", "put_prep_on_meal_plan", "tick_shopping", "keep_recipe", "delete_food", "delete_saved_meal", "delete_record", "list_measurements", "get_shopping_list", "log_saved_meal", "set_favorite", "log_weight", "log_measurement", "log_water", "log_exercise", "start_fast", "end_fast", "set_day", "update_settings", "apply_checkin"]) expect(names).toContain(n);
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(by.get_day!.annotations?.readOnlyHint).toBe(true);
    expect(by.get_day!.outputSchema).toBeTruthy();
    for (const n of names.filter((n) => n.startsWith("delete_"))) expect(by[n]!.annotations).toMatchObject({ destructiveHint: true });
    expect(by.set_favorite!.annotations).toMatchObject({ idempotentHint: true });
    expect(by.log_food!.inputSchema.properties).toHaveProperty("items");
    expect(client.getInstructions()).toContain("log_food");
    await client.close();
  });

  it("needs write access to change anything, and the use role for everything", async () => {
    const reader = await agent({ access: "read" });
    expect((await reader.call("log_food", { items: [{ name: "x", nutrients: { kcal: 1 } }] })).error).toBe("forbidden");
    expect((await reader.call("log_weight", { kg: 70 })).error).toBe("forbidden");
    expect((await reader.call("get_day")).error).toBeNull();
    const stranger = await agent({ scope: "other" });
    expect((await stranger.call("get_day")).error).toBe("forbidden");
  });

  it("logs a database food with a serving, then with grams", async () => {
    const { call } = await agent();
    const a = await call("log_food", { meal: "breakfast", items: [{ food_id: "usda:1", amount: 1.5, unit: "1 cup" }] });
    expect(a.error).toBeNull();
    expect(a.data.entries[0]).toMatchObject({ name: "Oat flakes", amount: 1.5, unit: "1 cup", grams: 120, kcal: 456, source: "food", meal: "breakfast" });
    expect(a.data.day).toMatchObject({ day: "2026-12-20", eaten: { kcal: 456 } });
    const b = await call("log_food", { meal: "breakfast", items: [{ food_id: "off:3017620422003", grams: 20 }] });
    expect(b.data.entries[0]).toMatchObject({ kcal: 100, fat: 5.6, grams: 20 });
    expect(b.data.day.eaten.kcal).toBe(556);
    expect((await call("log_food", { items: [{ food_id: "usda:1", unit: "1 bucket" }] })).error).toBe("invalid_arguments");
    expect((await call("log_food", { items: [{ food_id: "usda:nope" }] })).error).toBe("not_found");
  });

  it("logs a plate of AI-estimated items and reads the day back", async () => {
    const { call } = await agent();
    const r = await call("log_food", {
      meal: "lunch",
      items: [
        { name: "Grilled chicken breast", grams: 150, nutrients: { kcal: 248, protein: 46, carbs: 0, fat: 5.4, satFat: 1.5, sodium: 110 } },
        { name: "White rice, cooked", grams: 180, nutrients: { kcal: 234, protein: 4.9, carbs: 51, fat: 0.5, fiber: 0.6 } },
        { name: "Olive oil", amount: 1, unit: "tbsp", nutrients: { protein: 0, carbs: 0, fat: 13.5 } },
      ],
    });
    expect(r.error).toBeNull();
    expect(r.data.entries).toHaveLength(3);
    expect(r.data.entries.every((e: any) => e.source === "ai")).toBe(true);
    expect(r.data.entries[2].kcal).toBe(122); // energy from the macros
    expect(r.data.day.eaten.kcal).toBe(604);
    const day = (await call("get_day")).data;
    expect(day.eaten).toMatchObject({ kcal: 604, protein: 50.9 });
    const lunch = day.meals.find((m: any) => m.id === "lunch");
    expect(lunch.entries.map((e: any) => e.name)).toEqual(["Grilled chicken breast", "White rice, cooked", "Olive oil"]);
    expect(day.remaining.kcal).toBe(day.targets.kcal - 604);
    expect(day.entry_count).toBe(3);
    expect((await call("log_food", { items: [{ name: "Mystery" }] })).error).toBe("invalid_arguments");
    expect((await call("log_food", { meal: "brunch", items: [{ name: "x", nutrients: { kcal: 1 } }] })).error).toBe("invalid_arguments");
  });

  it("recomputes an entry's nutrients when updated, and deletes", async () => {
    const { call } = await agent();
    const e = (await call("log_food", { meal: "snacks", items: [{ food_id: "usda:1", amount: 1, unit: "1 cup" }] })).data.entries[0];
    expect(e.kcal).toBe(304);
    const u = await call("update_entry", { entry_id: e.id, amount: 2, meal: "breakfast" });
    expect(u.data.entry).toMatchObject({ amount: 2, kcal: 608, meal: "breakfast" });
    expect(u.data.day.eaten.kcal).toBe(608);
    const q = (await call("log_food", { items: [{ name: "Smoothie", nutrients: { kcal: 200, protein: 5, carbs: 40, fat: 2 } }] })).data.entries[0];
    expect((await call("update_entry", { entry_id: q.id, nutrients: { kcal: 300, protein: 5, carbs: 40, fat: 2 } })).data.entry.kcal).toBe(300);
    expect((await call("update_entry", { entry_id: "nope", amount: 1 })).error).toBe("not_found");
    const d = await call("delete_entries", { entry_ids: [e.id, q.id] });
    expect(d.data.deleted).toBe(2);
    expect(d.data.days[0].eaten.kcal).toBe(0);
    expect((await call("delete_entries", { entry_ids: [e.id] })).error).toBe("not_found");
  });

  it("creates a food from a label and logs it; creates a recipe", async () => {
    const { call } = await agent();
    const f = (await call("create_food", { name: "Protein bar", brand: "Gym Co", serving_label: "1 bar", serving_grams: 50, nutrients: { kcal: 200, protein: 20, carbs: 22, fat: 6, fiber: 8 } })).data.food;
    expect(f).toMatchObject({ kind: "food", source: "my", per100: { kcal: 400, protein: 40 }, servings: [{ label: "1 bar", grams: 50 }] });
    expect((await call("search_foods", { query: "protein bar" })).data.foods[0].id).toBe(f.id);
    const l = await call("log_food", { items: [{ food_id: f.id, amount: 2 }] });
    expect(l.data.entries[0]).toMatchObject({ kcal: 400, protein: 40, unit: "1 bar" });
    const r = (
      await call("create_recipe", {
        name: "Oat bowl",
        servings: 2,
        ingredients: [
          { food_id: "usda:1", grams: 80 },
          { name: "Honey", grams: 20, nutrients: { kcal: 60, carbs: 16 } },
        ],
      })
    ).data.food;
    expect(r).toMatchObject({ kind: "recipe", source: "recipe" });
    expect(r.servings[0].grams).toBe(50);
    const full = (await call("get_food", { food_id: r.id })).data;
    expect(full.ingredients).toHaveLength(2);
    expect(full.per100_nutrients.kcal).toBeGreaterThan(200);
    const eaten = await call("log_food", { items: [{ food_id: r.id, amount: 1 }] });
    expect(eaten.data.entries[0].kcal).toBe(182);
    expect((await call("list_my_foods", { kind: "recipe" })).data.foods).toHaveLength(1);
    expect((await call("update_recipe", { recipe_id: "recipe:nope", name: "x", servings: 1, ingredients: [{ name: "a", nutrients: { kcal: 1 } }] })).error).toBe("not_found");
  });

  it("looks up a barcode at the remote once, then from the cache", async () => {
    const { call } = await agent();
    const a = await call("lookup_barcode", { barcode: "5449000000996" });
    expect(a.data).toMatchObject({ found: true, food: { id: "off:5449000000996", name: "Fizz cola" } });
    const b = await call("lookup_barcode", { barcode: "5449000000996" });
    expect(b.data.found).toBe(true);
    expect(lookups).toEqual(["5449000000996"]);
    const none = await call("lookup_barcode", { barcode: "4006381333931" });
    expect(none.data).toMatchObject({ found: false, food: null });
    expect(none.data.hint).toContain("create_food");
    expect((await call("lookup_barcode", { barcode: "1234567890" })).error).toBe("invalid_arguments");
    busy = true;
    const limited = await call("lookup_barcode", { barcode: "7622210449283" });
    expect(limited.error).toBe("app_error");
    expect(limited.message).toContain("wait a minute");
  });

  it("searches foods and reads one in full", async () => {
    const { call } = await agent();
    const s = (await call("search_foods", { query: "oat" })).data;
    expect(s.foods[0]).toMatchObject({ id: "usda:1", per100: { kcal: 380, protein: 13, carbs: 60, fat: 7 } });
    expect(s.open_food_facts_available).toBe(true);
    expect((await call("search_open_food_facts", { query: "cola" })).data.foods).toEqual([]);
    const g = (await call("get_food", { food_id: "usda:1" })).data;
    expect(g.per100_nutrients.fiber).toBe(10);
    expect((await call("get_food", { food_id: "usda:999" })).error).toBe("not_found");
    expect((await call("set_favorite", { food_id: "usda:1" })).data.favorite).toBe(true);
    expect((await call("set_favorite", { food_id: "usda:1", favorite: false })).data.favorite).toBe(false);
    const nut = (await call("list_nutrients")).data.nutrients;
    expect(nut.find((n: any) => n.id === "sodium")).toMatchObject({ unit: "mg", is_limit: true });
  });

  it("logs weight, water, exercise and reads the history", async () => {
    const { call } = await agent();
    expect((await call("log_weight", { day: "2026-12-18", lb: 176 })).data.kg).toBe(79.83);
    const w = await call("log_weight", { day: "2026-12-19", kg: 79.5, body_fat: 20 });
    expect(w.data).toMatchObject({ kg: 79.5, body_fat: 20 });
    expect((await call("log_weight", { kg: 80, lb: 176 })).error).toBe("invalid_arguments");
    expect((await call("log_weight", { day: "2026-12-19", kg: 79.2 })).data.kg).toBe(79.2); // upsert
    expect((await call("log_water", { ml: 500 })).data.total_ml).toBe(500);
    expect((await call("log_water", { ml: -200 })).data.total_ml).toBe(300);
    await call("log_exercise", { name: "Run", minutes: 30, kcal: 300 });
    await call("log_food", { day: "2026-12-19", items: [{ name: "Dinner", nutrients: { kcal: 2000, protein: 100, carbs: 200, fat: 80 } }] });
    const h = (await call("get_history", { from: "2026-12-17", to: "2026-12-20" })).data;
    expect(h.days).toHaveLength(4);
    expect(h.days.find((d: any) => d.day === "2026-12-19")).toMatchObject({ kcal: 2000, weight_kg: 79.2 });
    expect(h.days[3]).toMatchObject({ water_ml: 300, exercise_kcal: 300 });
    expect(h.averages.logged_days).toBe(1);
    expect(h.weight.change_kg).toBeCloseTo(-0.63, 1);
    expect((await call("get_history", { from: "2024-01-01", to: "2026-12-20" })).error).toBe("invalid_arguments");
    expect((await call("log_measurement", { kind: "waist", inches: 32 })).data.cm).toBe(81.3);
  });

  it("reads what the phone measured, and saves a meal plan's meals without touching the diary", async () => {
    const { call } = await agent();
    nutrition.saveHealth("ana", { source: "apple-health", days: [{ day: "2026-12-20", activeKcal: 512.6, restingKcal: 1700, steps: 8000, workouts: [{ id: "a", type: "running", start: "2026-12-20T07:00:00Z", minutes: 30, kcal: 290 }] }] });
    expect((await call("get_day")).data.exercise).toMatchObject({ kcal: 513, health: { active_kcal: 513, resting_kcal: 1700, steps: 8000, workouts: [{ type: "running", kcal: 290 }] } });
    expect((await call("get_history", { from: "2026-12-20", to: "2026-12-20" })).data.days[0]).toMatchObject({ exercise_kcal: 513, resting_kcal: 1700, steps: 8000 });
    expect((await call("get_settings")).data.targets_today).toMatchObject({ burned_kcal: null, burned_source: null });
    const saved = await call("save_meal", { name: "Oat bowl", items: [{ food_id: "usda:1", grams: 50 }, { name: "Milk", grams: 200, nutrients: { kcal: 100, protein: 7, carbs: 10, fat: 3 } }] });
    expect(saved.data.saved_meal).toMatchObject({ name: "Oat bowl", kcal: 290 });
    expect((await call("get_day")).data.entry_count).toBe(0);
    expect((await call("log_saved_meal", { saved_meal_id: saved.data.saved_meal.id })).data.day.eaten).toMatchObject({ kcal: 290 });
    expect((await call("save_meal", { name: "X", items: [{ food_id: "usda:nope" }] })).error).toBe("not_found");
    expect((await call("save_meal", { name: "X" })).error).toBe("invalid_arguments");
  });

  it("puts saved meals on the week, with how to make them, and says what to buy", async () => {
    const { call } = await agent();
    const recipe = (await call("create_recipe", { name: "Stew", servings: 4, notes: "Chop\nCook", ingredients: [{ food_id: "usda:1", grams: 400 }] })).data.food;
    const stew = (await call("save_meal", { name: "Stew bowl", items: [{ food_id: recipe.id, amount: 1 }] })).data.saved_meal;
    const oats = (await call("save_meal", { name: "Oat bowl", notes: "Stir", items: [{ food_id: "usda:1", grams: 50 }] })).data.saved_meal;
    const plan = await call("set_meal_plan", { items: [{ weekdays: [1, 3, 7], meal: "dinner", saved_meal_id: stew.id }, { weekdays: [1, 2, 3, 4, 5, 6, 7], meal: "breakfast", saved_meal_id: oats.id }], prep: [{ weekday: 7, text: "Cook the stew" }], tips: [{ title: "Oil", text: "Measure it" }] });
    expect(plan.data.days[0].items.map((i: any) => i.name)).toEqual(["Oat bowl", "Stew bowl"]);
    expect(plan.data.days[1].items).toHaveLength(1);
    // 3 of the 4 servings (300 g) and 7 bowls of 50 g, one line
    expect((await call("get_shopping_list")).data.items).toMatchObject([{ amount: 650, unit: "g", grams: 650, done: false }]);
    // 2026-12-20 is a Sunday: both are planned, and one eaten is planned no more
    const planned = () => daySummary(nutrition, "ana", "2026-12-20").planned.map((p) => p.name);
    expect(planned()).toEqual(["Oat bowl", "Stew bowl"]);
    await call("log_saved_meal", { saved_meal_id: oats.id, meal: "breakfast" });
    expect(planned()).toEqual(["Stew bowl"]);
    expect(daySummary(nutrition, "ana", "2026-12-13").planned).toEqual([]);
    expect((await call("update_saved_meal", { saved_meal_id: stew.id, notes: "Reheat 3 minutes" })).data.saved_meal).toMatchObject({ name: "Stew bowl", notes: "Reheat 3 minutes" });
    // the advice stays when only the meals change; a deleted meal leaves the plan
    const again = await call("set_meal_plan", { items: [{ weekdays: [1], meal: "dinner", saved_meal_id: stew.id }] });
    expect(again.data).toMatchObject({ prep: [{ weekday: 7 }], tips: [{ title: "Oil" }] });
    nutrition.deleteSavedMeal("ana", stew.id);
    expect((await call("get_meal_plan")).data.days[0].items).toEqual([]);
    expect((await call("set_meal_plan", { items: [{ weekdays: [1], meal: "dinner", saved_meal_id: "nope" }] })).error).toBe("not_found");
  });

  it("adjusts a plan and a prep piece by piece, and removes what it made", async () => {
    const { call } = await agent();
    const recipe = async (name: string) => (await call("create_recipe", { name, servings: 4, steps: [{ text: "Simmer", minutes: 30, hands: false, uses: "stove" }], ingredients: [{ food_id: "usda:1", grams: 400 }] })).data.food.id as string;
    const [stew, soup] = [await recipe("Stew"), await recipe("Soup")];
    const meal = (await call("save_meal", { name: "Oat bowl", items: [{ food_id: "usda:1", grams: 80 }] })).data.saved_meal.id as string;

    // the plan: one meal swapped, the rest stays; an unknown id changes nothing
    const plan = (await call("change_meal_plan", { add: [{ weekdays: [1, 2], meal: "breakfast", saved_meal_id: meal }, { weekdays: [1], meal: "dinner", saved_meal_id: stew }] })).data;
    expect(plan.days.map((d: any) => d.items.length)).toEqual([2, 1, 0, 0, 0, 0, 0]);
    const dinner = plan.days[0].items.find((i: any) => i.meal === "dinner").id;
    expect((await call("change_meal_plan", { remove: [dinner, "nope"] })).error).toBe("not_found");
    const swapped = (await call("change_meal_plan", { remove: [dinner], add: [{ weekdays: [1], meal: "dinner", saved_meal_id: soup }] })).data;
    expect(swapped.days[0].items.map((i: any) => i.name)).toEqual(["Oat bowl", "Soup"]);
    expect(swapped.days[1].items).toHaveLength(1);

    // the prep: its days, dishes and portions
    await call("set_meal_prep", { start: "2026-12-21", days: 5, items: [{ recipe: stew }] });
    const prep = (await call("change_meal_prep", { days: 3, add: [soup], change: [{ recipe: soup, portions: 2, meal: "dinner" }] })).data;
    expect(prep).toMatchObject({ days: 3, items: [{ recipe: stew, portions: 3 }, { recipe: soup, portions: 2, meal: "dinner" }] });
    expect((await call("change_meal_prep", { days: 9, remove: ["recipe:nope"] })).error).toBe("not_found");
    expect((await call("change_meal_prep", { remove: [stew], freeze: false })).data).toMatchObject({ days: 3, freeze: false, items: [{ recipe: soup }] });
    expect((await call("put_prep_on_meal_plan")).data.days[0].items.map((i: any) => i.name)).toContain("Soup");

    // the shopping list
    const name = (await call("get_shopping_list", { list: "prep" })).data.items[0].name;
    expect((await call("tick_shopping", { names: [name], list: "prep" })).data).toEqual({ ticked: 1, left: 0 });
    expect((await call("get_shopping_list", { list: "prep" })).data.items[0].done).toBe(true);
    expect((await call("tick_shopping", { names: ["Gold"], list: "prep" })).error).toBe("not_found");

    // a built-in recipe made theirs, then changed
    for (const i of ideaOf("harira")!.ingredients) catalog.saveProduct(food({ id: i.foodId!, source: "usda", name: i.name!, per100: { kcal: 100 } }));
    const kept = (await call("keep_recipe", { ref: "harira" })).data;
    expect((await call("keep_recipe", { ref: "harira" })).data).toEqual(kept);
    expect((await call("update_recipe", { recipe_id: kept.recipe_id, name: "My harira", servings: 4, ingredients: [{ food_id: "usda:1", grams: 200 }] })).data.food.name).toBe("My harira");

    // removing
    expect((await call("delete_food", { food_id: stew })).data).toEqual({ deleted: stew });
    expect((await call("list_recipes")).data.recipes.some((r: any) => r.food_id === stew)).toBe(false);
    expect((await call("delete_food", { food_id: "usda:1" })).error).toBe("not_found");
    await call("delete_saved_meal", { saved_meal_id: meal });
    expect((await call("list_saved_meals")).data.meals.some((m: any) => m.id === meal)).toBe(false);
    expect((await call("get_meal_plan")).data.days[1].items.some((i: any) => i.name === "Oat bowl")).toBe(false);
    const run = (await call("log_exercise", { name: "Run", kcal: 300 })).data;
    await call("log_weight", { day: "2026-12-20", kg: 80 });
    await call("log_measurement", { day: "2026-12-20", kind: "waist", cm: 90 });
    const waist = (await call("list_measurements")).data.measurements[0];
    expect(waist).toMatchObject({ kind: "waist", cm: 90 });
    for (const [kind, id] of [["exercise", run.id], ["weight", "2026-12-20"], ["measurement", waist.id]]) {
      expect((await call("delete_record", { kind, id })).error).toBeNull();
      expect((await call("delete_record", { kind, id })).error).toBe("not_found");
    }
    expect((await call("list_measurements")).data.measurements).toEqual([]);

    // an agent that may only read can't
    const reader = await agent({ access: "read" });
    expect((await reader.call("delete_food", { food_id: soup }).catch(() => ({ error: "refused" }))).error).toBeTruthy();
  });

  it("answers every read tool as it declares, on an empty and a filled account", async () => {
    const { client, call } = await agent();
    const args: Record<string, Record<string, unknown>> = { list_my_foods: { kind: "recipe" }, search_foods: { query: "oat" }, search_open_food_facts: { query: "oat" }, lookup_barcode: { barcode: BAR.barcode! }, get_food: { food_id: "usda:1" }, get_recipe: { ref: "harira" }, get_history: { from: "2026-12-14", to: "2026-12-20" }, nutrient_report: { from: "2026-12-14", to: "2026-12-20" } };
    const reads = (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name);
    const all = async () => {
      for (const n of reads) expect([n, (await call(n, args[n] ?? {})).error]).toEqual([n, null]);
    };
    await all();
    await call("log_food", { items: [{ food_id: "usda:1", grams: 80 }] });
    await call("log_weight", { kg: 80 });
    await call("log_water", { ml: 250 });
    await call("log_exercise", { name: "Run", kcal: 300, minutes: 30, steps: 4000 });
    await call("start_fast", { target_hours: 16 });
    await call("end_fast");
    const meal = (await call("save_meal", { name: "Oats", items: [{ food_id: "usda:1", grams: 80 }] })).data.saved_meal.id;
    await call("change_meal_plan", { add: [{ weekdays: [7], meal: "lunch", saved_meal_id: meal }] });
    await all();
  });

  it("sets a meal prep from recipes, and gives its timeline and shopping", async () => {
    const { call } = await agent();
    const recipe = (await call("create_recipe", { name: "Stew", servings: 4, category: "main", fridge_days: 3, freezer_days: 60, steps: [{ text: "Chop {400 g} of oats", minutes: 10, hands: true }, { text: "Simmer", minutes: 30, hands: false, uses: "stove" }], ingredients: [{ food_id: "usda:1", grams: 400 }] })).data.food;
    const listed = (await call("list_recipes")).data.recipes;
    expect(listed.find((r: any) => r.food_id === recipe.id)).toMatchObject({ ref: recipe.id, minutes: 40, hands_on_minutes: 10, has_picture: false });
    expect(listed.length).toBeGreaterThan(10);
    expect((await call("get_recipe", { ref: recipe.id, portions: 8 })).data).toMatchObject({ portions: 8, ingredients: [{ amount: 800, unit: "g" }], steps: [{ text: "Chop 800\u00a0g of oats" }, { uses: "stove" }] });
    const prep = (await call("set_meal_prep", { start: "2026-12-21", days: 5, items: [{ recipe: recipe.id }] })).data;
    expect(prep).toMatchObject({ end: "2026-12-25", portions: 5, items: [{ portions: 5, meal: "lunch" }], sessions: [{ day: "2026-12-20", dishes: [{ fridge: 3, freezer: 2, eat_by: "2026-12-23" }] }] });
    expect(prep.sessions[0].steps.map((x: any) => x.text)).toEqual(["Chop 500\u00a0g of oats", "Simmer"]);
    expect((await call("get_shopping_list", { list: "prep" })).data.items).toMatchObject([{ amount: 500, unit: "g" }]);
    // a new version without its steps keeps them
    await call("update_recipe", { recipe_id: recipe.id, name: "Stew", servings: 4, ingredients: [{ food_id: "usda:1", grams: 200 }] });
    expect((await call("get_recipe", { ref: recipe.id })).data).toMatchObject({ minutes: 40, fridge_days: 3 });
    expect((await call("set_meal_prep", { start: "2026-12-21", days: 5, items: [{ recipe: "recipe:nope" }] })).error).toBe("not_found");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
    expect((await call("set_recipe_photo", { recipe_id: recipe.id, image_base64: jpeg })).data.photo).toMatch(/\.jpeg$/);
    expect((await call("set_recipe_photo", { recipe_id: recipe.id, image_base64: "!!!!!!!!" })).error).toBe("invalid_arguments");
  });

  it("reports nutrients against targets", async () => {
    const { call } = await agent();
    await call("log_food", { items: [{ name: "Salty", nutrients: { kcal: 300, protein: 10, carbs: 30, fat: 10, sodium: 1150 } }] });
    const r = (await call("nutrient_report", { from: "2026-12-14", to: "2026-12-20" })).data;
    expect(r.days_logged).toBe(1);
    const na = r.nutrients.find((n: any) => n.id === "sodium");
    expect(na).toMatchObject({ average: 1150, target: 2300, pct: 50, limit: true, unit: "mg" });
    expect(na.top_foods[0].name).toBe("Salty");
  });

  it("attaches a meal photo and refuses what is not an image", async () => {
    const { call } = await agent();
    const e = (await call("log_food", { items: [{ name: "Toast", nutrients: { kcal: 90 } }] })).data.entries[0];
    expect(e.has_photo).toBe(false);
    const ok = await call("attach_meal_photo", { entry_ids: [e.id], image_base64: PNG, mime: "image/png" });
    expect(ok.error).toBeNull();
    expect(ok.data.attached_to).toBe(1);
    expect((await call("get_day")).data.meals.flatMap((m: any) => m.entries).find((x: any) => x.id === e.id).has_photo).toBe(true);
    expect((await call("attach_meal_photo", { entry_ids: [e.id], image_base64: Buffer.from("not an image at all").toString("base64") })).error).toBe("invalid_arguments");
    expect((await call("attach_meal_photo", { entry_ids: ["nope"], image_base64: PNG })).error).toBe("not_found");
  });

  it("changes the settings and the targets follow", async () => {
    const { call } = await agent();
    const before = (await call("get_settings")).data;
    expect(before.mode).toBe("formula");
    expect(before.meals.map((m: any) => m.id)).toEqual(["breakfast", "lunch", "dinner", "snacks"]);
    const u = await call("update_settings", { mode: "manual", manual_kcal: 1800, manual_protein: 140, manual_carbs: 150, manual_fat: 50, weight_unit: "lb" });
    expect(u.error).toBeNull();
    expect(u.data.targets_today).toMatchObject({ kcal: 1800, protein: 140, source: "manual" });
    const after = (await call("get_settings")).data;
    expect(after.targets_today.kcal).toBe(1800);
    expect(after.units.weight).toBe("lb");
    expect((await call("get_day")).data.targets.kcal).toBe(1800);
    expect((await call("update_settings", { manual_kcal: 5 })).error).toBe("invalid_input");
    const c = (await call("weekly_checkin")).data;
    expect(typeof c.kcal).toBe("number");
    expect(c.applied).toBe(false);
  });

  it("copies, moves, saves meals, sets day flags and fasts", async () => {
    const { call } = await agent();
    const e = (await call("log_food", { day: "2026-12-19", meal: "dinner", items: [{ name: "Pasta", nutrients: { kcal: 600, protein: 20, carbs: 90, fat: 15 } }] })).data.entries[0];
    const c = await call("copy_meal", { from_day: "2026-12-19", from_meal: "dinner", to_meal: "lunch" });
    expect(c.data.entries[0]).toMatchObject({ day: "2026-12-20", meal: "lunch", kcal: 600 });
    expect((await call("copy_meal", { from_day: "2020-01-01" })).error).toBe("not_found");
    const m = await call("move_entries", { entry_ids: [c.data.entries[0].id], meal: "dinner" });
    expect(m.data.entries[0].meal).toBe("dinner");
    const saved = (await call("save_meal", { name: "Pasta night", entry_ids: [e.id] })).data.saved_meal;
    expect(saved.kcal).toBe(600);
    expect((await call("list_saved_meals")).data.meals[0].items[0].name).toBe("Pasta");
    const l = await call("log_saved_meal", { saved_meal_id: saved.id, meal: "snacks" });
    expect(l.data.day.eaten.kcal).toBe(1200);
    expect((await call("set_day", { day: "2026-12-20", complete: true, note: "Eating out tonight" })).data).toMatchObject({ complete: true, note: "Eating out tonight" });
    expect((await call("get_day")).data).toMatchObject({ complete: true, note: "Eating out tonight" });
    expect((await call("start_fast", { target_hours: 16 })).data.fast.target_hours).toBe(16);
    expect((await call("start_fast")).error).toBe("invalid_arguments");
    expect((await call("get_fasting")).data.current.target_hours).toBe(16);
    expect((await call("end_fast")).data.reached).toBe(false);
    expect((await call("end_fast")).error).toBe("not_found");
  });

  it("serves days and entries as resources, only to their person", async () => {
    const ana = await agent();
    const sam = await agent({ usr: "sam", sub: "u_abcdefgh23" });
    const e = (await ana.call("log_food", { items: [{ name: "Apple", nutrients: { kcal: 95 } }] })).data.entries[0];
    const dayRes = await ana.client.readResource({ uri: "ownwing://nutrition/day/2026-12-20" });
    expect(JSON.parse((dayRes.contents[0] as { text: string }).text).eaten.kcal).toBe(95);
    const entryRes = await ana.client.readResource({ uri: e.uri });
    expect(JSON.parse((entryRes.contents[0] as { text: string }).text).name).toBe("Apple");
    await expect(sam.client.readResource({ uri: e.uri })).rejects.toThrow();
    expect(JSON.parse(((await sam.client.readResource({ uri: "ownwing://nutrition/day/2026-12-20" })).contents[0] as { text: string }).text).eaten.kcal).toBe(0);
    await expect(ana.client.readResource({ uri: "ownwing://nutrition/day/nope" })).rejects.toThrow();
    await expect(sam.client.subscribeResource({ uri: e.uri })).rejects.toThrow();
    expect((await sam.call("get_day")).data.entry_count).toBe(0);
  });

  it("tells an agent watching today when the diary changes", async () => {
    const { client, call, updated } = await agent();
    await client.subscribeResource({ uri: "ownwing://nutrition/day/2026-12-20" });
    await call("log_food", { items: [{ name: "Apple", nutrients: { kcal: 95 } }] });
    await new Promise((r) => setTimeout(r, 50));
    expect(updated).toContain("ownwing://nutrition/day/2026-12-20");
    await client.close();
  });
});
