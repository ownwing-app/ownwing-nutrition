import { act, button, chart, empty, expr, field, form, hstack, list, repeat, row, screen, grid, section, segmented, text, vstack, when, type Action, type Block, type Color, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import type { Food } from "../foods.js";
import { MICROS, NUTRIENT, NUTRIENTS, type NutrientId } from "../nutrients.js";
import type { Entry, MyFood, Settings } from "../service.js";
import { MACRO_COLOR, amountPlain, amountText, card, cardHeader, column, energy, energyText, failed, fill, holes, lit, mealLabel, NARROW, mealOptions, nutrientName, numberField, split, unitLabel, wideColumn, type U } from "./kit.js";
import { stepLines } from "./meals.js";

/**
 * Finding and logging food: the search (their foods, the ones they eat often, the shared database, Open Food Facts),
 * a food with its serving and the nutrition facts that follow the amount as it's typed, quick add, the barcode, a
 * food of their own, a recipe, a saved meal.
 */

export type Where = { meal: string; day: string; recipe?: string | null };

const enc = (s: string) => encodeURIComponent(s);
const whereQuery = (w: Where) => `meal=${enc(w.meal)}&day=${enc(w.day)}${w.recipe ? `&recipe=${enc(w.recipe)}` : ""}`;

/** The food screen's path for a food id (ids hold a colon). */
export const foodPath = (idExpr: string, w: Where) => `='/api/ui/food?id=' + urlEncode(${idExpr}) + ${lit(`&${whereQuery(w)}`)}`;

// ───── The search

export const ADD_TABS = ["recent", "frequent", "favorites", "mine", "recipes", "meals"] as const;
export type AddTab = (typeof ADD_TABS)[number];

export function addScreen(t: Translator, s: Settings, u: U, w: Where, tab: AddTab): ScreenDocument {
  const inRecipe = !!w.recipe;
  const meal = s.meals.find((m) => m.id === w.meal) ?? s.meals[0];
  const title = inRecipe ? t.t("nutrition.recipe.add_ingredient", "Add an ingredient") : mealLabel(t, meal);
  const logOne = (item: Record<string, unknown>): Action =>
    inRecipe
      ? act.http({ method: "POST", path: `/api/recipes/${enc(w.recipe!)}/ingredients`, body: item as never, then: [act.haptic("success"), act.back()], catch: failed(t) })
      : act.http({ method: "POST", path: "/api/log", body: { day: w.day, meal: w.meal, items: [item] } as never, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success")], catch: failed(t) });
  const foodRow = (f: string, withAdd = true): Block =>
    row({
      title: `=${f}.name`,
      subtitle: `=join(filter([if(${f}.source == 'my', ${lit(t.t("nutrition.badge.mine", "Mine"))}, if(${f}.source == 'recipe', ${lit(t.t("nutrition.badge.recipe", "Recipe"))}, null)), ${f}.brand, ${f}.serving.label + ' · ' + ${energyText(u, `${f}.kcalPerServing`)} + ' ' + ${lit(u.eu)}], x => x != null and x != ''), ' · ')`,
      onTap: act.navigate(foodPath(`${f}.id`, w), "sheet"),
      ...(withAdd ? { trailing: button(t.t("nutrition.add", "Add"), logOne({ foodId: `=${f}.id` }), { icon: "addCircle", iconOnly: true, style: "plain" }) } : {}),
    });
  const entryRow = row({
    title: "=e.name",
    subtitle: `=${amountText("e.amount", "e.unit.label")} + ' · ' + ${energyText(u, "e.kcal")} + ' ' + ${lit(u.eu)}`,
    value: `=if(e.times != null, ${fill(t.t("nutrition.times", "{n}×", holes("n")), { n: "formatNumber(e.times)" }).slice(1)}, null)`,
    onTap: [
      { ...act.navigate(`='/api/ui/food?id=' + urlEncode(e.foodId) + '&amount=' + e.amount + '&unit=' + urlEncode(e.unit.label) + ${lit(`&${whereQuery(w)}`)}`, "sheet"), if: "=e.foodId != null" } as Action,
      { ...(inRecipe ? logOne({ name: "=e.name", amount: "=e.amount", unit: "=e.unit.label", nutrients: "=e.nutrients" }) : act.http({ method: "POST", path: "/api/copy", body: { entryIds: ["=e.id"], to: { day: w.day, meal: w.meal } }, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success")], catch: failed(t) })), if: "=e.foodId == null" } as Action,
    ],
    trailing: button(
      t.t("nutrition.add", "Add"),
      inRecipe
        ? logOne({ foodId: "=e.foodId", name: "=e.name", amount: "=e.amount", unit: "=e.unit.label", nutrients: "=if(e.foodId == null, e.nutrients, null)" })
        : act.http({ method: "POST", path: "/api/copy", body: { entryIds: ["=e.id"], to: { day: w.day, meal: w.meal } }, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success")], catch: failed(t) }),
      { icon: "addCircle", iconOnly: true, style: "plain" },
    ),
  });
  const searching = "len(trim(state.query)) >= 2";
  const listOf = (items: string, template: Block, as: string, key: string) => repeat({ items: expr(`coalesce(${items}, [])`), key: expr(key), as, template });
  const tabs = [
    { value: "recent", label: t.t("nutrition.tab.recent", "Recent") },
    { value: "frequent", label: t.t("nutrition.tab.frequent", "Frequent") },
    { value: "favorites", label: t.t("nutrition.tab.favorites", "Favorites") },
    { value: "mine", label: t.t("nutrition.tab.mine", "My foods") },
    { value: "recipes", label: t.t("nutrition.tab.recipes", "Recipes") },
    ...(inRecipe ? [] : [{ value: "meals", label: t.t("nutrition.tab.meals", "Meals") }]),
  ];
  const browse = column(
    [
      // Six choices don't fit a segmented control on a phone: there they are two rows of three, all in sight.
      { ...segmented({ bind: "tab", options: tabs }), width: "fill", if: `=not (${NARROW})` } as Block,
      grid(
        tabs.map((o) =>
          when(
            `=state.tab == ${lit(o.value)}`,
            button(o.label, act.set("tab", o.value), { style: "primary", size: "small", width: "fill", a11y: { value: t.t("nutrition.tab.selected", "Selected") } }),
            button(o.label, act.set("tab", o.value), { style: "secondary", size: "small", width: "fill" }),
          ),
        ),
        { columns: 3, spacing: "sm", if: `=${NARROW}` },
      ),
      list(
        [
          section([listOf("data.lists.entries", entryRow, "e", "e.id")], { if: "=state.tab == 'recent' or state.tab == 'frequent'", footer: `=if(isEmpty(data.lists.entries), ${lit(t.t("nutrition.lists.empty_recent", "What you log shows here, to add again in one tap."))}, null)` }),
          section([listOf("data.lists.foods", foodRow("f"), "f", "f.id")], { if: "=state.tab == 'favorites'", footer: `=if(isEmpty(data.lists.foods), ${lit(t.t("nutrition.lists.empty_favorites", "Tap the star on a food to keep it here."))}, null)` }),
          section(
            [
              row({ title: t.t("nutrition.food.new", "Create a food"), icon: "add", iconColor: "accent", onTap: act.navigate(`/api/ui/foods/new?${whereQuery(w)}`, "sheet") }),
              listOf("data.lists.foods", foodRow("f"), "f", "f.id"),
            ],
            { if: "=state.tab == 'mine'", footer: t.t("nutrition.lists.mine_footer", "Foods you made, from a label or by hand. An AI app can add them too, from a photo of the label.") },
          ),
          section(
            [
              row({ title: t.t("nutrition.recipe.new", "New recipe"), icon: "add", iconColor: "accent", if: `=${!inRecipe}`, onTap: act.http({ method: "POST", path: "/api/recipes", body: { name: t.t("nutrition.recipe.untitled", "New recipe"), servings: 1, ingredients: [] }, then: act.navigate("='/api/ui/recipe?id=' + urlEncode(result.body.id)"), catch: failed(t) }) }),
              listOf("data.lists.foods", foodRow("f"), "f", "f.id"),
            ],
            { if: "=state.tab == 'recipes'" },
          ),
          section(
            [
              listOf(
                "data.lists.meals",
                row({
                  title: "=m.name",
                  subtitle: `=if(len(m.items) == 1, ${lit(t.t("nutrition.meals.one_item", "1 item"))}, ${fill(t.t("nutrition.meals.items", "{n} items", holes("n")), { n: "formatNumber(len(m.items))" }).slice(1)}) + ' · ' + ${energyText(u, "m.kcal")} + ' ' + ${lit(u.eu)}`,
                  icon: "bookmark",
                  iconColor: "accent",
                  onTap: act.navigate(`='/api/ui/meal?id=' + urlEncode(m.id) + ${lit(`&${whereQuery(w)}`)}`),
                  trailing: button(t.t("nutrition.add", "Add"), act.http({ method: "POST", path: "='/api/meals/' + m.id + '/log'", body: { day: w.day, meal: w.meal }, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success")], catch: failed(t) }), { icon: "addCircle", iconOnly: true, style: "plain" }),
                  swipe: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/meals/' + m.id", refresh: ["lists"], catch: failed(t) }) }],
                  menu: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/meals/' + m.id", refresh: ["lists"], catch: failed(t) }) }],
                }),
                "m",
                "m.id",
              ),
            ],
            { if: "=state.tab == 'meals'", footer: `=if(isEmpty(data.lists.meals), ${lit(t.t("nutrition.lists.empty_meals", "Save a meal from the diary (its … menu) to log it again in one tap."))}, ${lit(t.t("nutrition.lists.meals_footer", "Tap a meal to see what's in it and how to make it; + logs all of it."))})` },
          ),
        ],
        { style: "insetGrouped" },
      ),
    ],
    "md",
  );
  const results = column([list(
    [
      section([listOf("data.results.items", foodRow("f"), "f", "f.id")], {
        footer: `=if(status.results.loading, null, if(isEmpty(data.results.items), ${fill(t.t("nutrition.search.none", "Nothing called “{q}” here yet.", holes("q")), { q: "trim(state.query)" }).slice(1)}, null))`,
      }),
      section(
        [
          row({
            title: t.t("nutrition.search.off", "Search Open Food Facts"),
            subtitle: t.t("nutrition.search.off.sub", "Packaged foods from around the world"),
            icon: "globe",
            iconColor: "teal",
            onTap: act.http({ method: "POST", path: "/api/foods/remote", body: { q: "=trim(state.query)" }, busy: "remoteBusy", then: act.set("remote", "=result.body.items"), catch: failed(t) }),
            trailing: when("=state.remoteBusy", { type: "progress", style: "spinner", label: t.t("nutrition.loading", "Loading") } as Block),
          }),
          listOf("state.remote", foodRow("f"), "f", "f.id"),
        ],
        { footer: t.t("nutrition.search.off.footer", "Open Food Facts is a free database made by its contributors (ODbL). Nutrition asks it only when you tap here or scan a barcode.") },
      ),
    ],
    { style: "insetGrouped" },
  )], "md");
  // in the page's own scroll, so the lists stand on the same edges as the search and the buttons on every device
  const page = (b: Block): Block => ({ type: "scroll", children: [b] }) as Block;
  return screen({
    title,
    ...(inRecipe ? {} : { subtitle: `=${lit(t.t("nutrition.add_food", "Add food"))} + ' · ' + formatDate(${lit(w.day)}, 'dayMonth')` }),
    state: { query: "", tab, remote: [], remoteBusy: false },
    persist: { tab: "screen" },
    data: {
      results: { url: `=if(${searching}, '/api/foods/search?q=' + urlEncode(trim(state.query)), null)` },
      lists: { url: "='/api/foods/list?tab=' + state.tab", on: ["changed"] },
    },
    events: { url: "/api/ui/events" },
    search: { bind: "query", placeholder: t.t("nutrition.search.placeholder", "Search foods") },
    toolbar: [
      { id: "scan", label: t.t("nutrition.scan", "Scan a barcode"), icon: "camera", placement: "primary", action: act.navigate(`/api/ui/barcode?${whereQuery(w)}`, "sheet"), shortcut: "mod+b" },
      ...(inRecipe ? [] : [{ id: "quick", label: t.t("nutrition.quick_add", "Quick add"), icon: "bolt", placement: "primary" as const, action: act.navigate(`/api/ui/quick?${whereQuery(w)}`, "sheet") }]),
    ],
    body: { type: "switch", value: `=if(${searching}, 'search', 'browse')`, cases: { search: page(results) }, default: page(browse) } as Block,
  });
}

// ───── A food, its amount, and its nutrition facts as the amount changes

/** The nutrients, per 100 g, as an expression map literal. */

export function foodScreen(t: Translator, s: Settings, u: U, f: Food | MyFood, w: Where, opts: { entry?: Entry; favorite: boolean; amount?: number; unit?: string }): ScreenDocument {
  const e = opts.entry;
  const units = [...f.servings, { label: "g", grams: 1 }, { label: "oz", grams: 28.3495 }];
  const firstUnit = e?.unit.label ?? opts.unit ?? f.servings[0]?.label ?? "g";
  const unitKnown = units.some((x) => x.label === firstUnit);
  const startUnit = unitKnown ? firstUnit : "g";
  const startAmount = e?.amount ?? opts.amount ?? (startUnit === "g" ? 100 : 1);
  const gramsMap = `{${units.map((x, i) => `${lit(`u${i}`)}: ${x.grams}`).join(", ")}}`;
  const unitIdx = units.findIndex((x) => x.label === startUnit);
  const grams = `(coalesce(state.amount, 0) * coalesce(get(${gramsMap}, state.unit), 0))`;
  // the food's own number written in: an expression per nutrient stays short however many servings it has
  const of = (id: NutrientId) => `(${f.per100[id] ?? 0} * ${grams} / 100)`;
  const has = (id: NutrientId) => typeof f.per100[id] === "number";
  const inRecipe = !!w.recipe;
  const editing = !!e;
  const body: Record<string, unknown> = { amount: "=state.amount", unit: `=get(${`{${units.map((x, i) => `${lit(`u${i}`)}: ${lit(x.label)}`).join(", ")}}`}, state.unit)` };
  const submit: Action = editing
    ? act.http({ method: "PATCH", path: `/api/entries/${enc(e!.id)}`, body: { ...body, meal: "=state.meal", day: "=state.day" } as never, then: [act.haptic("success"), act.back()], catch: failed(t) })
    : inRecipe
      ? act.http({ method: "POST", path: `/api/recipes/${enc(w.recipe!)}/ingredients`, body: { foodId: f.id, ...body } as never, then: [act.haptic("success"), act.back()], catch: failed(t) })
      : act.http({ method: "POST", path: "/api/log", body: { day: "=state.day", meal: "=state.meal", items: [{ foodId: f.id, ...body }] } as never, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success"), act.back()], catch: failed(t) });
  const label = editing ? t.t("nutrition.save", "Save") : inRecipe ? t.t("nutrition.recipe.add", "Add to recipe") : t.t("nutrition.add", "Add");
  // where the calories come from doesn't change with the amount: worked out once
  const kcal3 = { protein: (f.per100.protein ?? 0) * 4, carbs: (f.per100.carbs ?? 0) * 4, fat: (f.per100.fat ?? 0) * 9 };
  const kcal3Sum = kcal3.protein + kcal3.carbs + kcal3.fat;
  const macroLine = (id: "protein" | "carbs" | "fat", color: Color) =>
    hstack(
      [
        { type: "shape", shape: "circle", fill: color, width: 10, height: 10 } as Block,
        text(nutrientName(t, id), { style: "subheadline", grow: 1, lines: 1 }),
        text(`=formatNumber(round(${of(id)}, 1), {maxDecimals: 1}) + ' g'`, { style: "subheadline", weight: "semibold", monospacedDigits: true }),
        text(kcal3Sum > 0 ? `=formatNumber(${Math.round((kcal3[id] / kcal3Sum) * 100) / 100}, {style: 'percent'})` : "", { style: "footnote", color: "ink2", monospacedDigits: true, minWidth: 44, align: "end" }),
      ],
      { spacing: "sm", align: "center" },
    );
  const factRow = (id: NutrientId) => {
    const dv = NUTRIENT[id].dv;
    const amount = `formatNumber(${id === "kcal" ? energy(u, of(id)) : of(id)}, {maxDecimals: ${id === "kcal" ? "0" : `if(${of(id)} >= 100, 0, if(${of(id)} >= 10, 1, 2))`}})`;
    return row({
      title: nutrientName(t, id),
      value: `=${amount} + ' ' + ${lit(unitLabel(t, id, u))}${dv ? ` + '  ·  ' + formatNumber(${of(id)} / ${dv}, {style: 'percent'})` : ""}`,
    });
  };
  const facts = NUTRIENTS.filter((n) => has(n.id) && n.id !== "kcal").map((n) => n.id);
  const main = facts.filter((id) => ["protein", "carbs", "fat", "fiber", "sugar", "addedSugar", "satFat", "transFat", "cholesterol", "sodium"].includes(id));
  const rest = facts.filter((id) => !main.includes(id));
  const toolbar: NonNullable<ScreenDocument["toolbar"]> = [
    {
      id: "fav",
      label: opts.favorite ? t.t("nutrition.favorite.remove", "Remove from favorites") : t.t("nutrition.favorite.add", "Add to favorites"),
      icon: "=if(state.fav, 'starFill', 'star')",
      action: [act.set("fav", "=not state.fav"), act.http({ method: "POST", path: `/api/foods/${enc(f.id)}/favorite`, body: { on: "=state.fav" }, catch: [act.set("fav", "=not state.fav"), failed(t)] })],
    },
  ];
  if (f.source === "my") toolbar.push({ id: "edit", label: t.t("nutrition.edit", "Edit"), icon: "edit", action: act.navigate(`/api/ui/foods/edit?id=${enc(f.id)}&${whereQuery(w)}`, "sheet") });
  if (f.source === "recipe") toolbar.push({ id: "edit", label: t.t("nutrition.recipe.edit", "Edit recipe"), icon: "edit", action: act.navigate(`/api/ui/recipe?id=${enc(f.id)}`) });
  return screen({
    title: f.name,
    ...(f.brand ? { subtitle: f.brand } : {}),
    state: { amount: startAmount, unit: `u${unitIdx}`, meal: e?.meal ?? w.meal, day: e?.day ?? w.day, fav: opts.favorite },
    toolbar,
    body: {
      type: "scroll",
      children: [
        wideColumn([
          split(
            [
              card([
                hstack(
                  [
                    vstack(
                      [
                        hstack([text(`=${energyText(u, of("kcal"))}`, { style: "largeTitle", weight: "bold", monospacedDigits: true }), text(u.eu, { style: "title3", color: "ink2" })], { spacing: "xs", align: "baseline" }),
                        text(`=formatNumber(round(${grams}), {maxDecimals: 0}) + ' g'`, { style: "subheadline", color: "ink2" }),
                      ],
                      { spacing: "xxs", align: "start", grow: 1 },
                    ),
                    chart({
                      kind: "donut",
                      compact: true,
                      data: `=[${(["protein", "carbs", "fat"] as const).map((id) => `{k: ${lit(nutrientName(t, id))}, v: ${Math.round(kcal3[id] * 10) / 10}}`).join(", ")}]`,
                      x: "=item.k",
                      y: "=item.v",
                      colors: [MACRO_COLOR.protein, MACRO_COLOR.carbs, MACRO_COLOR.fat],
                      innerRadius: 0.62,
                      height: 88,
                      width: 88,
                      if: kcal3Sum > 0 ? "=true" : "=false",
                      a11y: { label: t.t("nutrition.food.split", "Where the calories come from") },
                    }),
                  ],
                  { spacing: "lg", align: "center" },
                ),
                vstack([macroLine("protein", MACRO_COLOR.protein), macroLine("carbs", MACRO_COLOR.carbs), macroLine("fat", MACRO_COLOR.fat)], { spacing: "sm", align: "stretch" }),
              ]),
              list(
                [
                  section(
                    [
                      numberField({ bind: "amount", label: t.t("nutrition.amount", "Amount"), min: 0, max: 100000, step: 0.25, required: true, autofocus: !editing }),
                      field({ kind: "picker", bind: "unit", label: t.t("nutrition.serving", "Serving"), options: units.map((x, i) => ({ value: `u${i}`, label: x.label === "g" || x.label === "oz" ? x.label : `${x.label} (${Math.round(x.grams * 10) / 10} g)` })), pickerStyle: "menu" }),
                      ...(inRecipe ? [] : [field({ kind: "picker", bind: "meal", label: t.t("nutrition.meal", "Meal"), options: mealOptions(t, s), pickerStyle: "menu" }), field({ kind: "date", bind: "day", label: t.t("nutrition.day.label", "Day") })]),
                    ],
                    {},
                  ),
                  section([button(label, submit, { style: "primary", size: "large", disabled: "=not (state.amount > 0)", shortcut: "mod+enter" })]),
                  section(
                    [
                      row({ title: t.t("nutrition.food.source", "Source"), value: sourceName(t, f) }),
                      ...(f.barcode ? [row({ title: t.t("nutrition.food.barcode", "Barcode"), value: f.barcode })] : []),
                      ...(editing ? [button(t.t("nutrition.entry.delete", "Delete from the diary"), act.http({ method: "DELETE", path: `/api/entries/${enc(e!.id)}`, then: [act.haptic("light"), act.back()], catch: failed(t) }), { style: "destructive", icon: "trash" })] : []),
                    ],
                    {},
                  ),
                ],
                { style: "insetGrouped" },
              ),
            ],
            [
              list(
                [
                  section(main.map(factRow), { header: t.t("nutrition.facts", "Nutrition facts"), footer: t.t("nutrition.facts.footer", "% of the Daily Value, for the amount above.") }),
                  ...(rest.length ? [section(rest.map(factRow), { header: t.t("nutrition.facts.more", "Vitamins, minerals and more") })] : []),
                  ...(f.source === "recipe" && (f as MyFood).ingredients?.length
                    ? [section((f as MyFood).ingredients!.map((i) => row({ title: i.name, value: amountPlain(i.amount, i.unit.label) })), { header: t.t("nutrition.recipe.ingredients", "Ingredients") })]
                    : []),
                ],
                { style: "insetGrouped" },
              ),
            ],
            [5, 7],
          ),
        ]),
      ],
    } as Block,
  });
}

function sourceName(t: Translator, f: Food): string {
  switch (f.source) {
    case "usda":
      return t.t("nutrition.source.usda", "USDA FoodData Central");
    case "off":
      return t.t("nutrition.source.off", "Open Food Facts");
    case "recipe":
      return t.t("nutrition.source.recipe", "Your recipe");
    default:
      return t.t("nutrition.source.mine", "Your food");
  }
}

// ───── Numbers typed or an estimate: quick add, and editing an entry that has no food behind it

const MAIN_QUICK: NutrientId[] = ["protein", "carbs", "fat", "fiber", "sugar", "satFat", "sodium"];

export function quickScreen(t: Translator, s: Settings, u: U, w: Where, e?: Entry): ScreenDocument {
  const editing = !!e;
  const factor = u.ef;
  const n = (id: NutrientId) => (e?.nutrients[id] !== undefined ? Math.round((e.nutrients[id]! * (id === "kcal" ? factor : 1)) * 10) / 10 : undefined);
  const nutrientsBody = `={${["kcal", ...MAIN_QUICK].map((id) => `${id}: ${id === "kcal" ? `if(form.kcal == null, null, form.kcal / ${factor})` : `form.${id}`}`).join(", ")}}`;
  const submit: Action = editing
    ? act.http({ method: "PATCH", path: `/api/entries/${enc(e!.id)}`, body: { name: "=trim(form.name)", meal: "=form.meal", day: "=form.day", amount: "=form.amount", nutrients: nutrientsBody } as never, then: [act.haptic("success"), act.back()], catch: failed(t) })
    : act.http({ method: "POST", path: "/api/log", body: { day: "=form.day", meal: "=form.meal", source: "quick", items: [{ name: `=if(trim(coalesce(form.name, '')) == '', ${lit(t.t("nutrition.quick_add", "Quick add"))}, trim(form.name))`, nutrients: nutrientsBody }] } as never, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success"), act.back()], catch: failed(t) });
  return screen({
    title: editing ? e!.name : t.t("nutrition.quick_add", "Quick add"),
    body: form(
      "quick",
      [
        section([
          field({ kind: "text", name: "name", label: t.t("nutrition.quick.name", "Name"), placeholder: t.t("nutrition.quick.name.placeholder", "e.g. Lunch out"), value: e?.name, maxLength: 160 }),
          numberField({ name: "kcal", label: fill(t.t("nutrition.quick.energy", "Calories ({unit})", { unit: "{unit}" }), { unit: lit(u.eu) }), value: n("kcal"), min: 0, max: 50000, required: true, autofocus: true }),
        ]),
        section(
          MAIN_QUICK.map((id) => numberField({ name: id, label: `${nutrientName(t, id)} (${unitLabel(t, id, u)})`, value: n(id), min: 0, max: 100000 })),
          { header: t.t("nutrition.quick.macros", "Macros and more (optional)") },
        ),
        section([
          ...(editing ? [numberField({ name: "amount", label: fill(t.t("nutrition.quick.amount", "Amount ({unit})", { unit: "{unit}" }), { unit: lit(e!.unit.label) }), value: e!.amount, min: 0.001, max: 100000, help: t.t("nutrition.quick.amount.help", "The numbers above are for the whole amount.") })] : []),
          field({ kind: "picker", name: "meal", label: t.t("nutrition.meal", "Meal"), options: mealOptions(t, s), value: e?.meal ?? w.meal, pickerStyle: "menu" }),
          field({ kind: "date", name: "day", label: t.t("nutrition.day.label", "Day"), value: e?.day ?? w.day }),
        ]),
        ...(editing
          ? [
              section([
                ...(e!.photo ? [{ type: "image", src: e!.photo, alt: t.t("nutrition.entry.photo", "The meal's photo"), fit: "fit", height: 220, cornerRadius: "card" } as Block] : []),
                ...(e!.note ? [text(e!.note, { style: "footnote", color: "ink2" })] : []),
                ...(e!.createdVia === "agent" ? [text(t.t("nutrition.entry.by_agent", "Logged by an AI app: its estimate. Correct the numbers if you know better."), { style: "footnote", color: "ink2" })] : []),
                button(t.t("nutrition.entry.delete", "Delete from the diary"), act.http({ method: "DELETE", path: `/api/entries/${enc(e!.id)}`, then: [act.haptic("light"), act.back()], catch: failed(t) }), { style: "destructive", icon: "trash" }),
              ]),
            ]
          : []),
      ],
      { submit: { label: editing ? t.t("nutrition.save", "Save") : t.t("nutrition.add", "Add"), action: submit } },
    ),
  });
}

// ───── The barcode: the camera reads it live, or its number typed

export function barcodeScreen(t: Translator, w: Where): ScreenDocument {
  const lookup = (code: string): Action => act.http({ method: "POST", path: `/api/ui/barcode/lookup?${whereQuery(w)}`, body: { code }, replace: true, busy: "looking", catch: failed(t) });
  return screen({
    title: t.t("nutrition.scan", "Scan a barcode"),
    state: { code: "", looking: false },
    body: {
      type: "scroll",
      children: [
        column([
          {
            type: "scanner",
            formats: ["ean13", "ean8", "upca", "upce"],
            bind: "code",
            onScan: [act.haptic("success"), lookup("=event.code")],
            paused: "=state.looking",
            hint: t.t("nutrition.scan.hint", "Point the camera at the barcode"),
            height: 300,
            cornerRadius: "card",
            a11y: { label: t.t("nutrition.scan", "Scan a barcode") },
            fallback: text(t.t("nutrition.scan.no_camera", "The camera isn't available here: type the number below."), { style: "subheadline", color: "ink2" }),
          } as Block,
          when("=state.looking", hstack([{ type: "progress", style: "spinner", label: t.t("nutrition.scan.looking", "Looking it up") } as Block, text(t.t("nutrition.scan.looking", "Looking it up"), { style: "subheadline", color: "ink2" })], { spacing: "sm" })),
          list(
            [
              section(
                [
                  field({ kind: "text", bind: "code", label: t.t("nutrition.scan.number", "Or type its number"), placeholder: "0123456789012", maxLength: 14 }),
                  button(t.t("nutrition.scan.lookup", "Look it up"), lookup("=trim(state.code)"), { style: "primary", icon: "search", disabled: "=len(trim(state.code)) < 8 or state.looking" }),
                ],
                { footer: t.t("nutrition.scan.footer", "Your own foods first, then Open Food Facts, asked only for this barcode.") },
              ),
            ],
            { style: "insetGrouped" },
          ),
        ]),
      ],
    } as Block,
  });
}

/** No one knows this barcode: make it from its label. */
export function barcodeUnknown(t: Translator, w: Where, code: string): ScreenDocument {
  return screen({
    title: t.t("nutrition.scan", "Scan a barcode"),
    body: {
      type: "scroll",
      children: [
        column([
          empty({
            icon: "search",
            title: t.t("nutrition.scan.unknown", "This product isn't known yet"),
            message: t.t("nutrition.scan.unknown.text", "Neither your foods nor Open Food Facts have {code}. Make it from its nutrition label: it's yours from then on.", { code }),
            button: { label: t.t("nutrition.food.new_from_label", "Create from the label"), action: act.navigate(`/api/ui/foods/new?barcode=${enc(code)}&${whereQuery(w)}`, "replace") },
          }),
          button(t.t("nutrition.scan.again", "Scan another"), act.navigate(`/api/ui/barcode?${whereQuery(w)}`, "replace"), { style: "plain", icon: "barcode", alignSelf: "center" } as never),
        ]),
      ],
    } as Block,
  });
}

// ───── A food of their own (from a label)

const LABEL: NutrientId[] = ["kcal", "fat", "satFat", "transFat", "cholesterol", "sodium", "carbs", "fiber", "sugar", "addedSugar", "protein"];

export function foodFormScreen(t: Translator, u: U, w: Where, f?: MyFood, barcode?: string): ScreenDocument {
  const serving = f?.servings[0];
  const per = (id: NutrientId) => (f && serving && typeof f.per100[id] === "number" ? Math.round(((f.per100[id]! * serving.grams) / 100) * (id === "kcal" ? u.ef : 1) * 100) / 100 : undefined);
  const others = MICROS.filter((id) => !LABEL.includes(id));
  const nutrients = `={${[...LABEL, ...others].map((id) => `${id}: ${id === "kcal" ? `if(form.kcal == null, null, form.kcal / ${u.ef})` : `form.${id}`}`).join(", ")}}`;
  const body = { name: "=trim(form.name)", brand: "=if(trim(coalesce(form.brand, '')) == '', null, trim(form.brand))", barcode: "=if(trim(coalesce(form.barcode, '')) == '', null, trim(form.barcode))", servingLabel: "=trim(coalesce(form.servingLabel, ''))", servingGrams: "=form.servingGrams", nutrients };
  const submit = f
    ? act.http({ method: "PUT", path: `/api/foods/${enc(f.id)}`, body: body as never, then: [act.haptic("success"), act.back()], catch: failed(t) })
    : act.http({ method: "POST", path: "/api/foods", body: body as never, then: [act.haptic("success"), act.toast(t.t("nutrition.food.saved", "Saved to My foods"), "success"), act.navigate(`='/api/ui/food?id=' + urlEncode(result.body.id) + ${lit(`&${whereQuery(w)}`)}`, "replace")], catch: failed(t) });
  return screen({
    title: f ? f.name : t.t("nutrition.food.new", "Create a food"),
    toolbar: f ? [{ id: "delete", label: t.t("nutrition.delete", "Delete"), icon: "trash", action: act.confirm({ title: t.t("nutrition.food.delete.confirm", "Delete this food?"), message: t.t("nutrition.food.delete.text", "What you logged with it stays in the diary."), confirm: t.t("nutrition.delete", "Delete"), role: "destructive", then: act.http({ method: "DELETE", path: `/api/foods/${enc(f.id)}`, then: [act.back(), act.back()], catch: failed(t) }) }) }] : undefined,
    body: form(
      "food",
      [
        section([
          field({ kind: "text", name: "name", label: t.t("nutrition.food.name", "Name"), value: f?.name, required: true, maxLength: 160, autofocus: !f }),
          field({ kind: "text", name: "brand", label: t.t("nutrition.food.brand", "Brand"), value: f?.brand ?? undefined, maxLength: 80 }),
          field({ kind: "text", name: "barcode", label: t.t("nutrition.food.barcode", "Barcode"), value: f?.barcode ?? barcode, maxLength: 20 }),
        ]),
        section(
          [
            field({ kind: "text", name: "servingLabel", label: t.t("nutrition.food.serving_label", "Serving"), placeholder: t.t("nutrition.food.serving_label.placeholder", "e.g. 1 bar, 2 cookies, 1 cup"), value: serving?.label ?? "1 serving", maxLength: 80 }),
            numberField({ name: "servingGrams", label: t.t("nutrition.food.serving_grams", "Serving size (g or ml)"), value: serving?.grams, min: 0.1, max: 10000, required: true }),
          ],
          { header: t.t("nutrition.food.serving_header", "Serving"), footer: t.t("nutrition.food.serving_footer", "As printed on the label: the values below are for this serving.") },
        ),
        section(
          LABEL.map((id) => numberField({ name: id, label: `${nutrientName(t, id)} (${unitLabel(t, id, u)})`, value: per(id), min: 0, max: 100000, required: id === "kcal" })),
          { header: t.t("nutrition.food.label", "Nutrition facts, per serving") },
        ),
        section(
          others.map((id) => numberField({ name: id, label: `${nutrientName(t, id)} (${unitLabel(t, id, u)})`, value: per(id), min: 0, max: 1000000 })),
          { header: t.t("nutrition.food.more", "Vitamins and minerals (optional)") },
        ),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: submit } },
    ),
  });
}

// ───── A recipe: its ingredients, servings and what one serving gives

export function recipeScreen(t: Translator, u: U, r: MyFood, servings: number): ScreenDocument {
  const perServing = r.servings[0]?.grams ?? 100;
  const one = (id: NutrientId) => ((r.per100[id] ?? 0) * perServing) / 100;
  const save = (body: Record<string, unknown>): Action => act.http({ method: "PATCH", path: `/api/recipes/${enc(r.id)}`, body: body as never, catch: failed(t) });
  return screen({
    title: r.name,
    state: { name: r.name, servings, yieldGrams: r.yieldGrams },
    data: { r: { url: `/api/foods/${enc(r.id)}`, on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [
      { id: "delete", label: t.t("nutrition.delete", "Delete"), icon: "trash", action: act.confirm({ title: t.t("nutrition.recipe.delete.confirm", "Delete this recipe?"), message: t.t("nutrition.food.delete.text", "What you logged with it stays in the diary."), confirm: t.t("nutrition.delete", "Delete"), role: "destructive", then: act.http({ method: "DELETE", path: `/api/foods/${enc(r.id)}`, then: act.back(), catch: failed(t) }) }) },
    ],
    body: {
      type: "scroll",
      children: [
        column([
          card([
            text(t.t("nutrition.recipe.per_serving", "One serving"), { style: "footnote", color: "ink2" }),
            hstack(
              [
                vstack([text(`=${energyText(u, "coalesce(data.r.perServing.kcal, " + one("kcal") + ")")}`, { style: "title2", weight: "bold", monospacedDigits: true }), text(u.eu, { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
                ...(["protein", "carbs", "fat"] as const).map((id) =>
                  vstack([text(`=formatNumber(round(coalesce(data.r.perServing.${id}, ${one(id)}), 1), {maxDecimals: 1}) + ' g'`, { style: "headline", color: MACRO_COLOR[id], monospacedDigits: true }), text(nutrientName(t, id), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
                ),
              ],
              { spacing: "md", align: "center" },
            ),
          ]),
          list(
            [
              section([
                field({ kind: "text", bind: "name", label: t.t("nutrition.recipe.name", "Name"), maxLength: 160, onChange: save({ name: "=trim(state.name)" }) }),
                field({ kind: "stepper", bind: "servings", label: t.t("nutrition.recipe.servings", "Servings it makes"), min: 1, max: 200, step: 1, onChange: save({ servings: "=state.servings" }) }),
                numberField({ bind: "yieldGrams", label: t.t("nutrition.recipe.yield", "Cooked weight (g, optional)"), min: 1, max: 100000, help: t.t("nutrition.recipe.yield.help", "Weigh the pot after cooking to log it by the gram: water lost or taken up changes what a gram holds."), onChange: save({ yieldGrams: "=state.yieldGrams" }) }),
              ]),
              section(
                [
                  repeat({
                    items: expr("coalesce(data.r.ingredients, [])"),
                    key: expr("index"),
                    as: "i",
                    template: row({
                      title: "=i.name",
                      subtitle: `=${amountText("i.amount", "i.unit.label")}`,
                      value: `=${energyText(u, "coalesce(i.nutrients.kcal, 0)")} + ' ' + ${lit(u.eu)}`,
                      swipe: [{ label: t.t("nutrition.remove", "Remove"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: `='/api/recipes/${enc(r.id)}/ingredients/' + index`, refresh: ["r"], catch: failed(t) }) }],
                      menu: [{ label: t.t("nutrition.remove", "Remove"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: `='/api/recipes/${enc(r.id)}/ingredients/' + index`, refresh: ["r"], catch: failed(t) }) }],
                    }),
                  }),
                  row({ title: t.t("nutrition.recipe.add_ingredient", "Add an ingredient"), icon: "addCircle", iconColor: "accent", onTap: act.navigate(`/api/ui/add?recipe=${enc(r.id)}&meal=snacks&day=2000-01-01`) }),
                ],
                { header: t.t("nutrition.recipe.ingredients", "Ingredients"), footer: t.t("nutrition.recipe.ingredients.footer", "Raw weights, as they go in the pot.") },
              ),
            ],
            { style: "insetGrouped" },
          ),
          card([
            cardHeader(t.t("nutrition.howto", "How to make it"), undefined, button(t.t("nutrition.edit", "Edit"), act.navigate(`/api/ui/recipe/steps?id=${enc(r.id)}`, "sheet"), { style: "plain", size: "small" })),
            stepLines("data.r.notes"),
            text(t.t("nutrition.howto.none", "No steps yet. Write them here, or ask your AI app to."), { style: "subheadline", color: "ink2", if: "=data.r != null and isEmpty(coalesce(data.r.notes, ''))" }),
          ]),
        ]),
      ],
    } as Block,
  });
}

// ───── Small sheets: save a meal, exercise, weight, fast, the day's note

export function saveMealScreen(t: Translator, s: Settings, w: Where): ScreenDocument {
  const meal = s.meals.find((m) => m.id === w.meal) ?? s.meals[0];
  return screen({
    title: t.t("nutrition.meal.save", "Save as a meal"),
    body: form(
      "save",
      [section([field({ kind: "text", name: "name", label: t.t("nutrition.meal.name", "Name"), value: mealLabel(t, meal), required: true, maxLength: 80, autofocus: true })], { footer: t.t("nutrition.meal.save.footer", "Log the same foods again in one tap, from Add food › Meals.") })],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "POST", path: "/api/meals", body: { name: "=trim(form.name)", day: w.day, meal: w.meal }, then: [act.haptic("success"), act.toast(t.t("nutrition.meal.saved", "Meal saved"), "success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

export function exerciseScreen(t: Translator, u: U, day: string): ScreenDocument {
  return screen({
    title: t.t("nutrition.exercise.add", "Add exercise"),
    body: form(
      "ex",
      [
        section([
          field({ kind: "text", name: "name", label: t.t("nutrition.exercise.name", "What"), placeholder: t.t("nutrition.exercise.name.placeholder", "e.g. Running, Cycling, Gym"), required: true, maxLength: 80, autofocus: true }),
          numberField({ name: "minutes", label: t.t("nutrition.exercise.minutes", "Minutes"), min: 0, max: 1440 }),
          numberField({ name: "kcal", label: fill(t.t("nutrition.exercise.energy", "Energy burned ({unit})", { unit: "{unit}" }), { unit: lit(u.eu) }), min: 0, max: 20000, required: true }),
          field({ kind: "date", name: "day", label: t.t("nutrition.day.label", "Day"), value: day }),
        ], { footer: t.t("nutrition.exercise.footer", "Your watch or the machine says what was burned. Whether it goes back on your target is in Settings.") }),
      ],
      { submit: { label: t.t("nutrition.add", "Add"), action: act.http({ method: "POST", path: "/api/exercise", body: { day: "=form.day", name: "=trim(form.name)", minutes: "=form.minutes", kcal: `=form.kcal / ${u.ef}` }, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

export function weightScreen(t: Translator, u: U, day: string, current: { kg: number; bodyFat: number | null } | null): ScreenDocument {
  return screen({
    title: t.t("nutrition.weigh_in", "Weigh in"),
    body: form(
      "w",
      [
        section([
          numberField({ name: "weight", label: fill(t.t("nutrition.weight.label", "Weight ({unit})", { unit: "{unit}" }), { unit: lit(u.wu) }), value: current ? Math.round(current.kg * u.wf * 10) / 10 : undefined, min: 20, max: 900, step: 0.1, required: true, autofocus: true }),
          numberField({ name: "bodyFat", label: t.t("nutrition.weight.body_fat", "Body fat (%, optional)"), value: current?.bodyFat ?? undefined, min: 2, max: 70, step: 0.1 }),
          field({ kind: "date", name: "day", label: t.t("nutrition.day.label", "Day"), value: day }),
        ], { footer: t.t("nutrition.weight.footer", "Weigh in the morning, after the bathroom, before eating: the trend smooths out the rest.") }),
        ...(current ? [section([button(t.t("nutrition.weight.delete", "Delete this weigh-in"), act.http({ method: "DELETE", path: `/api/weights/${day}`, then: act.back(), catch: failed(t) }), { style: "destructive", icon: "trash" })])] : []),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "POST", path: "/api/weights", body: { day: "=form.day", kg: `=form.weight / ${u.wf}`, bodyFat: "=form.bodyFat" }, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

export function fastScreen(t: Translator, s: Settings): ScreenDocument {
  const plans = [12, 13, 14, 16, 18, 20, 24, 36];
  return screen({
    title: t.t("nutrition.fast.start", "Start a fast"),
    body: form(
      "fast",
      [
        section(
          [
            field({ kind: "picker", name: "hours", label: t.t("nutrition.fast.hours", "Goal"), value: plans.includes(s.fastHours) ? s.fastHours : 16, options: plans.map((h) => ({ value: h, label: t.t("nutrition.fast.plan", "{fast}:{eat} ({fast} h)", { fast: h, eat: Math.max(0, 24 - h) }) })), pickerStyle: "menu" }),
            field({ kind: "datetime", name: "since", label: t.t("nutrition.fast.since", "Started"), value: "=now()" }),
          ],
          { footer: t.t("nutrition.fast.footer", "Started earlier, at your last meal? Set when. You get a notification when the goal is reached.") },
        ),
      ],
      { submit: { label: t.t("nutrition.fast.start_button", "Start"), action: act.http({ method: "POST", path: "/api/fast/start", body: { hours: "=form.hours", startedAt: "=form.since" }, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

export function noteScreen(t: Translator, day: string, note: string | null): ScreenDocument {
  return screen({
    title: t.t("nutrition.note", "Note"),
    subtitle: `=formatDate(${lit(day)}, 'dateLong')`,
    body: form("note", [section([field({ kind: "multiline", name: "note", label: t.t("nutrition.note", "Note"), value: note ?? "", maxLength: 2000, autofocus: true, placeholder: t.t("nutrition.note.placeholder", "How you felt, what was different today…") })])], {
      submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "PUT", path: `/api/days/${day}`, body: { note: "=form.note" }, then: act.back(), catch: failed(t) }) },
    }),
  });
}
