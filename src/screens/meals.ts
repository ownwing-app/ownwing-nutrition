import { act, button, empty, expr, field, form, hstack, list, repeat, row, screen, section, segmented, text, vstack, when, type Action, type Block, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import { AISLES, type Aisle, type SavedMeal, type SavedMealDetail, type Settings, type ShoppingFor } from "../service.js";
import { MACRO_COLOR, amountText, card, cardHeader, column, energyText, failed, fill, gramsText, holes, lit, mealLabel, mealOptions, nutrientName, split, wideColumn, type U } from "./kit.js";

/**
 * The meal plan: a week of saved meals (what to eat each day, what to prepare and when, advice), a meal opened
 * (what's in it, how it's made, log it), the shopping list the week adds up to. The diary shows the day's own above
 * its meals (`dayPlan`). The recipes are src/screens/recipes.ts, the meal prep src/screens/prep.ts.
 */

const enc = (s: string) => encodeURIComponent(s);
/** The date of a weekday (1 Monday … 7 Sunday) this week, to say its name in the person's language. */
const weekdayName = (weekday: string, style: "weekday" | "weekdayNarrow" | "weekdayShort" = "weekday") => `formatDate(addDays(startOfWeek(today(), 1), ${weekday} - 1), '${style}')`;

/** Steps as written, a line each: numbered lines stay lines. */
export const stepLines = (notes: string): Block =>
  vstack(
    [
      repeat({
        items: expr(`filter(split(coalesce(${notes}, ''), '\\n'), x => trim(x) != '')`),
        key: expr("index"),
        as: "line",
        template: text("=trim(line)", { style: "body", selectable: true } as never),
      }),
    ],
    { spacing: "sm", align: "stretch" },
  );

/** "535 kcal · 46 g protein" of a meal in the plan. */
const numbersOf = (t: Translator, u: U, m: string) => fill(t.t("nutrition.mealplan.numbers", "{kcal}\u00a0{unit} · {protein}\u00a0g protein", { ...holes("kcal", "protein"), unit: u.eu }), { kcal: energyText(u, `${m}.kcal`), protein: gramsText(`${m}.protein`) }).slice(1);

/** Meal ids to their names, as an expression map. */
const mealNames = (t: Translator, s: Settings) => `{${s.meals.map((m) => `${lit(m.id)}: ${lit(mealLabel(t, m))}`).join(", ")}}`;

/** What the plan still has for the diary's day: open a meal to see how it's made, + logs it. Gone once all are eaten. */
export function dayPlan(t: Translator, s: Settings, u: U, d: string, day: string): Block {
  return list(
    [
      section(
        [
          repeat({
            items: expr(`coalesce(${d}.planned, [])`),
            key: expr("p.id"),
            as: "p",
            template: row({
              title: "=p.name",
              subtitle: `=get(${mealNames(t, s)}, p.meal) + ' · ' + ${numbersOf(t, u, "p")}`,
              icon: "fork",
              iconColor: "indigo",
              onTap: act.navigate(`='/api/ui/meal?id=' + urlEncode(p.savedMealId) + '&meal=' + p.meal + '&day=' + ${day}`),
              trailing: button(
                t.t("nutrition.mealplan.log", "Log this meal"),
                act.http({ method: "POST", path: "='/api/meals/' + p.savedMealId + '/log'", body: { day: `=${day}`, meal: "=p.meal" } as never, refresh: ["d"], then: act.haptic("success"), catch: failed(t) }),
                { icon: "addCircle", iconOnly: true, style: "plain" },
              ),
            }),
          }),
          row({ title: t.t("nutrition.mealplan.week", "The whole week"), icon: "calendar", iconColor: "indigo", accessory: "chevron", onTap: act.navigate("/api/ui/meal-plan") }),
        ],
        { header: t.t("nutrition.mealplan.today", "Meal plan"), footer: t.t("nutrition.mealplan.today.footer", "Tap a meal to see how to make it; + logs it.") },
      ),
    ],
    { style: "insetGrouped", if: `=not isEmpty(coalesce(${d}.planned, []))` } as never,
  );
}

export function mealPlanScreen(t: Translator, s: Settings, u: U, today: number): ScreenDocument {
  const P = "data.m";
  const DAY = `get(${P}.days, state.wd - 1)`;
  const names = mealNames(t, s);
  const add = act.navigate("='/api/ui/meal-plan/add?weekday=' + state.wd", "sheet");
  const remove: Action = act.http({ method: "DELETE", path: "='/api/meal-plan/items/' + p.id", refresh: ["m"], catch: failed(t) });
  const removeItem = { label: t.t("nutrition.mealplan.remove", "Remove from this day"), icon: "trash" as const, role: "destructive" as const, action: remove };
  const days = hstack(
    [
      repeat({
        items: expr("range(1, 8)"),
        key: expr("i"),
        as: "i",
        template: vstack(
          [
            {
              type: "zstack",
              align: "center",
              width: 40,
              height: 40,
              background: "=if(i == state.wd, 'accent', 'clear')",
              cornerRadius: "pill",
              children: [text(`=${weekdayName("i", "weekdayNarrow")}`, { style: "subheadline", weight: `=if(i == state.wd or i == ${today}, 'semibold', 'regular')`, color: `=if(i == state.wd, '#FFFFFF', if(i == ${today}, 'accent', 'ink'))`, align: "center" })],
            } as Block,
          ],
          { align: "center", grow: 1, minHeight: 44, a11y: { label: `=${weekdayName("i")}`, role: "button" }, onTap: act.set("wd", "=i") } as never,
        ),
      }),
    ],
    { spacing: "xxs", width: "fill" },
  );
  const total = (id: "protein" | "carbs" | "fat") =>
    vstack([text(`=${gramsText(`${DAY}.${id}`)} + ' g'`, { style: "headline", color: MACRO_COLOR[id], monospacedDigits: true, lines: 1 }), text(nutrientName(t, id), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "center", grow: 1 });
  return screen({
    title: t.t("nutrition.mealplan.title", "Meal plan"),
    state: { wd: today },
    data: { m: { url: "/api/meal-plan", on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [{ id: "shopping", label: t.t("nutrition.shopping.title", "Shopping list"), icon: "cart", action: act.navigate("/api/ui/shopping") }],
    body: {
      type: "scroll",
      onRefresh: act.refresh(["m"]),
      children: [
        wideColumn([
          split(
            [
              days,
              card([
                text(`=${weekdayName("state.wd")}`, { style: "headline" }),
                hstack(
                  [
                    vstack([text(`=${energyText(u, `${DAY}.kcal`)}`, { style: "title2", weight: "bold", monospacedDigits: true, lines: 1 }), text(u.eu, { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start" }),
                    total("protein"),
                    total("carbs"),
                    total("fat"),
                  ],
                  { spacing: "md", align: "center" },
                ),
              ], { if: `=${P} != null and not ${P}.empty` }),
              when(
                `=${P} != null and ${P}.empty`,
                card([empty({ icon: "calendar", title: t.t("nutrition.mealplan.empty", "No plan yet"), message: t.t("nutrition.mealplan.empty.text", "Put your saved meals on the days you eat them, or ask your AI app to write a week for you. Each day's meals then show in the diary, ready to log.") })]),
              ),
            ],
            [
              list(
                [
                  section(
                    [
                      repeat({
                        items: expr(`coalesce(${DAY}.items, [])`),
                        key: expr("p.id"),
                        as: "p",
                        template: row({
                          title: "=p.name",
                          subtitle: `=get(${names}, p.meal) + ' · ' + ${numbersOf(t, u, "p")}`,
                          icon: "fork",
                          iconColor: "orange",
                          accessory: "chevron",
                          onTap: act.navigate("='/api/ui/meal?id=' + urlEncode(p.savedMealId) + '&meal=' + p.meal + '&day=' + today()"),
                          swipe: [removeItem],
                          menu: [removeItem],
                        }),
                      }),
                      row({ title: t.t("nutrition.mealplan.add", "Add a meal"), icon: "addCircle", iconColor: "accent", onTap: add }),
                    ],
                    { header: t.t("nutrition.mealplan.eat", "What to eat"), footer: t.t("nutrition.mealplan.eat.footer", "Open a meal to see how to make it. The same week repeats until you change it.") },
                  ),
                ],
                { style: "insetGrouped" },
              ),
              when(
                `=not isEmpty(coalesce(${P}.prep, []))`,
                card([
                  cardHeader(t.t("nutrition.mealplan.prep", "What to prepare")),
                  repeat({
                    items: expr(`coalesce(${P}.prep, [])`),
                    key: expr("index"),
                    as: "x",
                    template: vstack([text(`=${weekdayName("x.weekday")}`, { style: "subheadline", weight: "semibold" }), text("=x.text", { style: "subheadline", color: "ink2" })], { spacing: "xxs", align: "stretch" }),
                  }),
                ]),
              ),
              when(
                `=not isEmpty(coalesce(${P}.tips, []))`,
                card([
                  cardHeader(t.t("nutrition.mealplan.tips", "Suggestions")),
                  repeat({
                    items: expr(`coalesce(${P}.tips, [])`),
                    key: expr("index"),
                    as: "x",
                    template: vstack([text("=x.title", { style: "subheadline", weight: "semibold" }), text("=x.text", { style: "subheadline", color: "ink2" })], { spacing: "xxs", align: "stretch" }),
                  }),
                ]),
              ),
            ],
          ),
        ]),
      ],
    } as Block,
  });
}

/** A saved meal on a day of the week. */
export function planAddScreen(t: Translator, s: Settings, saved: SavedMeal[], weekday: number): ScreenDocument {
  const title = t.t("nutrition.mealplan.add", "Add a meal");
  if (!saved.length)
    return screen({
      title,
      body: { type: "scroll", children: [column([empty({ icon: "bookmark", title: t.t("nutrition.mealplan.no_meals", "No saved meals yet"), message: t.t("nutrition.lists.empty_meals", "Save a meal from the diary (its … menu) to log it again in one tap.") })])] } as Block,
    });
  return screen({
    title,
    body: form(
      "plan",
      [
        section(
          [
            field({ kind: "picker", name: "saved", label: t.t("nutrition.mealplan.which", "Meal"), value: saved[0].id, pickerStyle: "menu", options: saved.map((m) => ({ value: m.id, label: m.name })) }),
            field({ kind: "picker", name: "meal", label: t.t("nutrition.mealplan.when", "Eaten at"), value: s.meals[0].id, pickerStyle: "menu", options: mealOptions(t, s) }),
            field({ kind: "toggle", name: "every", label: t.t("nutrition.mealplan.every_day", "Every day"), value: false }),
          ],
          { footer: `=${fill(t.t("nutrition.mealplan.add.footer", "It goes on {day}, or on all seven days.", holes("day")), { day: weekdayName(String(weekday)) }).slice(1)}` },
        ),
      ],
      { submit: { label: t.t("nutrition.add", "Add"), action: act.http({ method: "POST", path: "/api/meal-plan/items", body: { savedMealId: "=form.saved", meal: "=form.meal", weekdays: `=if(form.every, [1, 2, 3, 4, 5, 6, 7], [${weekday}])` } as never, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

/** A meal opened: its numbers, log it, what's in it, how it's made (its own steps, then its recipes'). */
export function savedMealScreen(t: Translator, u: U, m: SavedMealDetail, w: { meal: string; day: string }): ScreenDocument {
  const M = "data.m";
  const own = `${M}.notes`;
  const number = (id: "protein" | "carbs" | "fat") => vstack([text(`=${gramsText(`coalesce(${M}.${id}, ${m[id]})`)} + ' g'`, { style: "headline", color: MACRO_COLOR[id], monospacedDigits: true, lines: 1 }), text(nutrientName(t, id), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "center", grow: 1 });
  const edit = act.navigate(`/api/ui/meal/steps?id=${enc(m.id)}`, "sheet");
  const del = act.confirm({ title: t.t("nutrition.meal.delete.confirm", "Delete this meal?"), message: t.t("nutrition.meal.delete.text", "It leaves your saved meals and your meal plan. What you logged with it stays in the diary."), confirm: t.t("nutrition.delete", "Delete"), role: "destructive", then: act.http({ method: "DELETE", path: `/api/meals/${enc(m.id)}`, then: act.back(), catch: failed(t) }) });
  return screen({
    title: m.name,
    data: { m: { url: `/api/meals/${enc(m.id)}`, on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [{ id: "delete", label: t.t("nutrition.delete", "Delete"), icon: "trash", action: del }],
    body: {
      type: "scroll",
      children: [
        wideColumn([
          split(
            [
              card([
                hstack(
                  [
                    vstack([text(`=${energyText(u, `coalesce(${M}.kcal, ${m.kcal})`)}`, { style: "title2", weight: "bold", monospacedDigits: true, lines: 1 }), text(u.eu, { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start" }),
                    number("protein"),
                    number("carbs"),
                    number("fat"),
                  ],
                  { spacing: "md", align: "center" },
                ),
                button(
                  t.t("nutrition.mealplan.log", "Log this meal"),
                  act.http({ method: "POST", path: `/api/meals/${enc(m.id)}/log`, body: { day: w.day, meal: w.meal }, then: [act.haptic("success"), act.toast(t.t("nutrition.added", "Added"), "success"), act.back()], catch: failed(t) }),
                  { style: "primary", width: "fill" },
                ),
              ]),
              list(
                [
                  section(
                    [
                      repeat({
                        items: expr(`coalesce(${M}.parts, [])`),
                        key: expr("index"),
                        as: "x",
                        template: row({
                          title: "=x.name",
                          subtitle: `=${amountText("x.amount", "x.unit.label")}`,
                          value: `=${energyText(u, "x.kcal")} + ' ' + ${lit(u.eu)}`,
                          onTap: { ...act.navigate("='/api/ui/recipe?id=' + urlEncode(x.foodId)"), if: "=x.recipe" } as Action,
                        }),
                      }),
                    ],
                    { header: t.t("nutrition.meal.parts", "What's in it") },
                  ),
                ],
                { style: "insetGrouped" },
              ),
            ],
            [
              card([
                cardHeader(t.t("nutrition.howto", "How to make it"), undefined, button(t.t("nutrition.edit", "Edit"), edit, { style: "plain", size: "small" })),
                stepLines(own),
                text(t.t("nutrition.howto.none", "No steps yet. Write them here, or ask your AI app to."), { style: "subheadline", color: "ink2", if: `=isEmpty(coalesce(${own}, '')) and isEmpty(filter(coalesce(${M}.recipes, []), r => not isEmpty(coalesce(r.notes, ''))))` }),
                repeat({
                  items: expr(`filter(coalesce(${M}.recipes, []), r => not isEmpty(coalesce(r.notes, '')))`),
                  key: expr("r.id"),
                  as: "r",
                  template: vstack([text("=r.name", { style: "subheadline", weight: "semibold" }), stepLines("r.notes")], { spacing: "sm", align: "stretch" }),
                }),
              ]),
            ],
          ),
        ]),
      ],
    } as Block,
  });
}

/** The steps, typed: a recipe's or a saved meal's (`path` takes `{notes}`). */
export function stepsScreen(t: Translator, path: string, notes: string | null): ScreenDocument {
  return screen({
    title: t.t("nutrition.howto", "How to make it"),
    body: form("steps", [section([field({ kind: "multiline", name: "notes", label: t.t("nutrition.howto.steps", "Steps"), value: notes ?? "", maxLength: 4000, autofocus: true })], { footer: t.t("nutrition.howto.footer", "One step a line.") })], {
      submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "PATCH", path, body: { notes: "=form.notes" }, then: [act.haptic("success"), act.back()], catch: failed(t) }) },
    }),
  });
}

const aisleName = (t: Translator, a: Aisle) =>
  ({
    produce: () => t.t("nutrition.aisle.produce", "Fruit and vegetables"),
    meat: () => t.t("nutrition.aisle.meat", "Meat and fish"),
    dairy: () => t.t("nutrition.aisle.dairy", "Dairy and eggs"),
    grains: () => t.t("nutrition.aisle.grains", "Bread and grains"),
    pantry: () => t.t("nutrition.aisle.pantry", "Pantry"),
  })[a]();

/** What to buy, for the week or for the meal prep. */
export function shoppingScreen(t: Translator, which: ShoppingFor): ScreenDocument {
  const S = "coalesce(data.s.items, [])";
  return screen({
    title: t.t("nutrition.shopping.title", "Shopping list"),
    state: { list: which },
    data: { s: { url: "='/api/shopping?list=' + state.list", on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [{ id: "clear", label: t.t("nutrition.shopping.clear", "Untick everything"), icon: "refresh", if: `=not isEmpty(filter(${S}, x => x.done))`, action: act.http({ method: "POST", path: "/api/shopping/clear", body: { list: "=state.list" } as never, refresh: ["s"], catch: failed(t) }) }],
    body: {
      type: "scroll",
      onRefresh: act.refresh(["s"]),
      children: [
        column([
          { ...segmented({ bind: "list", options: [{ value: "week", label: t.t("nutrition.shopping.week", "My week") }, { value: "prep", label: t.t("nutrition.prep.title", "Meal prep") }] }), width: "fill" } as Block,
          when(
            `=data.s != null and isEmpty(${S}) and state.list == 'week'`,
            empty({ icon: "cart", title: t.t("nutrition.shopping.empty", "Nothing to buy yet"), message: t.t("nutrition.shopping.empty.text", "The list comes from your meal plan: what its meals and recipes need for a week."), button: { label: t.t("nutrition.mealplan.open", "Open the meal plan"), action: act.navigate("/api/ui/meal-plan", "replace") } }),
          ),
          when(
            `=data.s != null and isEmpty(${S}) and state.list == 'prep'`,
            empty({ icon: "cart", title: t.t("nutrition.shopping.empty", "Nothing to buy yet"), message: t.t("nutrition.shopping.empty.prep", "The list comes from your meal prep: what its dishes need for all their portions."), button: { label: t.t("nutrition.prep.open_prep", "Open the meal prep"), action: act.navigate("/api/ui/prep", "replace") } }),
          ),
          list(
            AISLES.map((a, i) =>
              section(
                [
                  repeat({
                    items: expr(`filter(${S}, x => x.aisle == '${a}')`),
                    key: expr("x.key"),
                    as: "x",
                    template: row({
                      title: "=x.name",
                      value: `=${amountText("x.amount", "x.unit")}`,
                      icon: "=if(x.done, 'checkCircle', 'circle')" as never,
                      iconColor: "=if(x.done, 'green', 'ink3')" as never,
                      onTap: [act.haptic("selection"), act.http({ method: "POST", path: "/api/shopping", body: { key: "=x.key", on: "=not x.done", list: "=state.list" } as never, refresh: ["s"], catch: failed(t) })],
                    }),
                  }),
                ],
                { header: aisleName(t, a), if: `=not isEmpty(filter(${S}, x => x.aisle == '${a}'))`, ...(i === AISLES.length - 1 ? { footer: t.t("nutrition.shopping.footer", "Weighed the way your meals and recipes say. You may have some of it already.") } : {}) },
              ),
            ),
            { style: "insetGrouped", if: `=not isEmpty(${S})` } as never,
          ),
        ]),
      ],
    } as Block,
  });
}
