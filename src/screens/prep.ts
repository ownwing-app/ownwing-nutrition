import { act, button, empty, expr, field, form, hstack, list, repeat, row, screen, section, text, vstack, when, type Action, type Block, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import type { GalleryItem, MealPrep, Settings } from "../service.js";
import { card, cardHeader, energyText, failed, fill, gramsText, holes, lit, mealLabel, mealOptions, split, wideColumn, type U } from "./kit.js";
import { minutesText, picture, stepMeta } from "./recipes.js";

/**
 * Meal prep: the days it feeds, the dishes and how many portions of each; from those the server works out when to
 * cook, what keeps in the fridge or the freezer, and one timeline for each session (src/prep.ts).
 */

const enc = (s: string) => encodeURIComponent(s);

export function prepScreen(t: Translator, s: Settings, u: U, p: MealPrep): ScreenDocument {
  const X = "data.x";
  const save = (body: Record<string, unknown>): Action => act.http({ method: "PATCH", path: "/api/prep", body: body as never, refresh: ["x"], catch: failed(t) });
  const names = `{${s.meals.map((m) => `${lit(m.id)}: ${lit(mealLabel(t, m))}`).join(", ")}}`;
  const portions = (n: string) => `if(${n} == 1, ${lit(t.t("nutrition.portions.one", "1 portion"))}, ${fill(t.t("nutrition.portions.many", "{n} portions", holes("n")), { n: `formatNumber(${n})` }).slice(1)})`;
  const step = (by: 1 | -1) =>
    button(by > 0 ? t.t("nutrition.prep.more", "One portion more") : t.t("nutrition.prep.less", "One portion less"), act.http({ method: "PATCH", path: "='/api/prep/items/' + i.id", body: { portions: `=i.portions + ${by}` } as never, refresh: ["x"], catch: failed(t) }), {
      icon: by > 0 ? "add" : "remove",
      iconOnly: true,
      style: "plain",
      disabled: by > 0 ? "=i.portions >= 60" : "=i.portions <= 1",
    } as never);
  const dayList = (days: string) => `join(map(${days}, d => formatDate(d, 'weekdayShort')), ', ')`;
  const fromPlan = act.http({ method: "POST", path: "/api/prep/from-plan", refresh: ["x"], then: act.haptic("success"), catch: failed(t) });
  const addDish = act.navigate("/api/ui/prep/add", "sheet");

  const session = vstack(
    [
      card([
        cardHeader("=formatDate(z.day, 'weekday') + ', ' + formatDate(z.day, 'dayMonth')" as never),
        hstack(
          [
            vstack([text(`=${minutesText("z.minutes")}`, { style: "title2", weight: "bold", monospacedDigits: true, lines: 1 }), text(t.t("nutrition.recipe.time", "Start to finish"), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "start", grow: 1 }),
            vstack([text(`=${minutesText("z.hands")}`, { style: "title2", weight: "bold", monospacedDigits: true, lines: 1 }), text(t.t("nutrition.recipe.hands", "Hands-on"), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "start", grow: 1 }),
            vstack([text(`=${minutesText("z.saves")}`, { style: "title2", weight: "bold", color: "green", monospacedDigits: true, lines: 1 }), text(t.t("nutrition.prep.saved", "Saved"), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "start", grow: 1, if: "=z.saves > 0" }),
          ],
          { spacing: "md", align: "top" },
        ),
        text(t.t("nutrition.prep.saved.text", "Saved against cooking the dishes one after the other: the oven and the pots work while you do the next thing."), { style: "footnote", color: "ink2", if: "=z.saves > 0" }),
        vstack(
          [text(t.t("nutrition.prep.together", "Cut once for every dish"), { style: "subheadline", weight: "semibold" }), text("=join(map(z.together, c => c.name + ' ' + formatNumber(c.grams) + ' g'), ' · ')", { style: "subheadline", color: "ink2" })],
          { spacing: "xxs", align: "start", if: "=not isEmpty(z.together)" },
        ),
      ]),
      list(
        [
          section(
            [
              repeat({
                items: expr("z.steps"),
                key: expr("k.id"),
                as: "k",
                template: row({
                  title: `=if(k.recipe == null, if(k.temp == null, ${lit(t.t("nutrition.prep.heat", "Heat the oven"))}, ${fill(t.t("nutrition.prep.heat_to", "Heat the oven to {temp} °C", holes("temp")), { temp: "formatNumber(k.temp)" }).slice(1)}), k.text)`,
                  subtitle: `=join(filter([${fill(t.t("nutrition.prep.at", "At {time}", holes("time")), { time: "formatDuration(k.at * 60000, 'hm')" }).slice(1)}, k.recipe, ${stepMeta(t, "k")}], y => y != null), '\u00a0· ')`,
                  icon: "=if(k.done, 'checkCircle', 'circle')" as never,
                  iconColor: "=if(k.done, 'green', 'ink3')" as never,
                  onTap: [act.haptic("selection"), act.http({ method: "POST", path: "/api/prep/tick", body: { step: "=k.id", on: "=not k.done" } as never, refresh: ["x"], catch: failed(t) })],
                }),
              }),
            ],
            { header: t.t("nutrition.prep.steps", "In this order"), footer: t.t("nutrition.prep.steps.footer", "Times count from when you start. Check meat with a thermometer: bigger batches can take a little longer.") },
          ),
          section(
            [
              repeat({
                items: expr("z.dishes"),
                key: expr("q.id"),
                as: "q",
                template: row({
                  title: "=q.name",
                  subtitle: `=join(filter([if(q.fridge > 0, ${fill(t.t("nutrition.prep.fridge", "{n} in the fridge, eat by {day}", holes("n", "day")), { n: "formatNumber(q.fridge)", day: "formatDate(q.eatBy, 'weekday')" }).slice(1)}, null), if(q.freezer > 0, ${fill(t.t("nutrition.prep.freezer", "{n} in the freezer for {days}: move each to the fridge the evening before", holes("n", "days")), { n: "formatNumber(q.freezer)", days: dayList("q.frozen") }).slice(1)}, null)], y => y != null), '. ')`,
                  icon: "=if(q.freezer > 0, 'archive', 'inbox')" as never,
                  iconColor: "blue",
                }),
              }),
            ],
            { header: t.t("nutrition.prep.keep", "Box it"), footer: t.t("nutrition.prep.keep.footer", "Cool the food within two hours, then close the boxes. Reheat until steaming hot.") },
          ),
        ],
        { style: "insetGrouped" },
      ),
    ],
    { spacing: "lg", align: "stretch" },
  );

  return screen({
    title: t.t("nutrition.prep.title", "Meal prep"),
    state: { start: p.start, days: p.days, before: p.before, freeze: p.freeze },
    data: { x: { url: "/api/prep", on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [{ id: "shopping", label: t.t("nutrition.shopping.title", "Shopping list"), icon: "cart", action: act.navigate("/api/ui/shopping?list=prep") }],
    body: {
      type: "scroll",
      onRefresh: act.refresh(["x"]),
      children: [
        wideColumn([
          split(
            [
              list(
                [
                  section(
                    [
                      field({ kind: "date", bind: "start", label: t.t("nutrition.prep.start", "First day"), onChange: save({ start: "=state.start" }) }),
                      field({ kind: "stepper", bind: "days", label: t.t("nutrition.prep.days", "Days"), min: 1, max: 14, step: 1, onChange: save({ days: "=state.days" }) }),
                      field({ kind: "toggle", bind: "before", label: t.t("nutrition.prep.before", "Cook the day before"), onChange: save({ before: "=state.before" }) }),
                      field({ kind: "toggle", bind: "freeze", label: t.t("nutrition.prep.freeze", "Freeze the later days"), onChange: save({ freeze: "=state.freeze" }) }),
                    ],
                    { header: t.t("nutrition.prep.for", "For which days"), footer: t.t("nutrition.prep.for.footer", "Change the days and every amount follows. Without the freezer, a second cooking day is planned when the fridge can't keep it.") },
                  ),
                  section(
                    [
                      repeat({
                        items: expr(`coalesce(${X}.items, [])`),
                        key: expr("i.id"),
                        as: "i",
                        template: row({
                          title: "=i.name",
                          subtitle: `=get(${names}, i.meal) + ' · ' + ${energyText(u, "i.kcal")} + ' ' + ${lit(u.eu)}`,
                          leading: picture("i.image", { width: 40, height: 40, cornerRadius: "small" }),
                          onTap: act.navigate("='/api/ui/prep/item?id=' + i.id", "sheet"),
                          trailing: hstack([step(-1), text("=formatNumber(i.portions)", { style: "headline", monospacedDigits: true, align: "center", minWidth: 22, a11y: { label: `=${portions("i.portions")}` } } as never), step(1)], { spacing: "none", align: "center" }),
                        }),
                      }),
                      row({ title: t.t("nutrition.prep.add", "Add a dish"), icon: "addCircle", iconColor: "accent", onTap: addDish }),
                      row({ title: t.t("nutrition.prep.from_plan", "Take the dishes from my meal plan"), icon: "calendar", iconColor: "accent", onTap: fromPlan }),
                    ],
                    { header: t.t("nutrition.prep.dishes", "Dishes and portions"), footer: t.t("nutrition.prep.dishes.footer", "Tap a dish to swap it, move it to another meal or take it out.") },
                  ),
                ],
                { style: "insetGrouped" },
              ),
              when(
                `=${X} != null and not ${X}.empty`,
                card([
                  text(`=${portions(`${X}.portions`)} + ' · ' + ${energyText(u, `${X}.kcal / ${X}.portions`)} + ' ' + ${lit(u.eu)} + ' · ' + ${fill(t.t("nutrition.prep.protein", "{n}\u00a0g protein each", holes("n")), { n: gramsText(`${X}.protein / ${X}.portions`) }).slice(1)}`, { style: "subheadline", color: "ink2" }),
                  button(t.t("nutrition.prep.shop", "What to buy"), act.navigate("/api/ui/shopping?list=prep"), { style: "primary", width: "fill", icon: "cart" }),
                  button(
                    t.t("nutrition.prep.to_plan", "Put them on my meal plan"),
                    act.confirm({ title: t.t("nutrition.prep.to_plan.confirm", "Put these dishes on your meal plan?"), message: t.t("nutrition.prep.to_plan.text", "They take the place of what is planned at those meals on those days."), confirm: t.t("nutrition.prep.to_plan.do", "Put them"), then: act.http({ method: "POST", path: "/api/prep/to-plan", then: [act.haptic("success"), act.navigate("/api/ui/meal-plan")], catch: failed(t) }) }),
                    { style: "secondary", width: "fill", if: `=not isEmpty(filter(${X}.items, i => i.on == null))` } as never,
                  ),
                ]),
              ),
            ],
            [
              when(
                `=${X} != null and ${X}.empty`,
                card([empty({ icon: "timer", title: t.t("nutrition.prep.empty", "Pick what to cook"), message: t.t("nutrition.prep.empty.text", "Add dishes, or take them from your meal plan. The amounts, the shopping and one timeline that uses the waiting time are worked out for you.") })]),
              ),
              repeat({ items: expr(`coalesce(${X}.sessions, [])`), key: expr("z.key"), as: "z", template: session }),
            ],
          ),
        ]),
      ],
    } as Block,
  });
}

const recipeOptions = (gallery: GalleryItem[]) => gallery.map((g) => ({ value: g.key, label: g.name }));

export function prepAddScreen(t: Translator, u: U): ScreenDocument {
  return screen({
    title: t.t("nutrition.prep.add", "Add a dish"),
    data: { g: { url: "/api/gallery" } },
    body: list(
      [
        section([
          repeat({
            items: expr("coalesce(data.g.items, [])"),
            key: expr("x.key"),
            as: "x",
            template: row({
              title: "=x.name",
              subtitle: `=${energyText(u, "x.kcal")} + ' ' + ${lit(u.eu)} + if(x.minutes > 0, ' · ' + ${minutesText("x.minutes")}, '')`,
              leading: picture("x.image", { width: 40, height: 40, cornerRadius: "small" }),
              onTap: act.http({ method: "POST", path: "/api/prep/items", body: { recipe: "=x.key" } as never, then: [act.haptic("success"), act.back()], catch: failed(t) }),
            }),
          }),
        ]),
      ],
      { style: "insetGrouped" },
    ),
  });
}

export function prepItemScreen(t: Translator, s: Settings, item: MealPrep["items"][number], gallery: GalleryItem[]): ScreenDocument {
  const path = `/api/prep/items/${enc(item.id)}`;
  return screen({
    title: item.name,
    body: form(
      "item",
      [
        section([
          field({ kind: "stepper", name: "portions", label: t.t("nutrition.recipe.portions", "Portions"), value: item.portions, min: 1, max: 60, step: 1 }),
          field({ kind: "picker", name: "meal", label: t.t("nutrition.mealplan.when", "Eaten at"), value: item.meal, pickerStyle: "menu", options: mealOptions(t, s) }),
          field({ kind: "picker", name: "recipe", label: t.t("nutrition.prep.swap", "Dish"), value: item.recipeId, pickerStyle: "menu", options: recipeOptions(gallery) }),
        ]),
        section([
          row({ title: t.t("nutrition.prep.open", "Open the recipe"), icon: "book", accessory: "chevron", onTap: act.navigate(`/api/ui/recipe?id=${enc(item.recipeId)}`) }),
          row({ title: t.t("nutrition.prep.remove", "Take it out"), icon: "trash", role: "destructive", onTap: act.http({ method: "DELETE", path, then: act.back(), catch: failed(t) }) }),
        ]),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "PATCH", path, body: { portions: "=form.portions", meal: "=form.meal", recipe: "=form.recipe" } as never, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}
