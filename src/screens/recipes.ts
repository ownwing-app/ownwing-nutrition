import { act, button, empty, expr, field, form, grid, hstack, icon, image, list, repeat, row, screen, section, text, vstack, when, type Action, type Block, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import { RECIPE_KINDS, type RecipeKind, type RecipeView, type Settings } from "../service.js";
import { MACRO_COLOR, NARROW, WIDE, amountText, card, cardHeader, energyText, failed, fill, gramsText, holes, lit, mealOptions, nutrientName, split, wideColumn, type U } from "./kit.js";

/**
 * The Meals place (the way to the week, the meal prep and the shopping list, then the recipes as pictures), a recipe
 * opened (its picture, what to buy and what to do for any number of portions) and its small sheets.
 */

const enc = (s: string) => encodeURIComponent(s);

/** Minutes as "1h 25m", in the person's language. */
export const minutesText = (m: string) => `formatDuration((${m}) * 60000, 'compact')`;

const kindName = (t: Translator, k: RecipeKind) =>
  ({
    main: () => t.t("nutrition.kind.main", "Mains"),
    breakfast: () => t.t("nutrition.kind.breakfast", "Breakfast"),
    soup: () => t.t("nutrition.kind.soup", "Soups"),
    salad: () => t.t("nutrition.kind.salad", "Salads"),
    snack: () => t.t("nutrition.kind.snack", "Snacks"),
  })[k]();

/** A dish's picture, or a plate where there is none. */
export const picture = (src: string, props: Record<string, unknown>): Block =>
  when(
    `=${src} != null`,
    image({ src: `=${src}`, decorative: true, fit: "fill", clip: true, ...props } as never),
    { type: "zstack", align: "center", background: "surface2", ...props, children: [icon("fork", { size: 24, color: "ink3" })] } as Block,
  );

/** "612 kcal · 48 g protein" */
const numbers = (t: Translator, u: U, x: string) => fill(t.t("nutrition.mealplan.numbers", "{kcal}\u00a0{unit} · {protein}\u00a0g protein", { ...holes("kcal", "protein"), unit: u.eu }), { kcal: energyText(u, `${x}.kcal`), protein: gramsText(`${x}.protein`) });

export const mealsState = { kind: "all" };
export const mealsSource = { url: "/api/gallery", on: ["changed"] };

export function mealsTab(t: Translator, u: U): Block {
  const G = "coalesce(data.g.items, [])";
  const shown = `filter(${G}, x => state.kind == 'all' or x.category == state.kind)`;
  const kinds = [{ value: "all", label: t.t("nutrition.kind.all", "All") }, ...RECIPE_KINDS.map((k) => ({ value: k as string, label: kindName(t, k) }))];
  const PLACES = [
    { title: t.t("nutrition.mealplan.title", "Meal plan"), sub: t.t("nutrition.mealplan.sub", "What to eat each day, how to make it, what to prepare"), icon: "calendar", color: "indigo", to: "/api/ui/meal-plan" },
    { title: t.t("nutrition.prep.title", "Meal prep"), sub: t.t("nutrition.prep.sub", "Cook once for several days, all worked out"), icon: "timer", color: "orange", to: "/api/ui/prep" },
    { title: t.t("nutrition.shopping.title", "Shopping list"), sub: t.t("nutrition.shopping.sub", "What your week or your meal prep needs"), icon: "cart", color: "green", to: "/api/ui/shopping" },
  ] as const;
  // three cards across in a wide window, a list below it
  const placeCard = (p: (typeof PLACES)[number]) =>
    hstack(
      [
        icon(p.icon, { size: 24, color: p.color }),
        vstack([text(p.title, { style: "headline", lines: 1 }), text(p.sub, { style: "footnote", color: "ink2", lines: 2 })], { spacing: "xxs", align: "start", grow: 1 }),
      ],
      { spacing: "md", align: "top", padding: "lg", background: "surface", cornerRadius: "card", height: "fill", a11y: { label: p.title, role: "button" }, onTap: act.navigate(p.to) } as never,
    );
  const dish = vstack(
    [
      picture("x.image", { aspectRatio: 4 / 3, width: "fill" }),
      vstack(
        [
          text("=x.name", { style: "subheadline", weight: "semibold", lines: 3 }),
          text(numbers(t, u, "x"), { style: "caption", color: "ink2", lines: 1 }),
          text(`=${minutesText("x.minutes")} + if(x.freezerDays > 0, ${lit(` · ${t.t("nutrition.recipe.freezes", "freezes")}`)}, '')`, { style: "caption", color: "ink2", lines: 1, if: "=x.minutes > 0" }),
        ],
        { spacing: "xxs", align: "start", padding: { horizontal: "md", top: "sm", bottom: "md" } },
      ),
    ],
    { spacing: "none", align: "stretch", background: "surface", cornerRadius: "card", clip: true, a11y: { label: "=x.name", role: "button" }, onTap: act.navigate("=if(x.id != null, '/api/ui/recipe?id=' + urlEncode(x.id), '/api/ui/recipe?idea=' + x.idea)") } as never,
  );
  return {
    type: "scroll",
    onRefresh: act.refresh(["g"]),
    children: [
      wideColumn([
        when(
          `=${WIDE}`,
          { type: "grid", columns: 3, spacing: "lg", rowSpacing: "lg", children: PLACES.map(placeCard) } as Block,
          list([section(PLACES.map((p) => row({ title: p.title, subtitle: p.sub, icon: p.icon, iconColor: p.color, accessory: "chevron", onTap: act.navigate(p.to) })))], { style: "insetGrouped" }),
        ),
        vstack(
          [
            hstack(
              [
                text(t.t("nutrition.gallery", "Recipes"), { style: "title2", weight: "bold", grow: 1 } as never),
                button(t.t("nutrition.recipe.new", "New recipe"), act.http({ method: "POST", path: "/api/recipes", body: { name: t.t("nutrition.recipe.untitled", "New recipe"), servings: 1, ingredients: [] }, then: act.navigate("='/api/ui/recipe/edit?id=' + urlEncode(result.body.id)"), catch: failed(t) }), { icon: "add", style: "plain", size: "small" }),
              ],
              { align: "center", spacing: "md" },
            ),
            {
              type: "scroll",
              axis: "horizontal",
              children: [
                hstack(
                  kinds.map((k) => when(`=state.kind == ${lit(k.value)}`, button(k.label, act.set("kind", k.value), { style: "primary", size: "small", a11y: { value: t.t("nutrition.tab.selected", "Selected") } }), button(k.label, act.set("kind", k.value), { style: "secondary", size: "small" }))),
                  { spacing: "sm" },
                ),
              ],
            } as Block,
            grid([repeat({ items: expr(shown), key: expr("x.key"), as: "x", template: dish })], { columns: "adaptive", minColumnWidth: `=if(${WIDE}, 230, 156)`, spacing: "md", rowSpacing: "md" } as never),
            when(`=data.g != null and isEmpty(${shown})`, card([empty({ icon: "fork", title: t.t("nutrition.gallery.none", "Nothing here yet"), message: t.t("nutrition.gallery.none.text", "Make a recipe, or ask your AI app to add one.") })])),
          ],
          { spacing: "md", align: "stretch" },
        ),
      ]),
    ],
  } as Block;
}

/** A step of a recipe or of a prep: how long, on what heat, and whether it needs you. */
export const stepMeta = (t: Translator, s: string) =>
  `join(filter([${minutesText(`${s}.minutes`)}, if(${s}.uses == 'oven', ${lit(t.t("nutrition.step.oven", "oven"))} + if(${s}.temp != null, ' ' + formatNumber(${s}.temp) + ' °C', ''), null), if(${s}.uses == 'stove', ${lit(t.t("nutrition.step.stove", "stove"))}, null), if(${s}.hands, null, ${lit(t.t("nutrition.step.alone", "goes on by itself"))})], x => x != null), '\u00a0· ')`;

/** A recipe, for the portions chosen. `v.id` null: a built-in one, the person's once kept. */
export function recipeScreen(t: Translator, u: U, v: RecipeView, credit: { by: string; license: string; page: string } | null): ScreenDocument {
  const ref = v.id ?? v.idea!;
  const own = v.id !== null;
  const R = "data.r";
  const url = own ? `/api/recipes/${enc(v.id!)}/view` : `/api/ideas/${enc(v.idea!)}`;
  const number = (id: "protein" | "carbs" | "fat") =>
    vstack([text(`=${gramsText(`coalesce(${R}.${id}, ${v[id]})`)} + ' g'`, { style: "headline", color: MACRO_COLOR[id], monospacedDigits: true, lines: 1 }), text(nutrientName(t, id), { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "center", grow: 1 });
  const fact = (label: string, value: string) => vstack([text(`=${value}`, { style: "subheadline", weight: "semibold", lines: 1 }), text(label, { style: "caption", color: "ink2", lines: 1 })], { spacing: "xxs", align: "start", grow: 1 });
  const days = (n: string, none: string) => `if(${n} == 0, ${lit(none)}, if(${n} == 1, ${lit(t.t("nutrition.days.one", "1 day"))}, ${fill(t.t("nutrition.days.many", "{n} days", holes("n")), { n: `formatNumber(${n})` }).slice(1)}))`;
  const logTo = (id: string) => `'/api/ui/food?id=' + urlEncode(${id}) + '&meal=auto&day=' + today()`;
  const log: Action = own ? act.navigate(`=${logTo(lit(v.id!))}`) : act.http({ method: "POST", path: `/api/ideas/${enc(v.idea!)}/keep`, then: act.navigate(`=${logTo("result.body.id")}`), catch: failed(t) });
  return screen({
    title: v.name,
    state: { portions: v.portions },
    data: { r: { url: `='${url}?portions=' + coalesce(state.portions, ${v.makes})`, on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: own
      ? [
          { id: "photo", label: t.t("nutrition.recipe.photo", "Change the picture"), icon: "camera", action: act.navigate(`/api/ui/recipe/photo?id=${enc(v.id!)}`, "sheet") },
          { id: "edit", label: t.t("nutrition.recipe.edit", "Edit recipe"), icon: "edit", action: act.navigate(`/api/ui/recipe/edit?id=${enc(v.id!)}`) },
        ]
      : [{ id: "keep", label: t.t("nutrition.recipe.keep", "Keep in my recipes"), icon: "bookmark", action: act.http({ method: "POST", path: `/api/ideas/${enc(v.idea!)}/keep`, then: [act.haptic("success"), act.toast(t.t("nutrition.recipe.kept", "In your recipes: change what you like"), "success"), act.navigate("='/api/ui/recipe?id=' + urlEncode(result.body.id)", "replace")], catch: failed(t) }) }],
    body: {
      type: "scroll",
      children: [
        wideColumn([
          split(
            [
              ...(v.image ? [image({ src: `=coalesce(${R}.image, ${lit(v.image)})`, alt: v.name, fit: "fill", aspectRatio: 4 / 3, width: "fill", cornerRadius: "card", clip: true } as never)] : []),
              card([
                // a phone's title bar cuts a long name: here it is whole
                text(v.name, { style: "title3", weight: "semibold", if: `=${NARROW}` }),
                text(t.t("nutrition.recipe.per_serving", "One serving"), { style: "footnote", color: "ink2" }),
                hstack(
                  [
                    vstack([text(`=${energyText(u, `coalesce(${R}.kcal, ${v.kcal})`)}`, { style: "title2", weight: "bold", monospacedDigits: true, lines: 1 }), text(u.eu, { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start" }),
                    number("protein"),
                    number("carbs"),
                    number("fat"),
                  ],
                  { spacing: "md", align: "center" },
                ),
                hstack([fact(t.t("nutrition.recipe.time", "Start to finish"), minutesText(`coalesce(${R}.minutes, ${v.minutes})`)), fact(t.t("nutrition.recipe.hands", "Hands-on"), minutesText(`coalesce(${R}.hands, ${v.hands})`))], { spacing: "md", if: `=coalesce(${R}.minutes, ${v.minutes}) > 0` }),
                hstack([fact(t.t("nutrition.recipe.fridge", "In the fridge"), days(`coalesce(${R}.fridgeDays, ${v.fridgeDays})`, t.t("nutrition.recipe.same_day", "Same day"))), fact(t.t("nutrition.recipe.freezer", "In the freezer"), days(`coalesce(${R}.freezerDays, ${v.freezerDays})`, t.t("nutrition.recipe.no_freeze", "Don't freeze")))], { spacing: "md" }),
              ]),
              vstack(
                [
                  button(t.t("nutrition.recipe.prep", "Add to meal prep"), act.http({ method: "POST", path: "/api/prep/items", body: { recipe: ref }, then: [act.haptic("success"), act.navigate("/api/ui/prep")], catch: failed(t) }), { style: "primary", width: "fill", icon: "timer" }),
                  hstack([button(t.t("nutrition.recipe.plan", "Add to my week"), act.navigate(`/api/ui/meal-plan/add?recipe=${enc(ref)}`, "sheet"), { style: "secondary", grow: 1 } as never), button(t.t("nutrition.recipe.log", "Log a serving"), log, { style: "secondary", grow: 1 } as never)], { spacing: "sm" }),
                ],
                { spacing: "sm", align: "stretch" },
              ),
            ],
            [
              list(
                [
                  section([field({ kind: "stepper", bind: "portions", label: t.t("nutrition.recipe.portions", "Portions"), min: 1, max: 60, step: 1 })], { footer: t.t("nutrition.recipe.portions.footer", "What to buy and the steps follow.") }),
                  section(
                    [
                      repeat({ items: expr(`coalesce(${R}.ingredients, [])`), key: expr("index"), as: "i", template: row({ title: "=i.name", value: `=${amountText("i.amount", "i.unit")}` }) }),
                      ...(own ? [row({ title: t.t("nutrition.recipe.no_ingredients", "Add its ingredients"), icon: "addCircle", iconColor: "accent", if: `=${R} != null and isEmpty(${R}.ingredients)`, onTap: act.navigate(`/api/ui/recipe/edit?id=${enc(v.id!)}`) })] : []),
                    ],
                    { header: t.t("nutrition.recipe.buy", "What to buy"), footer: t.t("nutrition.recipe.buy.footer", "Raw weights. Spices, salt and lemon come with the steps.") },
                  ),
                ],
                { style: "insetGrouped" },
              ),
              card([
                cardHeader(t.t("nutrition.howto", "How to make it"), undefined, own ? button(t.t("nutrition.edit", "Edit"), act.navigate(`/api/ui/recipe/steps?id=${enc(v.id!)}`, "sheet"), { style: "plain", size: "small" }) : undefined),
                repeat({
                  items: expr(`coalesce(${R}.steps, [])`),
                  key: expr("index"),
                  as: "s",
                  template: hstack(
                    [
                      text("=formatNumber(index + 1)", { style: "headline", color: "accent", monospacedDigits: true, width: 22 } as never),
                      vstack([text("=s.text", { style: "body", selectable: true } as never), text(`=${stepMeta(t, "s")}`, { style: "footnote", color: "ink2" })], { spacing: "xxs", align: "start", grow: 1 }),
                    ],
                    { spacing: "sm", align: "top" },
                  ),
                }),
                text(t.t("nutrition.howto.none", "No steps yet. Write them here, or ask your AI app to."), { style: "subheadline", color: "ink2", if: `=${R} != null and isEmpty(${R}.steps)` }),
                text(`=${R}.tips`, { style: "subheadline", color: "ink2", if: `=not isEmpty(coalesce(${R}.tips, ''))` }),
              ]),
              ...(credit ? [button(t.t("nutrition.recipe.credit", "Photo: {by}, {license}", { by: credit.by, license: credit.license }), act.open(credit.page), { style: "link", size: "small", if: `=not coalesce(${R}.ownPhoto, false)` } as never)] : []),
            ],
          ),
        ]),
      ],
    } as Block,
  });
}

export function recipePhotoScreen(t: Translator, v: RecipeView): ScreenDocument {
  const path = `/api/recipes/${enc(v.id!)}/photo`;
  return screen({
    title: t.t("nutrition.recipe.photo.title", "Picture"),
    state: { progress: null },
    body: form(
      "p",
      [
        section([field({ kind: "photo", name: "photo", label: t.t("nutrition.photos.photo", "Photo"), accept: ["image/jpeg", "image/png", "image/webp"], required: true })], { footer: t.t("nutrition.recipe.photo.footer", "Only you see it.") }),
        ...(v.ownPhoto ? [section([row({ title: t.t("nutrition.recipe.photo.remove", "Remove my picture"), icon: "trash", role: "destructive", onTap: act.http({ method: "DELETE", path, then: act.back(), catch: failed(t) }) })])] : []),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "POST", path, encoding: "multipart", body: { photo: "=form.photo" }, progress: "progress", then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

/** A recipe's steps and advice, typed; the steps' times and heat are read from the words (or kept, where the line is the same). */
export function recipeStepsScreen(t: Translator, id: string, steps: string, tips: string | null, keeps: { fridgeDays: number; freezerDays: number; category: RecipeKind }): ScreenDocument {
  return screen({
    title: t.t("nutrition.howto", "How to make it"),
    body: form(
      "steps",
      [
        section([field({ kind: "multiline", name: "steps", label: t.t("nutrition.howto.steps", "Steps"), value: steps, maxLength: 8000 })], { footer: t.t("nutrition.howto.recipe_footer", "One step a line, with its minutes: Roast 20 min at 210 °C. An amount in braces, like '{'200 g'}', follows the portions.") }),
        section([field({ kind: "multiline", name: "notes", label: t.t("nutrition.howto.tips", "Good to know"), value: tips ?? "", maxLength: 2000 })]),
        section([
          field({ kind: "picker", name: "category", label: t.t("nutrition.recipe.kind", "Kind"), value: keeps.category, pickerStyle: "menu", options: RECIPE_KINDS.map((k) => ({ value: k, label: kindName(t, k) })) }),
          field({ kind: "stepper", name: "fridgeDays", label: t.t("nutrition.recipe.fridge_days", "Days in the fridge"), value: keeps.fridgeDays, min: 0, max: 14, step: 1 }),
          field({ kind: "stepper", name: "freezerDays", label: t.t("nutrition.recipe.freezer_days", "Days in the freezer"), value: keeps.freezerDays, min: 0, max: 360, step: 30 }),
        ]),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "PATCH", path: `/api/recipes/${enc(id)}`, body: { stepsText: "=form.steps", notes: "=form.notes", category: "=form.category", fridgeDays: "=form.fridgeDays", freezerDays: "=form.freezerDays" } as never, then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

/** A recipe on days of the week. */
export function recipePlanScreen(t: Translator, s: Settings, ref: string, v: RecipeView, weekday: number): ScreenDocument {
  const named = (n: number) => t.date(new Date(Date.UTC(2024, 0, n, 12)), { weekday: "long", timeZone: "UTC" }); // 1 January 2024 is a Monday
  const meal = v.category === "breakfast" ? "breakfast" : v.category === "snack" ? "snacks" : "lunch";
  return screen({
    title: t.t("nutrition.recipe.plan", "Add to my week"),
    body: form(
      "plan",
      [
        section([field({ kind: "picker", name: "meal", label: t.t("nutrition.mealplan.when", "Eaten at"), value: s.meals.some((m) => m.id === meal) ? meal : s.meals[0].id, pickerStyle: "menu", options: mealOptions(t, s) })]),
        section([1, 2, 3, 4, 5, 6, 7].map((n) => field({ kind: "toggle", name: `d${n}`, label: named(n), value: n === weekday })), { header: t.t("nutrition.mealplan.days", "Days") }),
      ],
      {
        submit: {
          label: t.t("nutrition.add", "Add"),
          action: act.http({ method: "POST", path: "/api/meal-plan/items", body: { savedMealId: ref, meal: "=form.meal", weekdays: "=filter([1, 2, 3, 4, 5, 6, 7], n => get([form.d1, form.d2, form.d3, form.d4, form.d5, form.d6, form.d7], n - 1))" } as never, then: [act.haptic("success"), act.toast(t.t("nutrition.mealplan.added", "On your meal plan"), "success"), act.back()], catch: failed(t) }),
        },
      },
    ),
  });
}

