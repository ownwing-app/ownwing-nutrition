import { absolute, act, button, chart, expr, field, form, grid, hstack, list, repeat, row, screen, section, segmented, settings as settingsList, shape, text, vstack, when, type Action, type Block, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import { NUTRIENTS, type Group, type NutrientId } from "../nutrients.js";
import { MEASUREMENTS, type MeasurementKind, type Settings } from "../service.js";
import { ACTIVITY, MACRO_PRESETS, type Activity, type MacroPreset } from "../targets.js";
import { MACRO_COLOR, WIDE, bar, card, cardHeader, column, energy, energyText, failed, figure, fill, holes, lit, mealLabel, nutrientName, numberField, split, tiles, unitLabel, weightText, wideColumn, type U } from "./kit.js";

/**
 * Progress (weight and its trend, calories, the expenditure the coach learnt, the body), Nutrients (every nutrient
 * against its target, and where it came from), Plan (the targets, the goal, the coach's check-in, the macros) and
 * Settings, with the sheets they open.
 */

const segmentedFill = (bind: string, options: { value: string; label: string }[]): Block => ({ ...segmented({ bind, options }), width: "fill" }) as Block;

// ───── Progress

export function progressTab(t: Translator, s: Settings, u: U): Block {
  const H = "data.h";
  const weights = `filter(coalesce(${H}.days, []), d => d.weightKg != null)`;
  const trends = `filter(coalesce(${H}.days, []), d => d.trendKg != null)`;
  const series = `flatten([map(${weights}, d => {day: d.day, v: round(d.weightKg * ${u.wf}, 1), s: ${lit(t.t("nutrition.progress.scale", "Scale"))}}), map(${trends}, d => {day: d.day, v: round(d.trendKg * ${u.wf}, 2), s: ${lit(t.t("nutrition.progress.trend", "Trend"))}})])`;
  const vs = `map(${series}, p => p.v)`;
  const change = `${H}.weight.trendEnd - ${H}.weight.trendStart`;
  // green when it goes where they want, orange when it goes the other way
  const toward = s.plan.goal.kind === "maintain" ? "'ink2'" : `if((${change}) ${s.plan.goal.kind === "lose" ? "<" : ">"} 0, 'accent', 'orange')`;
  const weightCard = card([
    hstack(
      [
        vstack([text(t.t("nutrition.progress.weight", "Weight"), { style: "headline" }), text(t.t("nutrition.progress.weight.sub", "The trend smooths the day-to-day swings"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start", grow: 1 }),
        button(t.t("nutrition.weigh_in", "Weigh in"), act.navigate("='/api/ui/weight/new?day=' + today()", "sheet"), { icon: "add", style: "secondary", size: "small" }),
      ],
      { spacing: "sm", align: "center" },
    ),
    when(
      `=isEmpty(${weights})`,
      text(t.t("nutrition.progress.weight.empty", "Weigh in a few times a week: the trend and your real expenditure come from it."), { style: "subheadline", color: "ink2" }),
      vstack(
        [
          hstack(
            [
              vstack([text(`=${weightText(u, `${H}.weight.trendEnd`)} + ' ' + ${lit(u.wu)}`, { style: "title2", weight: "bold", monospacedDigits: true }), text(t.t("nutrition.progress.trend_now", "Trend weight"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start", grow: 1 }),
              vstack(
                [
                  text(`=if(${change} > 0, '+', '') + ${weightText(u, change)} + ' ' + ${lit(u.wu)}`, { style: "title3", weight: "semibold", monospacedDigits: true, color: `=if(abs(${change}) < 0.05, 'ink2', ${toward})` }),
                  text(fill(t.t("nutrition.progress.in_days", "in {n} days", holes("n")), { n: `formatNumber(len(coalesce(${H}.days, [])))` }), { style: "caption", color: "ink2" }),
                ],
                { spacing: "xxs", align: "end" },
              ),
            ],
            { spacing: "md", align: "center" },
          ),
          chart({
            kind: "line",
            data: `=${series}`,
            x: "=item.day",
            y: "=item.v",
            series: "=item.s",
            xType: "date",
            colors: ["gray", "accent"],
            yMin: `=floor(min(${vs}) - 1)`,
            yMax: `=ceil(max(${vs}) + 1)`,
            legend: true,
            height: 220,
            a11y: { label: t.t("nutrition.progress.weight.chart", "Weight and its trend over the period") },
          }),
        ],
        { spacing: "md", align: "stretch" },
      ),
    ),
  ]);
  // every day has its place, so two logged days are two bars of a month and not two walls
  const everyDay = `coalesce(${H}.days, [])`;
  const within = lit(t.t("nutrition.week.within", "Up to the target"));
  const over = lit(t.t("nutrition.week.over", "Over target"));
  const calories = card([
    cardHeader(
      t.t("nutrition.progress.calories", "Calories"),
      fill(t.t("nutrition.progress.calories.sub", "Target {target} {unit} · {n} days logged", { ...holes("target", "n"), unit: u.eu }), { target: energyText(u, `${H}.averages.target`), n: `formatNumber(${H}.averages.loggedDays)` }),
      figure(`=if(${H}.averages.kcal == null, '—', ${energyText(u, `${H}.averages.kcal`)})`, u.eu, t.t("nutrition.progress.calories.avg_short", "a day on average"), "end"),
    ),
    chart({
      kind: "bar",
      data: `=flatten(map(${everyDay}, d => [{day: d.day, v: ${energy(u, "min(coalesce(d.kcal, 0), d.target)")}, s: ${within}}, {day: d.day, v: ${energy(u, "max(0, coalesce(d.kcal, 0) - d.target)")}, s: ${over}}]))`,
      x: "=item.day",
      y: "=item.v",
      series: "=item.s",
      stacked: true,
      xType: "date",
      colors: ["accent", "orange"],
      height: 200,
      a11y: { label: t.t("nutrition.progress.calories.chart", "Calories eaten each day") },
    }),
  ]);
  const exp = `map(filter(coalesce(${H}.days, []), d => d.expenditure != null), d => {day: d.day, v: ${energy(u, "d.expenditure")}})`;
  const expenditure = card([
    cardHeader(
      t.t("nutrition.progress.expenditure", "Your expenditure"),
      t.t("nutrition.progress.expenditure.sub", "What you really burn, learnt from your diary and the scale"),
      figure(`=if(${H}.expenditure == null, '—', ${energyText(u, `${H}.expenditure`)})`, u.eu, t.t("nutrition.progress.expenditure.now", "a day now"), "end", "orange"),
    ),
    chart({
      kind: "area",
      data: `=${exp}`,
      x: "=item.day",
      y: "=item.v",
      xType: "date",
      colors: ["orange"],
      yMin: `=floor((min(map(${exp}, p => p.v)) - 150) / 100) * 100`,
      yMax: `=ceil((max(map(${exp}, p => p.v)) + 150) / 100) * 100`,
      height: 170,
      if: `=not isEmpty(${exp})`,
      a11y: { label: t.t("nutrition.progress.expenditure.chart", "Your expenditure over the period") },
    }),
    vstack(
      [
        hstack([text(t.t("nutrition.progress.confidence.label", "Confidence"), { style: "footnote", color: "ink2", grow: 1 }), text(`=formatNumber(coalesce(${H}.confidence, 0), {style: 'percent'})`, { style: "footnote", weight: "semibold", monospacedDigits: true })], { spacing: "sm" }),
        bar(`coalesce(${H}.confidence, 0)`, "1", "orange"),
        text(t.t("nutrition.progress.confidence.text", "It starts from a formula and trusts your data more as you log full days and weigh in: about four weeks to be sure."), { style: "caption", color: "ink3" }),
      ],
      { spacing: "xs", align: "stretch" },
    ),
  ]);
  const kcalOf = { protein: 4, carbs: 4, fat: 9 } as const;
  const split3 = `(coalesce(${H}.averages.protein, 0) * 4 + coalesce(${H}.averages.carbs, 0) * 4 + coalesce(${H}.averages.fat, 0) * 9)`;
  const macros = card([
    cardHeader(t.t("nutrition.progress.macros", "Average macros"), t.t("nutrition.progress.macros.sub", "Where your calories came from")),
    hstack(
      [
        chart({
          kind: "donut",
          compact: true,
          data: `=[${(["protein", "carbs", "fat"] as const).map((id) => `{k: ${lit(nutrientName(t, id))}, v: coalesce(${H}.averages.${id}, 0) * ${kcalOf[id]}}`).join(", ")}]`,
          x: "=item.k",
          y: "=item.v",
          colors: [MACRO_COLOR.protein, MACRO_COLOR.carbs, MACRO_COLOR.fat],
          innerRadius: 0.62,
          width: 112,
          height: 112,
          if: `=${split3} > 0`,
          a11y: { label: t.t("nutrition.food.split", "Where the calories come from") },
        }),
        vstack(
          (["protein", "carbs", "fat"] as const).map((id) =>
            hstack(
              [
                {
                  type: "shape",
                  shape: "circle",
                  fill: MACRO_COLOR[id],
                  width: 10,
                  height: 10,
                } as Block,
                text(nutrientName(t, id), { style: "subheadline", grow: 1, lines: 1 }),
                text(`=if(${H}.averages.${id} == null, '—', formatNumber(${H}.averages.${id}) + ' g')`, { style: "subheadline", weight: "semibold", monospacedDigits: true }),
                text(`=if(${split3} > 0, formatNumber(coalesce(${H}.averages.${id}, 0) * ${kcalOf[id]} / ${split3}, {style: 'percent'}), '')`, { style: "footnote", color: "ink2", monospacedDigits: true, minWidth: 44, align: "end" }),
              ],
              { spacing: "sm", align: "center" },
            ),
          ),
          { spacing: "md", align: "stretch", grow: 1 },
        ),
      ],
      { spacing: "xl", align: "center" },
    ),
  ]);
  const B = "data.b";
  const body = list(
    [
      section(
        [
          ...MEASUREMENTS.map((k) =>
            row({
              title: measurementName(t, k),
              value: `=if(${B}.latest.${k} == null, '—', formatNumber(round(${B}.latest.${k}.cm * ${u.hu === "in" ? 0.393701 : 1}, 1), {maxDecimals: 1}) + ' ' + ${lit(u.hu === "in" ? t.t("nutrition.unit.in", "in") : t.t("nutrition.unit.cm", "cm"))})`,
              if: `=${B}.latest.${k} != null`,
            }),
          ),
          row({ title: t.t("nutrition.measure.add", "Add measurements"), icon: "addCircle", iconColor: "accent", onTap: act.navigate("/api/ui/measure/new", "sheet") }),
        ],
        { header: t.t("nutrition.measure", "Measurements"), footer: `=if(${B}.bodyFat == null, null, ${fill(t.t("nutrition.measure.body_fat", "Estimated body fat: {pct} % (U.S. Navy method).", holes("pct")), { pct: `formatNumber(${B}.bodyFat, {maxDecimals: 1})` }).slice(1)})` },
      ),
      section(
        [
          row({ title: t.t("nutrition.photos.add", "Add a progress photo"), icon: "camera", iconColor: "pink", onTap: act.navigate("/api/ui/photo/new", "sheet") }),
          {
            type: "grid",
            columns: "adaptive",
            minColumnWidth: 104,
            spacing: "sm",
            if: `=not isEmpty(${B}.photos)`,
            children: [
              repeat({
                items: expr(`coalesce(${B}.photos, [])`),
                key: expr("p.id"),
                as: "p",
                template: vstack(
                  [
                    { type: "image", src: "=p.url", alt: `=formatDate(p.day, 'date')`, fit: "fill", aspectRatio: 0.75, cornerRadius: "card", width: "fill" } as Block,
                    text("=formatDate(p.day, 'dayMonth')", { style: "caption", color: "ink2", align: "center" }),
                  ],
                  {
                    spacing: "xxs",
                    align: "stretch",
                    menu: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.confirm({ title: t.t("nutrition.photos.delete.confirm", "Delete this photo?"), confirm: t.t("nutrition.delete", "Delete"), role: "destructive", then: act.http({ method: "DELETE", path: "='/api/progress-photos/' + p.id", refresh: ["b"], catch: failed(t) }) }) }],
                  },
                ),
              }),
            ],
          } as Block,
        ],
        { header: t.t("nutrition.photos", "Progress photos"), footer: t.t("nutrition.photos.footer", "Kept in your own Nutrition folder, seen by no one else. Long-press one to delete it.") },
      ),
      section(
        [
          row({ title: t.t("nutrition.streak", "Day streak"), icon: "flame", iconColor: "orange", value: `=formatNumber(coalesce(${B}.streak, 0))` }),
          row({ title: t.t("nutrition.fasts", "Fasts"), icon: "hourglass", iconColor: "teal", accessory: "chevron", value: `=formatNumber(len(coalesce(${B}.fasts, [])))`, onTap: act.navigate("/api/ui/fasts") }),
        ],
        {},
      ),
    ],
    { style: "insetGrouped" },
  );
  return {
    type: "scroll",
    onRefresh: act.refresh(["h", "b"]),
    children: [
      wideColumn([
        { ...segmentedFill("range", [
          { value: "30", label: t.t("nutrition.range.month", "1 M") },
          { value: "90", label: t.t("nutrition.range.quarter", "3 M") },
          { value: "180", label: t.t("nutrition.range.half", "6 M") },
          { value: "365", label: t.t("nutrition.range.year", "1 Y") },
        ]), maxWidth: 520, alignSelf: "center" } as Block,
        tiles([{ ...weightCard, wide: true }, calories, expenditure, macros, body]),
      ]),
    ],
  } as Block;
}

export const measurementName = (t: Translator, k: MeasurementKind): string =>
  ({
    waist: () => t.t("nutrition.measure.waist", "Waist"),
    hips: () => t.t("nutrition.measure.hips", "Hips"),
    chest: () => t.t("nutrition.measure.chest", "Chest"),
    neck: () => t.t("nutrition.measure.neck", "Neck"),
    arm: () => t.t("nutrition.measure.arm", "Arm"),
    thigh: () => t.t("nutrition.measure.thigh", "Thigh"),
    calf: () => t.t("nutrition.measure.calf", "Calf"),
  })[k]();

export function measureScreen(t: Translator, u: U, day: string): ScreenDocument {
  const f = u.hu === "in" ? 2.54 : 1;
  return screen({
    title: t.t("nutrition.measure.add", "Add measurements"),
    body: form(
      "m",
      [
        section(
          MEASUREMENTS.map((k) => numberField({ name: k, label: `${measurementName(t, k)} (${u.hu === "in" ? t.t("nutrition.unit.in", "in") : t.t("nutrition.unit.cm", "cm")})`, min: 1, max: 400, step: 0.1 })),
          { footer: t.t("nutrition.measure.footer", "Fill in the ones you measured. Waist and neck (and hips) also estimate your body fat.") },
        ),
        section([field({ kind: "date", name: "day", label: t.t("nutrition.day.label", "Day"), value: day })]),
      ],
      {
        submit: {
          label: t.t("nutrition.save", "Save"),
          action: act.http({ method: "POST", path: "/api/measurements", body: { day: "=form.day", values: `={${MEASUREMENTS.map((k) => `${k}: if(form.${k} == null, null, form.${k} * ${f})`).join(", ")}}` }, then: [act.haptic("success"), act.back()], catch: failed(t) }),
        },
      },
    ),
  });
}

export function photoScreen(t: Translator, day: string): ScreenDocument {
  return screen({
    title: t.t("nutrition.photos.add", "Add a progress photo"),
    state: { progress: null },
    body: form(
      "p",
      [
        section([
          field({ kind: "photo", name: "photo", label: t.t("nutrition.photos.photo", "Photo"), accept: ["image/jpeg", "image/png", "image/webp"], required: true }),
          field({ kind: "picker", name: "pose", label: t.t("nutrition.photos.pose", "Pose"), value: "front", options: [{ value: "front", label: t.t("nutrition.photos.front", "Front") }, { value: "side", label: t.t("nutrition.photos.side", "Side") }, { value: "back", label: t.t("nutrition.photos.back", "Back") }], pickerStyle: "segmented" }),
          field({ kind: "date", name: "day", label: t.t("nutrition.day.label", "Day"), value: day }),
        ]),
      ],
      { submit: { label: t.t("nutrition.save", "Save"), action: act.http({ method: "POST", path: "/api/progress-photos", encoding: "multipart", body: { photo: "=form.photo", pose: "=form.pose", day: "=form.day" }, progress: "progress", then: [act.haptic("success"), act.back()], catch: failed(t) }) } },
    ),
  });
}

export function fastsScreen(t: Translator): ScreenDocument {
  return screen({
    title: t.t("nutrition.fasts", "Fasts"),
    data: { f: { url: "/api/fasts", on: ["changed"] } },
    events: { url: "/api/ui/events" },
    toolbar: [{ id: "start", label: t.t("nutrition.fast.start", "Start a fast"), icon: "add", placement: "primary", action: act.navigate("/api/ui/fast/new", "sheet") }],
    body: list([
      section([
        repeat({
          items: expr("coalesce(data.f.fasts, [])"),
          key: expr("x.id"),
          as: "x",
          template: row({
            title: "=formatDate(toLocal(x.startedAt), 'datetime')",
            subtitle: fill(t.t("nutrition.fast.of", "{hours} h of {goal} h", holes("hours", "goal")), { hours: "formatNumber(x.hours, {maxDecimals: 1})", goal: "formatNumber(x.targetHours)" }),
            icon: "=if(x.endedAt == null, 'hourglass', if(x.reached, 'checkCircle', 'circle'))",
            iconColor: "=if(x.endedAt == null, 'teal', if(x.reached, 'green', 'ink3'))",
            swipe: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/fasts/' + x.id", refresh: ["f"], catch: failed(t) }) }],
          }),
        }),
      ], { footer: `=if(isEmpty(data.f.fasts), ${lit(t.t("nutrition.fasts.empty", "No fasts yet."))}, null)` }),
    ]),
  });
}

// ───── Nutrients

const GROUPS: { id: Group; label: (t: Translator) => string }[] = [
  { id: "macro", label: (t) => t.t("nutrition.group.macro", "Macronutrients") },
  { id: "carb", label: (t) => t.t("nutrition.group.carb", "Carbohydrates") },
  { id: "fat", label: (t) => t.t("nutrition.group.fat", "Fats") },
  { id: "vitamin", label: (t) => t.t("nutrition.group.vitamin", "Vitamins") },
  { id: "mineral", label: (t) => t.t("nutrition.group.mineral", "Minerals") },
  { id: "other", label: (t) => t.t("nutrition.group.other", "Other") },
];

export function nutrientsBody(t: Translator, u: U): Block {
  const N = "data.n";
  const rows = `coalesce(${N}.rows, [])`;
  const shown = (ids: NutrientId[]) => `filter(${rows}, r => contains(${JSON.stringify(ids)}, r.id) and (r.amount != null or r.target != null))`;
  const macroColors = `{${(["kcal", "protein", "carbs", "fat"] as const).map((id) => `${id}: '${MACRO_COLOR[id]}'`).join(", ")}}`;
  // one colour rule everywhere: the macros keep theirs, the rest are green, and a limit gone past is orange
  const color = `if(r.limit and coalesce(r.pct, 0) > 100, 'orange', coalesce(get(${macroColors}, r.id), 'green'))`;
  // one template per group, repeated over the answer's rows: the document stays small whatever the number of nutrients
  const rowsOf = (ids: NutrientId[]): Block => {
    const names = `{${ids.map((id) => `${id}: ${lit(nutrientName(t, id))}`).join(", ")}}`;
    const units = `{${ids.map((id) => `${id}: ${lit(unitLabel(t, id, u))}`).join(", ")}}`;
    const name = `get(${names}, r.id)`;
    const unit = `get(${units}, r.id)`;
    // nothing logged gave any (or the foods don't say): a dash, not a zero
    const amount = `if(r.amount == null, '—', if(r.id == 'kcal', ${energyText(u, "r.amount")}, formatNumber(r.amount, {maxDecimals: if(r.amount >= 10, 0, 1)})))`;
    const target = `if(r.id == 'kcal', ${energyText(u, "r.target")}, formatNumber(r.target, {maxDecimals: 1}))`;
    return repeat({
      items: `=${shown(ids)}`,
      as: "r",
      key: "=r.id",
      template: row({
        content: vstack(
          [
            hstack(
              [
                text(`=${name}`, { style: "body", grow: 1, lines: 1 }),
                text(`=${amount} + if(r.target != null, ' / ' + ${target}, '') + ' ' + ${unit}`, { style: "subheadline", color: "ink2", monospacedDigits: true, lines: 1 }),
                text("=if(r.pct == null, '', formatNumber(r.pct / 100, {style: 'percent'}))", { style: "subheadline", weight: "semibold", monospacedDigits: true, color: `=if(r.limit and coalesce(r.pct, 0) > 100, 'orange', 'ink')`, minWidth: 48, align: "end", if: "=r.target != null" }),
              ],
              { spacing: "sm", align: "center" },
            ),
            when("=r.target != null", bar("coalesce(r.amount, 0)", "r.target", `=${color}`, 5)),
          ],
          { spacing: "xs", align: "stretch" },
        ),
        accessory: "chevron",
        onTap: act.navigate("='/api/ui/nutrient?id=' + r.id + '&day=' + state.day + '&span=' + state.span", "sheet"),
        a11y: { label: `=${name}`, value: `=${amount} + ' ' + ${unit}` },
      }),
    });
  };
  const group = (g: Group | Group[]) => {
    const gs = Array.isArray(g) ? g : [g];
    return gs.map((id) => {
      const ids = NUTRIENTS.filter((n) => n.group === id || (id === "macro" && n.group === "energy")).map((n) => n.id);
      return list([section([rowsOf(ids)], { header: GROUPS.find((x) => x.id === id)!.label(t) })], { style: "insetGrouped", if: `=not isEmpty(${shown(ids)})` });
    });
  };
  const goals = `filter(${rows}, r => r.target != null and not r.limit and r.id != 'kcal')`;
  const met = `len(filter(${goals}, r => coalesce(r.pct, 0) >= 100))`;
  const overLimits = `len(filter(${rows}, r => r.limit and coalesce(r.pct, 0) > 100))`;
  const kcal3 = `(coalesce(find(${rows}, r => r.id == 'protein').amount, 0) * 4 + coalesce(find(${rows}, r => r.id == 'carbs').amount, 0) * 4 + coalesce(find(${rows}, r => r.id == 'fat').amount, 0) * 9)`;
  const pctOf = (id: "protein" | "carbs" | "fat", k: number) => `if(${kcal3} > 0, formatNumber(coalesce(find(${rows}, r => r.id == '${id}').amount, 0) * ${k} / ${kcal3}, {style: 'percent'}), '—')`;
  const overview = card([
    hstack(
      [
        chart({
          kind: "donut",
          compact: true,
          data: `=[${(["protein", "carbs", "fat"] as const).map((id) => `{k: ${lit(nutrientName(t, id))}, v: coalesce(find(${rows}, r => r.id == '${id}').amount, 0) * ${id === "fat" ? 9 : 4}}`).join(", ")}]`,
          x: "=item.k",
          y: "=item.v",
          colors: [MACRO_COLOR.protein, MACRO_COLOR.carbs, MACRO_COLOR.fat],
          innerRadius: 0.62,
          width: 96,
          height: 96,
          if: `=${kcal3} > 0`,
          a11y: { label: t.t("nutrition.food.split", "Where the calories come from") },
        }),
        vstack(
          [
            text(fill(t.t("nutrition.nutrients.met", "{met} of {n} targets reached", holes("met", "n")), { met: `formatNumber(${met})`, n: `formatNumber(len(${goals}))` }), { style: "headline" }),
            text(`=if(${overLimits} > 0, ${fill(t.t("nutrition.nutrients.over", "Limits gone past: {n}", holes("n")), { n: `formatNumber(${overLimits})` }).slice(1)}, ${lit(t.t("nutrition.nutrients.under", "Every limit kept"))})`, { style: "subheadline", color: `=if(${overLimits} > 0, 'orange', 'ink2')` }),
          ],
          { spacing: "xs", align: "start", grow: 1 },
        ),
      ],
      { spacing: "lg", align: "center" },
    ),
    hstack(
      (["protein", "carbs", "fat"] as const).map((id) =>
        hstack([{ type: "shape", shape: "circle", fill: MACRO_COLOR[id], width: 8, height: 8 } as Block, text(`=${lit(nutrientName(t, id))} + ' ' + ${pctOf(id, id === "fat" ? 9 : 4)}`, { style: "footnote", color: "ink2", lines: 1 })], { spacing: "xs" }),
      ),
      { spacing: "lg", if: `=${kcal3} > 0` },
    ),
  ]);
  return {
    type: "scroll",
    onRefresh: act.refresh(["n"]),
    children: [
      wideColumn([
        { ...segmentedFill("span", [
          { value: "day", label: t.t("nutrition.span.day", "Day") },
          { value: "week", label: t.t("nutrition.span.week", "7 days") },
          { value: "month", label: t.t("nutrition.span.month", "30 days") },
        ]), maxWidth: 520, alignSelf: "center" } as Block,
        text(
          `=if(state.span == 'day', formatDate(state.day, 'dateLong'), ${fill(t.t("nutrition.span.avg", "Daily average over {n} logged days", holes("n")), { n: `formatNumber(coalesce(${N}.days, 0))` }).slice(1)})`,
          { style: "footnote", color: "ink2", align: "center", width: "fill" },
        ),
        overview,
        split([...group(["macro", "carb", "fat", "mineral"])], [...group(["vitamin", "other"])], [6, 6]),
        text(t.t("nutrition.nutrients.footer", "Targets are the Daily Values unless you set your own (Plan › Nutrient targets). Saturated fat, sodium, added sugars and cholesterol are limits: stay under them."), { style: "caption", color: "ink3" }),
      ]),
    ],
  } as Block;
}

export const nutrientsSource = { url: "='/api/nutrients?day=' + state.day + '&span=' + state.span + '&tz=' + urlEncode(coalesce(env.timeZone, 'UTC'))", on: ["changed"] };

export function nutrientsScreen(t: Translator, u: U, day: string): ScreenDocument {
  return screen({ title: t.t("nutrition.tab.nutrients", "Nutrients"), state: { day, span: "day" }, data: { n: nutrientsSource }, events: { url: "/api/ui/events" }, body: nutrientsBody(t, u) });
}

export function nutrientScreen(t: Translator, u: U, id: NutrientId, day: string, span: string): ScreenDocument {
  const unit = unitLabel(t, id, u);
  const R = `find(coalesce(data.n.rows, []), r => r.id == ${lit(id)})`;
  const k = id === "kcal" ? u.ef : 1;
  const num = (v: string) => `formatNumber(round((${v}) * ${k}, 1), {maxDecimals: if((${v}) * ${k} >= 10, 0, 1)})`;
  const color = id in MACRO_COLOR ? MACRO_COLOR[id as keyof typeof MACRO_COLOR] : "green";
  const top = `coalesce(${R}.top, [])`;
  const most = `max(1, coalesce(first(${top}).amount, 1))`;
  return screen({
    title: nutrientName(t, id),
    state: { span: span === "month" ? "month" : "week", day },
    data: { n: { url: `='/api/nutrients?id=${id}&day=' + state.day + '&span=' + state.span + '&tz=' + urlEncode(coalesce(env.timeZone, 'UTC'))`, on: ["changed"] } },
    events: { url: "/api/ui/events" },
    body: {
      type: "scroll",
      children: [
        column([
          segmentedFill("span", [
            { value: "week", label: t.t("nutrition.span.week", "7 days") },
            { value: "month", label: t.t("nutrition.span.month", "30 days") },
          ]),
          card([
            cardHeader(
              t.t("nutrition.nutrient.average", "Daily average"),
              `=if(${R}.target == null, null, ${fill(t.t("nutrition.nutrient.target", "Target {target} {unit}", { ...holes("target"), unit }), { target: num(`${R}.target`) }).slice(1)})`,
              figure(`=if(${R}.amount == null, '—', ${num(`${R}.amount`)})`, unit, `=if(${R}.pct == null, '', formatNumber(${R}.pct / 100, {style: 'percent'}))`, "end", color as never),
            ),
            chart({
              kind: "bar",
              data: `=map(coalesce(data.n.daily, []), d => {day: d.day, v: round(coalesce(d.amount, 0) * ${k}, 1)})`,
              x: "=item.day",
              y: "=item.v",
              xType: "date",
              colors: [color as never],
              height: 180,
              a11y: { label: t.t("nutrition.nutrient.chart", "How much each day gave") },
            }),
          ]),
          list(
            [
              section(
                [
                  repeat({
                    items: expr(top),
                    key: expr("index"),
                    as: "f",
                    template: row({
                      content: vstack(
                        [
                          hstack([text("=f.name", { style: "body", grow: 1, lines: 1 }), text(`=${num("f.amount")} + ' ' + ${lit(unit)}`, { style: "subheadline", color: "ink2", monospacedDigits: true })], { spacing: "sm" }),
                          bar("f.amount", most, color as never, 5),
                        ],
                        { spacing: "xs", align: "stretch" },
                      ),
                    }),
                  }),
                ],
                {
                  header: t.t("nutrition.nutrient.top", "Where it came from"),
                  footer: `=if(isEmpty(${top}), ${lit(t.t("nutrition.nutrient.none", "Nothing logged gave any yet."))}, ${lit(t.t("nutrition.nutrient.top.footer", "Per day, the foods that gave the most."))})`,
                },
              ),
            ],
            { style: "insetGrouped" },
          ),
        ]),
      ],
    } as Block,
  });
}

/** What they burned: each day's active and resting energy, steps and workouts, from the phone's health data. */
export function activityScreen(t: Translator, u: U): ScreenDocument {
  const A = "data.a";
  const active = t.t("nutrition.activity.active_energy", "Active energy");
  const resting = t.t("nutrition.activity.resting", "Resting energy");
  const none = `${A} != null and ${A}.updatedAt == null`;
  const some = `=${A} != null and ${A}.updatedAt != null`;
  const kc = (v: string) => `if(${v} == null, '—', ${energyText(u, `coalesce(${v}, 0)`)})`;
  return screen({
    title: t.t("nutrition.activity.title", "Activity"),
    state: { span: "week" },
    data: { a: { url: "='/api/activity?span=' + state.span + '&tz=' + urlEncode(coalesce(env.timeZone, 'UTC'))", on: ["changed"] } },
    events: { url: "/api/ui/events" },
    body: {
      type: "scroll",
      onRefresh: act.refresh(["a"]),
      children: [
        column([
          segmentedFill("span", [
            { value: "week", label: t.t("nutrition.span.week", "7 days") },
            { value: "month", label: t.t("nutrition.span.month", "30 days") },
          ]),
          when(
            `=${none}`,
            card([
              text(t.t("nutrition.activity.empty.title", "Connect Apple Health"), { style: "headline" }),
              text(t.t("nutrition.activity.empty", "On your iPhone, open OwnWing, then Settings › Health, and turn Nutrition on. What your phone and watch say you burned, your steps, workouts and weight then arrive here by themselves."), { style: "subheadline", color: "ink2" }),
            ]),
          ),
          when(
            some,
            card([
              cardHeader(
                t.t("nutrition.activity.burned", "Burned in a day"),
                t.t("nutrition.activity.burned.sub", "On average, today left out"),
                figure(`=${kc(`coalesce(${A}.averages.total, ${A}.averages.active)`)}`, u.eu, "", "end", "red"),
              ),
              chart({
                kind: "bar",
                data: `=flatten(map(coalesce(${A}.days, []), d => [{day: d.day, v: ${energy(u, "coalesce(d.resting, 0)")}, s: ${lit(resting)}}, {day: d.day, v: ${energy(u, "d.active")}, s: ${lit(active)}}]))`,
                x: "=item.day",
                y: "=item.v",
                series: "=item.s",
                stacked: true,
                xType: "date",
                colors: ["indigo", "red"],
                legend: true,
                height: 200,
                a11y: { label: t.t("nutrition.activity.chart", "What each day burned") },
              }),
            ]),
          ),
          when(
            some,
            card([
              cardHeader(t.t("nutrition.activity.steps.title", "Steps"), undefined, figure(`=if(${A}.averages.steps == null, '—', formatNumber(${A}.averages.steps))`, "", t.t("nutrition.nutrient.average", "Daily average"), "end", "green")),
              chart({ kind: "bar", data: `=map(coalesce(${A}.days, []), d => {day: d.day, v: coalesce(d.steps, 0)})`, x: "=item.day", y: "=item.v", xType: "date", colors: ["green"], height: 140, a11y: { label: t.t("nutrition.activity.steps.chart", "The steps of each day") } }),
            ]),
          ),
          list(
            [
              section(
                [
                  repeat({
                    items: expr(`coalesce(${A}.workouts, [])`),
                    key: expr("w.id"),
                    as: "w",
                    template: row({ title: "=w.name", subtitle: "=formatDate(w.day, 'dayMonth') + ' · ' + formatNumber(w.minutes) + ' min'", value: `=if(w.kcal != null, ${energyText(u, "w.kcal")} + ' ' + ${lit(u.eu)}, '')`, icon: "dumbbell", iconColor: "orange" }),
                  }),
                ],
                { if: `=not isEmpty(coalesce(${A}.workouts, []))`, header: t.t("nutrition.activity.workouts", "Workouts") },
              ),
              section(
                [
                  row({
                    title: t.t("nutrition.activity.forget", "Remove what Health sent"),
                    icon: "trash",
                    iconColor: "red",
                    onTap: act.confirm({
                      title: t.t("nutrition.activity.forget.title", "Remove what Health sent?"),
                      message: t.t("nutrition.activity.forget.message", "Its energy, steps, workouts and weights go from Nutrition. What you typed stays, and Apple Health isn't changed."),
                      confirm: t.t("nutrition.remove", "Remove"),
                      role: "destructive",
                      then: act.http({ method: "DELETE", path: "/api/health", refresh: ["a"], catch: failed(t) }),
                    }),
                  }),
                ],
                {
                  if: some,
                  footer: `=if(${A}.usual != null, ${fill(t.t("nutrition.activity.usual", "Your targets use it: you usually burn about {kcal} {unit} a day.", { ...holes("kcal"), unit: u.eu }), { kcal: energyText(u, `coalesce(${A}.usual.total, 0)`) }).slice(1)}, ${lit(t.t("nutrition.activity.usual.none", "Once four full days of active and resting energy are in, from a watch, your targets use them. Until then they use the formula."))})`,
                },
              ),
            ],
            { style: "insetGrouped" },
          ),
        ]),
      ],
    } as Block,
  });
}

/** The macros' share of the calories as one bar in their colours (protein, carbs, fat in grams). */
function macroSplitBar(p: string, c: string, f: string): Block {
  const total = `max(1, (${p}) * 4 + (${c}) * 4 + (${f}) * 9)`;
  const w = (g: string, k: number) => `=box.width * (${g}) * ${k} / ${total}` as `=${string}`;
  return absolute(
    [
      shape({ shape: "rect", fill: MACRO_COLOR.protein, frame: { x: 0, y: 0, width: w(p, 4), height: 8 } }),
      shape({ shape: "rect", fill: MACRO_COLOR.carbs, frame: { x: w(p, 4), y: 0, width: w(c, 4), height: 8 } }),
      shape({ shape: "rect", fill: MACRO_COLOR.fat, frame: { x: `=box.width * ((${p}) * 4 + (${c}) * 4) / ${total}` as `=${string}`, y: 0, width: w(f, 9), height: 8 } }),
    ],
    { width: "fill", height: 8, cornerRadius: "pill", clip: true, a11y: { hidden: true } },
  );
}

// ───── Plan: the targets, the goal, the coach, the macros

const activityName = (t: Translator, a: Activity) =>
  ({
    sedentary: () => t.t("nutrition.activity.sedentary", "Mostly sitting"),
    light: () => t.t("nutrition.activity.light", "Light: 1–3 days"),
    moderate: () => t.t("nutrition.activity.moderate", "Moderate: 3–5 days"),
    active: () => t.t("nutrition.activity.active", "Active: 6–7 days"),
    very: () => t.t("nutrition.activity.very", "Athlete"),
  })[a]();

const presetName = (t: Translator, p: MacroPreset) =>
  ({
    balanced: () => t.t("nutrition.preset.balanced", "Balanced"),
    highProtein: () => t.t("nutrition.preset.high_protein", "High protein"),
    lowCarb: () => t.t("nutrition.preset.low_carb", "Low carb"),
    keto: () => t.t("nutrition.preset.keto", "Keto"),
    lowFat: () => t.t("nutrition.preset.low_fat", "Low fat"),
    custom: () => t.t("nutrition.preset.custom", "Custom"),
  })[p]();

export function planTab(t: Translator, s: Settings, u: U): Block {
  const P = "data.p";
  const patch = (body: Record<string, unknown>): Action => act.http({ method: "PATCH", path: "/api/settings", body: body as never, refresh: ["p", "d"], catch: failed(t) });
  const goalText = `if(${P}.goal.kind == 'maintain', ${lit(t.t("nutrition.goal.maintain", "Keep my weight"))}, ${fill(
    t.t("nutrition.goal.rate", "{kind} {rate} {unit} a week", { ...holes("kind", "rate"), unit: u.wu }),
    { kind: `if(${P}.goal.kind == 'lose', ${lit(t.t("nutrition.goal.lose", "Lose"))}, ${lit(t.t("nutrition.goal.gain", "Gain"))})`, rate: `formatNumber(round(${P}.goal.rateKg * ${u.wf}, 2), {maxDecimals: 2})` },
  ).slice(1)})`;
  const sourceText = `if(${P}.targets.source == 'coach', ${lit(t.t("nutrition.plan.source.coach", "From your coach's last check-in."))}, if(${P}.targets.source == 'manual', ${lit(t.t("nutrition.plan.source.manual", "Set by you."))}, if(${P}.targets.source == 'formula' and ${P}.targets.tdeeSource == 'health', ${fill(
    t.t("nutrition.plan.source.health", "Your phone and watch say you burn about {tdee} {unit} a day; the goal adjusts it.", { ...holes("tdee"), unit: u.eu }),
    { tdee: energyText(u, `${P}.targets.tdee`) },
  ).slice(1)}, if(${P}.targets.source == 'formula', ${fill(
    t.t("nutrition.plan.source.formula", "Your body burns about {tdee} {unit} a day (resting {bmr} × your activity); the goal adjusts it.", { ...holes("tdee", "bmr"), unit: u.eu }),
    { tdee: energyText(u, `${P}.targets.tdee`), bmr: energyText(u, `${P}.targets.bmr`) },
  ).slice(1)}, ${lit(t.t("nutrition.plan.source.default", "A starting point: tell Nutrition about you to get your own."))}))))`;
  const C = `${P}.checkin`;
  const reason = (code: string, msg: string) => `if(contains(${C}.reasons, ${lit(code)}), ${lit(msg)} + ' ', '')`;
  const reasons = [
    reason("start", t.t("nutrition.coach.reason.start", "Still learning: log full days and weigh in often.")),
    reason("noData", t.t("nutrition.coach.reason.no_data", "Not enough data yet to change anything.")),
    reason("onTrack", t.t("nutrition.coach.reason.on_track", "You're on track.")),
    reason("faster", t.t("nutrition.coach.reason.faster", "Your weight is moving faster than your goal.")),
    reason("slower", t.t("nutrition.coach.reason.slower", "Your weight is moving slower than your goal.")),
    reason("capped", t.t("nutrition.coach.reason.capped", "The change is held to 300 a week, to go gently.")),
    reason("floor", t.t("nutrition.coach.reason.floor", "It won't go under a safe minimum.")),
  ].join(" + ");
  return {
    type: "scroll",
    onRefresh: act.refresh(["p"]),
    children: [
      wideColumn([
        split([
        card([
          text(t.t("nutrition.plan.today", "Today's targets"), { style: "footnote", color: "ink2" }),
          hstack(
            [
              vstack([text(`=${energyText(u, `coalesce(${P}.targets.kcal, 0)`)}`, { style: "title", weight: "bold", monospacedDigits: true }), text(u.eu, { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start", grow: 1 }),
              ...(["protein", "carbs", "fat"] as const).map((id) =>
                vstack([text(`=formatNumber(coalesce(${P}.targets.${id}, 0)) + ' g'`, { style: "headline", color: MACRO_COLOR[id], monospacedDigits: true }), text(nutrientName(t, id), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
              ),
            ],
            { spacing: "md", align: "center" },
          ),
          macroSplitBar(`coalesce(${P}.targets.protein, 0)`, `coalesce(${P}.targets.carbs, 0)`, `coalesce(${P}.targets.fat, 0)`),
          text(`=${sourceText}`, { style: "footnote", color: "ink2" }),
        ]),
        when(
          `=${C} != null`,
          card(
            [
              hstack([vstack([text(t.t("nutrition.coach", "Weekly check-in"), { style: "headline" }), text(fill(t.t("nutrition.coach.week", "Week of {day}", holes("day")), { day: `formatDate(${C}.week, 'dayMonth')` }), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "start", grow: 1 })], { spacing: "sm" }),
              hstack(
                [
                  vstack([text(`=if(${C}.expenditure == null, '—', ${energyText(u, `${C}.expenditure`)})`, { style: "title3", weight: "semibold", monospacedDigits: true }), text(t.t("nutrition.coach.expenditure", "Expenditure"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
                  vstack([text(`=${energyText(u, `${C}.kcal`)}`, { style: "title3", weight: "semibold", monospacedDigits: true, color: "accent" }), text(t.t("nutrition.coach.recommended", "New target"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
                  vstack([text(`=if(${C}.weeklyChangeKg == null, '—', if(${C}.weeklyChangeKg > 0, '+', '') + ${weightText(u, `${C}.weeklyChangeKg`, 2)} + ' ' + ${lit(u.wu)})`, { style: "title3", weight: "semibold", monospacedDigits: true }), text(t.t("nutrition.coach.per_week", "This week"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "center", grow: 1 }),
                ],
                { spacing: "md" },
              ),
              text(`=trim(${reasons})`, { style: "footnote", color: "ink2" }),
              hstack(
                [
                  button(t.t("nutrition.coach.apply", "Use this target"), act.http({ method: "POST", path: "/api/checkin/apply", refresh: ["p", "d"], then: [act.haptic("success"), act.toast(t.t("nutrition.coach.applied", "Your targets follow the coach now"), "success")], catch: failed(t) }), { style: "primary", size: "small", disabled: `=${C}.applied` }),
                ],
                { spacing: "sm" },
              ),
              text(t.t("nutrition.coach.about", "Each week the coach compares what you ate with how your trend weight moved, works out what you really burn, and sets the calories that reach your goal from there."), { style: "caption", color: "ink3" }),
            ],
            {},
          ),
        ),
        ], [
        list(
          [
            section(
              [
                row({ title: t.t("nutrition.plan.goal", "Goal"), value: `=${goalText}`, accessory: "chevron", onTap: act.navigate("/api/ui/setup", "sheet") }),
                row({ title: t.t("nutrition.plan.target_weight", "Target weight"), value: `=if(${P}.goal.targetKg == null, '—', ${weightText(u, `${P}.goal.targetKg`)} + ' ' + ${lit(u.wu)})`, accessory: "chevron", onTap: act.navigate("/api/ui/setup", "sheet") }),
                row({ title: t.t("nutrition.plan.about_you", "About you"), subtitle: t.t("nutrition.plan.about_you.sub", "Sex, age, height, activity"), accessory: "chevron", onTap: act.navigate("/api/ui/setup", "sheet") }),
              ],
              { header: t.t("nutrition.plan.goal_header", "Your goal") },
            ),
            section(
              [
                field({
                  kind: "picker",
                  bind: "mode",
                  label: t.t("nutrition.plan.mode", "Calories from"),
                  pickerStyle: "menu",
                  options: [
                    { value: "coach", label: t.t("nutrition.mode.coach", "The coach (learns from you)") },
                    { value: "formula", label: t.t("nutrition.mode.formula", "A formula") },
                    { value: "manual", label: t.t("nutrition.mode.manual", "My own numbers") },
                  ],
                  onChange: patch({ mode: "=event.value" }),
                }),
                numberField({ bind: "manualKcal", label: fill(t.t("nutrition.plan.manual_kcal", "Calories ({unit})", { unit: "{unit}" }), { unit: lit(u.eu) }), if: "=state.mode == 'manual'", min: 500, max: 10000, onChange: patch({ manualKcal: `=event.value / ${u.ef}` }) }),
                numberField({ bind: "manualProtein", label: t.t("nutrition.plan.manual_protein", "Protein (g)"), if: "=state.mode == 'manual'", min: 0, max: 600, onChange: patch({ manualProtein: "=event.value" }) }),
                numberField({ bind: "manualCarbs", label: t.t("nutrition.plan.manual_carbs", "Carbs (g)"), if: "=state.mode == 'manual'", min: 0, max: 1500, onChange: patch({ manualCarbs: "=event.value" }) }),
                numberField({ bind: "manualFat", label: t.t("nutrition.plan.manual_fat", "Fat (g)"), if: "=state.mode == 'manual'", min: 0, max: 600, onChange: patch({ manualFat: "=event.value" }) }),
              ],
              { header: t.t("nutrition.plan.energy", "Calories"), footer: t.t("nutrition.plan.energy.footer", "The coach starts from the formula and then follows what your diary and your scale say, week by week.") },
            ),
            section(
              [
                field({ kind: "picker", bind: "preset", label: t.t("nutrition.plan.preset", "Macros"), pickerStyle: "menu", options: MACRO_PRESETS.map((p) => ({ value: p, label: presetName(t, p) })), onChange: patch({ preset: "=event.value" }) }),
                field({ kind: "stepper", bind: "proteinPerKg", label: fill(t.t("nutrition.plan.protein_per_kg", "Protein: {g} g per kg", holes("g")), { g: "formatNumber(coalesce(state.proteinPerKg, 0), {maxDecimals: 1})" }), min: 0.8, max: 3.5, step: 0.1, if: "=state.preset == 'custom' or state.preset == 'highProtein'", onChange: patch({ proteinPerKg: "=event.value" }) }),
                field({ kind: "stepper", bind: "fatPct", label: fill(t.t("nutrition.plan.fat_pct", "Fat: {pct} % of calories", holes("pct")), { pct: "formatNumber(state.fatPct)" }), min: 10, max: 80, step: 5, if: "=state.preset == 'custom'", onChange: patch({ fatPct: "=event.value" }) }),
              ],
              { if: "=state.mode != 'manual'", header: t.t("nutrition.plan.macros", "Macros"), footer: t.t("nutrition.plan.macros.footer", "Protein first (by your weight when set), then fat; carbs take the rest.") },
            ),
            section(
              [
                row({ title: t.t("nutrition.plan.schedule", "Calorie schedule"), subtitle: t.t("nutrition.plan.schedule.sub", "More on some days, less on others"), icon: "calendar", iconColor: "blue", accessory: "chevron", onTap: act.navigate("/api/ui/schedule", "sheet") }),
                row({ title: t.t("nutrition.plan.micros", "Nutrient targets"), subtitle: t.t("nutrition.plan.micros.sub", "Fiber, vitamins, minerals, limits"), icon: "leaf", iconColor: "green", accessory: "chevron", onTap: act.navigate("/api/ui/micros", "sheet") }),
                numberField({ bind: "waterGoal", label: fill(t.t("nutrition.plan.water", "Water a day ({unit})", { unit: "{unit}" }), { unit: lit(u.vu) }), min: 0, max: 10000, onChange: patch({ waterMl: `=event.value / ${u.vf}` }) }),
              ],
              { header: t.t("nutrition.plan.more", "More") },
            ),
          ],
          { style: "insetGrouped" },
        ),
        ], [5, 7]),
      ]),
    ],
  } as Block;
}

/** The plan's state from the settings (the screen is built with them). */
export function planState(s: Settings, u: U) {
  return {
    mode: s.plan.mode,
    preset: s.plan.macros.preset,
    proteinPerKg: s.plan.macros.proteinPerKg ?? 1.8,
    fatPct: s.plan.macros.fatPct,
    manualKcal: Math.round(s.plan.manual.kcal * u.ef),
    manualProtein: s.plan.manual.protein,
    manualCarbs: s.plan.manual.carbs,
    manualFat: s.plan.manual.fat,
    waterGoal: Math.round(s.plan.waterMl * u.vf * 10) / 10,
  };
}

/** The first questions, and later the goal and the body. */
export function setupScreen(t: Translator, s: Settings, u: U, weightKg: number | null): ScreenDocument {
  const p = s.plan;
  const rates = [...new Set([0.25, 0.5, 0.75, 1, ...(p.goal.rateKg > 0 ? [p.goal.rateKg] : [])])].sort((a, b) => a - b);
  const height = p.heightCm ? (u.hu === "in" ? Math.round((p.heightCm / 2.54) * 10) / 10 : p.heightCm) : undefined;
  return screen({
    title: s.onboarded ? t.t("nutrition.plan.goal_header", "Your goal") : t.t("nutrition.setup.card.title", "Set your goal"),
    body: form(
      "setup",
      [
        section(
          [
            field({ kind: "picker", name: "goal", label: t.t("nutrition.plan.goal", "Goal"), value: p.goal.kind, pickerStyle: "segmented", options: [{ value: "lose", label: t.t("nutrition.goal.lose", "Lose") }, { value: "maintain", label: t.t("nutrition.goal.keep", "Keep") }, { value: "gain", label: t.t("nutrition.goal.gain", "Gain") }] }),
            field({
              kind: "picker",
              name: "rate",
              label: t.t("nutrition.setup.rate", "Each week"),
              value: rates.includes(p.goal.rateKg) ? p.goal.rateKg : 0.5,
              if: "=form.goal != 'maintain'",
              pickerStyle: "menu",
              options: rates.map((r) => ({ value: r, label: `${Math.round(r * u.wf * 100) / 100} ${u.wu}` })),
            }),
            numberField({ name: "targetWeight", label: fill(t.t("nutrition.plan.target_weight_unit", "Target weight ({unit}, optional)", { unit: "{unit}" }), { unit: lit(u.wu) }), value: p.goal.targetKg ? Math.round(p.goal.targetKg * u.wf * 10) / 10 : undefined, min: 20, max: 900, if: "=form.goal != 'maintain'" }),
          ],
          { header: t.t("nutrition.setup.goal", "What you want"), footer: t.t("nutrition.setup.goal.footer", "Half a kilo (about a pound) a week is a pace most people keep.") },
        ),
        section(
          [
            field({ kind: "picker", name: "sex", label: t.t("nutrition.setup.sex", "Body"), value: p.sex ?? "female", pickerStyle: "segmented", options: [{ value: "female", label: t.t("nutrition.setup.female", "Female") }, { value: "male", label: t.t("nutrition.setup.male", "Male") }] }),
            field({ kind: "date", name: "birthDate", label: t.t("nutrition.setup.birth", "Birth date"), value: p.birthDate ?? "1990-01-01" }),
            numberField({ name: "height", label: fill(t.t("nutrition.setup.height", "Height ({unit})", { unit: "{unit}" }), { unit: lit(u.hu === "in" ? t.t("nutrition.unit.in", "in") : t.t("nutrition.unit.cm", "cm")) }), value: height, min: 20, max: 260, required: true }),
            numberField({ name: "weight", label: fill(t.t("nutrition.weight.label", "Weight ({unit})", { unit: "{unit}" }), { unit: lit(u.wu) }), value: weightKg ? Math.round(weightKg * u.wf * 10) / 10 : undefined, min: 20, max: 900, step: 0.1, required: true }),
            field({ kind: "picker", name: "activity", label: t.t("nutrition.setup.activity", "Activity"), value: p.activity, pickerStyle: "menu", options: (Object.keys(ACTIVITY) as Activity[]).map((a) => ({ value: a, label: activityName(t, a) })) }),
          ],
          { header: t.t("nutrition.setup.body", "About you"), footer: t.t("nutrition.setup.body.footer", "Used for your resting energy (Mifflin-St Jeor). The sex asked is the body's, for the formula. It stays on your server.") },
        ),
        section(
          [
            field({ kind: "picker", name: "preset", label: t.t("nutrition.plan.preset", "Macros"), value: p.macros.preset === "custom" ? "balanced" : p.macros.preset, pickerStyle: "menu", options: MACRO_PRESETS.filter((x) => x !== "custom").map((x) => ({ value: x, label: presetName(t, x) })) }),
            field({ kind: "toggle", name: "coach", label: t.t("nutrition.setup.coach", "Let the coach adjust my calories each week"), value: p.mode !== "formula" }),
          ],
          { footer: t.t("nutrition.setup.coach.footer", "The coach learns what you really burn from your diary and your weigh-ins, and keeps you on pace.") },
        ),
      ],
      {
        submit: {
          label: s.onboarded ? t.t("nutrition.save", "Save") : t.t("nutrition.setup.done", "Work out my targets"),
          action: act.http({
            method: "POST",
            path: "/api/setup",
            body: {
              goal: "=form.goal",
              rateKg: `=form.rate / 1`,
              targetKg: `=if(form.targetWeight == null, null, form.targetWeight / ${u.wf})`,
              sex: "=form.sex",
              birthDate: "=form.birthDate",
              heightCm: `=form.height * ${u.hu === "in" ? 2.54 : 1}`,
              weightKg: `=form.weight / ${u.wf}`,
              activity: "=form.activity",
              preset: "=form.preset",
              coach: "=form.coach",
            },
            then: [act.haptic("success"), act.back()],
            catch: failed(t),
          }),
        },
      },
    ),
  });
}

export function scheduleScreen(t: Translator, s: Settings, u: U): ScreenDocument {
  const days = [1, 2, 3, 4, 5, 6, 0];
  const names = days.map((d) => `formatDate(addDays(startOfWeek(today()), ${(d + 6) % 7}), 'weekday')`);
  return screen({
    title: t.t("nutrition.plan.schedule", "Calorie schedule"),
    state: Object.fromEntries(days.map((d) => [`d${d}`, Math.round(s.plan.schedule[d] * u.ef)])),
    body: list([
      section(
        days.map((d, i) => field({ kind: "stepper", bind: `d${d}`, label: `=${names[i]} + ': ' + if(state.d${d} > 0, '+', '') + formatNumber(state.d${d}) + ' ' + ${lit(u.eu)}`, min: -1500, max: 1500, step: 50 })),
        {
          footer: fill(t.t("nutrition.schedule.footer", "Calories moved onto each day. The week adds up to {sum} {unit}: at 0, the week's total stays the same.", { ...holes("sum"), unit: u.eu }), {
            sum: `formatNumber(${days.map((d) => `state.d${d}`).join(" + ")})`,
          }),
        },
      ),
      section([
        button(t.t("nutrition.save", "Save"), act.http({ method: "PATCH", path: "/api/settings", body: { schedule: `=[${[0, 1, 2, 3, 4, 5, 6].map((d) => `state.d${d} / ${u.ef}`).join(", ")}]` }, then: [act.haptic("success"), act.back()], catch: failed(t) }), { style: "primary" }),
        button(t.t("nutrition.schedule.reset", "Same every day"), act.set(Object.fromEntries(days.map((d) => [`d${d}`, 0]))), { style: "secondary" }),
      ]),
    ]),
  });
}

export function microsScreen(t: Translator, s: Settings, u: U): ScreenDocument {
  const editable = NUTRIENTS.filter((n) => n.group !== "energy" && n.group !== "macro" && n.id !== "fiber");
  return screen({
    title: t.t("nutrition.plan.micros", "Nutrient targets"),
    body: form(
      "micros",
      [
        section([field({ kind: "stepper", name: "fiberPer1000", label: `=${fill(t.t("nutrition.micros.fiber", "Fiber: {g} g per 1,000 kcal", holes("g")), { g: "formatNumber(form.fiberPer1000)" }).slice(1)}`, value: s.plan.fiberPer1000, min: 0, max: 40, step: 1 })], { footer: t.t("nutrition.micros.fiber.footer", "14 g per 1,000 kcal is the usual advice.") }),
        section(
          editable.map((n) => numberField({ name: n.id, label: `${nutrientName(t, n.id)} (${unitLabel(t, n.id, u)})`, value: s.plan.micros[n.id] ?? n.dv, min: 0, max: 1000000, placeholder: n.dv ? String(n.dv) : undefined })),
          { header: t.t("nutrition.micros.header", "Daily targets"), footer: t.t("nutrition.micros.footer", "Prefilled with the Daily Values. Clear one to go back to its Daily Value.") },
        ),
      ],
      {
        submit: {
          label: t.t("nutrition.save", "Save"),
          action: act.http({ method: "PATCH", path: "/api/settings", body: { fiberPer1000: "=form.fiberPer1000", micros: `={${editable.map((n) => `${n.id}: ${n.dv ? `if(form.${n.id} == ${n.dv}, null, form.${n.id})` : `form.${n.id}`}`).join(", ")}}` }, then: [act.haptic("success"), act.back()], catch: failed(t) }),
        },
      },
    ),
  });
}

// ───── Settings

export function settingsTab(t: Translator, s: Settings, u: U, counts: { catalog: number; products: number }, offOn: boolean): Block {
  const patch = (body: Record<string, unknown>): Action => act.http({ method: "PATCH", path: "/api/settings", body: body as never, refresh: true, catch: failed(t) });
  return settingsList([
    section(
      [
        field({ kind: "picker", bind: "weightUnit", label: t.t("nutrition.settings.weight", "Weight"), pickerStyle: "menu", options: [{ value: "kg", label: t.t("nutrition.unit.kg_long", "Kilograms") }, { value: "lb", label: t.t("nutrition.unit.lb_long", "Pounds") }], onChange: patch({ weightUnit: "=event.value" }) }),
        field({ kind: "picker", bind: "heightUnit", label: t.t("nutrition.settings.height", "Height and measurements"), pickerStyle: "menu", options: [{ value: "cm", label: t.t("nutrition.unit.cm_long", "Centimetres") }, { value: "in", label: t.t("nutrition.unit.in_long", "Inches") }], onChange: patch({ heightUnit: "=event.value" }) }),
        field({ kind: "picker", bind: "energyUnit", label: t.t("nutrition.settings.energy", "Energy"), pickerStyle: "menu", options: [{ value: "kcal", label: t.t("nutrition.unit.kcal_long", "Calories (kcal)") }, { value: "kJ", label: t.t("nutrition.unit.kj_long", "Kilojoules (kJ)") }], onChange: patch({ energyUnit: "=event.value" }) }),
        field({ kind: "picker", bind: "waterUnit", label: t.t("nutrition.settings.water", "Water"), pickerStyle: "menu", options: [{ value: "ml", label: t.t("nutrition.unit.ml_long", "Millilitres") }, { value: "oz", label: t.t("nutrition.unit.oz_long", "Fluid ounces") }], onChange: patch({ waterUnit: "=event.value" }) }),
      ],
      { header: t.t("nutrition.settings.units", "Units") },
    ),
    section(
      [
        row({ title: t.t("nutrition.activity.title", "Activity"), subtitle: t.t("nutrition.settings.activity.sub", "Energy burned, steps and workouts, from Apple Health"), icon: "heart", iconColor: "pink", accessory: "chevron", onTap: act.navigate("/api/ui/activity") }),
        row({ title: t.t("nutrition.settings.meals", "Meals"), subtitle: s.meals.map((m) => mealLabel(t, m)).join(", "), icon: "fork", iconColor: "orange", accessory: "chevron", onTap: act.navigate("/api/ui/meals/edit", "sheet") }),
        field({
          kind: "picker",
          bind: "addBack",
          label: t.t("nutrition.settings.add_back", "Exercise on your target"),
          pickerStyle: "menu",
          options: [{ value: "none", label: t.t("nutrition.add_back.none", "Not added") }, { value: "half", label: t.t("nutrition.add_back.half", "Half added") }, { value: "all", label: t.t("nutrition.add_back.all", "All added") }],
          onChange: patch({ exerciseAddBack: "=event.value" }),
        }),
        field({ kind: "stepper", bind: "fastHours", label: fill(t.t("nutrition.settings.fast", "Fasting goal: {h} h", holes("h")), { h: "formatNumber(state.fastHours)" }), min: 10, max: 48, step: 1, onChange: patch({ fastHours: "=event.value" }) }),
        field({
          kind: "picker",
          bind: "checkinDay",
          label: t.t("nutrition.settings.checkin", "Check-in day"),
          pickerStyle: "menu",
          options: [1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: d, label: t.date(Date.UTC(2024, 0, 7 + d), { weekday: "long", timeZone: "UTC" }) })),
          onChange: patch({ checkinDay: "=event.value" }),
        }),
      ],
      { header: t.t("nutrition.settings.diary", "Diary"), footer: t.t("nutrition.settings.add_back.footer", "With the coach, leave exercise out: what you burn is already in what it learns. With Apple Health, only what you burn above your usual day is added.") },
    ),
    section(
      [
        row({ title: t.t("nutrition.settings.export_diary", "Export the diary (CSV)"), icon: "download", iconColor: "blue", onTap: act.download({ path: "/api/export/diary.csv", filename: "nutrition-diary.csv", mode: "save" }) }),
        row({ title: t.t("nutrition.settings.export_weights", "Export weights (CSV)"), icon: "download", iconColor: "indigo", onTap: act.download({ path: "/api/export/weights.csv", filename: "nutrition-weights.csv", mode: "save" }) }),
      ],
      { header: t.t("nutrition.settings.data", "Your data"), footer: t.t("nutrition.settings.data.footer", "Everything is in your own Nutrition folder on your server, in one SQLite file, with your photos beside it.") },
    ),
    section(
      [
        row({ title: t.t("nutrition.settings.ai", "Log with an AI app"), subtitle: t.t("nutrition.settings.ai.sub", "A photo of a plate, a label, or a sentence"), icon: "message", iconColor: "purple", accessory: "chevron", onTap: act.navigate("/api/ui/ai", "sheet") }),
      ],
      {},
    ),
    section(
      [
        row({ title: t.t("nutrition.settings.usda", "USDA FoodData Central"), value: t.t("nutrition.settings.foods_count", "{n, plural, one {# food} other {# foods}}", { n: counts.catalog }), icon: "leaf", iconColor: "green" }),
        row({ title: t.t("nutrition.settings.off", "Open Food Facts"), subtitle: offOn ? t.t("nutrition.settings.off.on", "Barcodes and packaged foods, asked when you scan or search it") : t.t("nutrition.settings.off.off", "Turned off on this server"), value: t.t("nutrition.settings.foods_count", "{n, plural, one {# food} other {# foods}}", { n: counts.products }), icon: "globe", iconColor: "teal", onTap: act.open("https://world.openfoodfacts.org") }),
      ],
      { header: t.t("nutrition.settings.sources", "Food data"), footer: t.t("nutrition.settings.sources.footer", "USDA data is public domain. Open Food Facts is made by its contributors and shared under the Open Database License.") },
    ),
  ]);
}

export function settingsState(s: Settings) {
  return { weightUnit: s.units.weight, heightUnit: s.units.height, energyUnit: s.units.energy, waterUnit: s.units.water, addBack: s.exerciseAddBack, fastHours: s.fastHours, checkinDay: s.checkinDay };
}

export function mealsEditScreen(t: Translator, s: Settings): ScreenDocument {
  const slots = [...s.meals.map((m) => ({ id: m.id, name: mealLabel(t, m) })), ...Array.from({ length: Math.max(0, 6 - s.meals.length) }, (_, i) => ({ id: `meal-${s.meals.length + i + 1}`, name: "" }))].slice(0, 8);
  return screen({
    title: t.t("nutrition.settings.meals", "Meals"),
    body: form(
      "meals",
      [section(slots.map((m, i) => field({ kind: "text", name: `m${i}`, label: t.t("nutrition.meals.slot", "Meal {n}", { n: i + 1 }), value: m.name, maxLength: 40 })), { footer: t.t("nutrition.meals.footer", "Rename them, add up to six, or clear a name to remove that meal. What's logged in a removed meal shows in the last one.") })],
      {
        submit: {
          label: t.t("nutrition.save", "Save"),
          action: act.http({ method: "PATCH", path: "/api/settings", body: { meals: `=filter([${slots.map((m, i) => `{id: ${lit(m.id)}, name: trim(coalesce(form.m${i}, ''))}`).join(", ")}], m => m.name != '')` }, then: [act.haptic("success"), act.back()], catch: failed(t) }),
        },
      },
    ),
  });
}

/** How to connect an AI app: what to say, and what it can do. */
export function aiScreen(t: Translator): ScreenDocument {
  return screen({
    title: t.t("nutrition.settings.ai", "Log with an AI app"),
    body: list([
      section(
        [
          text(t.t("nutrition.ai.text", "Nutrition has tools for AI apps, through OwnWing's MCP gateway: connect your AI app to OwnWing once, then talk to it."), { style: "body" }),
          text(t.t("nutrition.ai.connect", "In Claude or another app that speaks MCP, add OwnWing's MCP address (OwnWing › Settings › AI apps), sign in, and allow Nutrition."), { style: "footnote", color: "ink2" }),
        ],
        { header: t.t("nutrition.ai.how", "How") },
      ),
      section(
        [
          row({ title: t.t("nutrition.ai.ex1", "“Log this” with a photo of your plate"), icon: "camera", iconColor: "pink" }),
          row({ title: t.t("nutrition.ai.ex2", "“Two eggs, a toast with butter and a coffee with milk for breakfast”"), icon: "message", iconColor: "purple" }),
          row({ title: t.t("nutrition.ai.ex3", "“Add this product” with a photo of its nutrition label"), icon: "doc", iconColor: "blue" }),
          row({ title: t.t("nutrition.ai.ex4", "“What should I eat tonight to hit my protein?”"), icon: "lightbulb", iconColor: "yellow" }),
          row({ title: t.t("nutrition.ai.ex5", "“How did my week go? Am I on pace?”"), icon: "chartLine", iconColor: "indigo" }),
        ],
        { header: t.t("nutrition.ai.examples", "Things to say"), footer: t.t("nutrition.ai.footer", "What an AI app logs is marked as its estimate: tap it in the diary to correct it. Your diary stays on your server; the app sees what it reads through the tools you allow.") },
      ),
    ]),
  });
}

export { grid };
