import { act, button, chart, expr, hstack, list, menuButton, repeat, row, section, spacer, text, timer, vstack, when, type Action, type Block } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import type { Settings } from "../service.js";
import { MACRO_COLOR, WIDE, amountText, bar, card, cardHeader, dayWords, energy, energyText, failed, fill, gramsText, holes, iconButton, lit, macroTile, mealLabel, split, stat, wideColumn, type U } from "./kit.js";
import { dayPlan } from "./meals.js";

/**
 * The Diary: one day at a time. The day bar, what's left (eaten, burned, the target, the macros), a fast that is
 * going, then each meal with its foods (tap to change, swipe to delete, the meal's menu to copy or save it), water,
 * exercise, the weigh-in and the day's note. Every write refreshes the day (`d`) and, through the events, every
 * other open screen.
 */

export const D = "data.d";
const dayPath = "state.day";

/** The day's data source, in the person's zone. */
export const daySource = { url: "='/api/day?day=' + state.day + '&tz=' + urlEncode(coalesce(env.timeZone, 'UTC'))", on: ["changed"] };

const post = (path: string, body: Record<string, unknown>, t: Translator, more: Action[] = []): Action =>
  act.http({ method: "POST", path, body: body as never, refresh: ["d"], catch: failed(t), ...(more.length ? { then: more } : {}) });

function dayBar(t: Translator): Block {
  return hstack(
    [
      iconButton("chevronStart", t.t("nutrition.day.previous", "Previous day"), act.set("day", `=addDays(${dayPath}, -1)`), { shortcut: "alt+left" }),
      vstack(
        [
          text(`=${dayWords(t, dayPath)}`, { style: "headline", lines: 1 }),
          text(`=formatDate(${dayPath}, 'dateLong')`, { style: "caption", color: "ink2", lines: 1, if: `=${dayPath} == today() or ${dayPath} == addDays(today(), -1)` }),
        ],
        { spacing: "xxs", align: "center", grow: 1 },
      ),
      iconButton("chevronEnd", t.t("nutrition.day.next", "Next day"), act.set("day", `=addDays(${dayPath}, 1)`), { shortcut: "alt+right" }),
    ],
    { spacing: "sm", padding: { vertical: "xs" } },
  );
}

/** The week around the day: seven chips, the day picked filled; tap one to go to it. */
function weekStrip(): Block {
  const d = "addDays(startOfWeek(state.day), i)";
  return hstack(
    [
      repeat({
        items: expr("range(7)"),
        key: expr("i"),
        as: "i",
        template: vstack(
          [
            text(`=formatDate(${d}, 'weekdayNarrow')`, { style: "caption2", color: `=if(${d} == state.day, 'accent', 'ink3')`, align: "center" }),
            {
              type: "zstack",
              align: "center",
              width: 36,
              height: 36,
              background: `=if(${d} == state.day, 'accent', 'clear')`,
              cornerRadius: "pill",
              children: [text(`=formatNumber(day(${d}))`, { style: "subheadline", weight: `=if(${d} == state.day or ${d} == today(), 'semibold', 'regular')`, color: `=if(${d} == state.day, '#FFFFFF', if(${d} == today(), 'accent', 'ink'))`, align: "center", monospacedDigits: true })],
            } as Block,
          ],
          { spacing: "xxs", align: "center", grow: 1, a11y: { label: `=formatDate(${d}, 'dateLong')`, role: "button" }, onTap: act.set("day", `=${d}`) },
        ),
      }),
    ],
    { spacing: "xxs", width: "fill" },
  );
}

/** Eaten, the ring of what's left, burned; then the macros. */
function summary(t: Translator, u: U): Block {
  const target = `(${D}.targets.kcal + ${D}.exercise.addedBack)`;
  const over = `${D}.remaining < 0`;
  return card(
    [
      hstack(
        [
          stat(t.t("nutrition.summary.eaten", "Eaten"), `=${energyText(u, `${D}.eaten.kcal`)}`),
          chart({
            kind: "gauge",
            arc: 270,
            value: `=min(${D}.eaten.kcal, ${target})`,
            min: 0,
            max: `=max(1, ${target})`,
            color: `=if(${over}, 'danger', 'accent')`,
            lineWidth: 14,
            width: 168,
            centerText: `=${energyText(u, `abs(${D}.remaining)`)}`,
            label: `=if(${over}, ${lit(t.t("nutrition.summary.over", "{unit} over", { unit: u.eu }))}, ${lit(t.t("nutrition.summary.left", "{unit} left", { unit: u.eu }))})`,
            height: 168,
            a11y: { label: fill(t.t("nutrition.summary.a11y", "{eaten} of {target} {unit} eaten", { ...holes("eaten", "target"), unit: u.eu }), { eaten: energyText(u, `${D}.eaten.kcal`), target: energyText(u, target) }) },
          }),
          stat(t.t("nutrition.summary.burned", "Burned"), `=${energyText(u, `${D}.exercise.kcal`)}`),
        ],
        { spacing: "md", align: "center" },
      ),
      text(fill(t.t("nutrition.summary.target", "Target {target} {unit}", { ...holes("target"), unit: u.eu }), { target: energyText(u, `${D}.targets.kcal`) }), { style: "footnote", color: "ink2", align: "center", width: "fill" }),
      {
        type: "grid",
        columns: "adaptive",
        minColumnWidth: 130,
        spacing: "lg",
        rowSpacing: "md",
        children: [
          macroTile(t.t("nutrition.nutrient.protein", "Protein"), MACRO_COLOR.protein, `${D}.eaten.protein`, `${D}.targets.protein`, t.t("nutrition.unit.g", "g")),
          macroTile(t.t("nutrition.nutrient.carbs", "Carbs"), MACRO_COLOR.carbs, `${D}.eaten.carbs`, `${D}.targets.carbs`, t.t("nutrition.unit.g", "g")),
          macroTile(t.t("nutrition.nutrient.fat", "Fat"), MACRO_COLOR.fat, `${D}.eaten.fat`, `${D}.targets.fat`, t.t("nutrition.unit.g", "g")),
          macroTile(t.t("nutrition.nutrient.fiber", "Fiber"), MACRO_COLOR.fiber, `${D}.eaten.fiber`, `${D}.targets.fiber`, t.t("nutrition.unit.g", "g")),
        ],
      } as Block,
    ],
    { onTap: act.navigate(`='/api/ui/nutrients?day=' + ${dayPath}`), a11y: { role: "button", label: t.t("nutrition.summary.title", "Today's numbers"), hint: t.t("nutrition.summary.hint", "Opens every nutrient") } },
  );
}

/** A fast that is going: its ring, when it ends, End. */
function fastCard(t: Translator): Block {
  const F = `${D}.fast`;
  return when(
    `=${F} != null`,
    card([
      hstack(
        [
          timer({
            since: `=${F}.startedAt`,
            format: "hm",
            size: 13,
            weight: "semibold",
            width: 64,
            height: 64,
            ring: { total: `=${F}.targetHours * 3600000`, width: 6, color: "teal", track: "surface3", show: "elapsed" },
            a11y: { label: t.t("nutrition.fast.elapsed", "Time fasting") },
            fallback: text(`=formatDuration(durationSince(${F}.startedAt), 'hm')`, { style: "headline" }),
          }),
          vstack(
            [
              text(t.t("nutrition.fast.title", "Fasting"), { style: "headline" }),
              text(fill(t.t("nutrition.fast.goal", "{hours} h goal · ends {time}", holes("hours", "time")), { hours: `formatNumber(${F}.targetHours)`, time: `formatDate(toLocal(${F}.endsAt), 'time')` }), { style: "footnote", color: "ink2" }),
            ],
            { spacing: "xxs", align: "start", grow: 1 },
          ),
          button(t.t("nutrition.fast.end", "End fast"), act.confirm({ title: t.t("nutrition.fast.end.confirm", "End this fast?"), confirm: t.t("nutrition.fast.end", "End fast"), then: post("/api/fast/end", {}, t, [act.haptic("success")]) }), { style: "secondary", size: "small" }),
        ],
        { spacing: "md", align: "center" },
      ),
    ]),
  );
}

/** The seven days ending on this one: a bar a day, green within the target, orange over it. */
function weekCard(t: Translator, u: U, props: Record<string, unknown> = {}): Block {
  const W = `coalesce(${D}.week, [])`;
  const logged = `filter(${W}, x => x.kcal != null)`;
  const avg = `if(isEmpty(${logged}), null, sum(map(${logged}, x => x.kcal)) / len(${logged}))`;
  const within = lit(t.t("nutrition.week.within", "Up to the target"));
  const over = lit(t.t("nutrition.week.over", "Over target"));
  return card(
    [
      cardHeader(
        t.t("nutrition.week.title", "Last 7 days"),
        fill(t.t("nutrition.week.target", "Target {target} {unit} a day", { ...holes("target"), unit: u.eu }), { target: energyText(u, `${D}.targets.kcal`) }),
        vstack([text(`=if(${avg} == null, '—', ${energyText(u, avg)})`, { style: "title3", weight: "bold", monospacedDigits: true }), text(t.t("nutrition.week.average", "a day on average"), { style: "caption", color: "ink2" })], { spacing: "xxs", align: "end" }),
      ),
      chart({
        kind: "bar",
        data: `=flatten(map(${W}, x => [{day: x.day, v: ${energy(u, "min(coalesce(x.kcal, 0), x.target)")}, s: ${within}}, {day: x.day, v: ${energy(u, "max(0, coalesce(x.kcal, 0) - x.target)")}, s: ${over}}]))`,
        x: "=formatDate(item.day, 'weekdayShort')",
        y: "=item.v",
        series: "=item.s",
        stacked: true,
        colors: ["accent", "orange"],
        height: 150,
        a11y: { label: t.t("nutrition.week.chart", "Calories eaten each of the last seven days") },
      }),
    ],
    { if: `=${D} != null`, onTap: act.set("tab", "progress"), a11y: { role: "button", hint: t.t("nutrition.week.hint", "Opens Progress") }, ...props },
  );
}

/** One meal: its foods, Add food, and its menu. */
function mealSection(t: Translator, u: U, m: Settings["meals"][number]): Block {
  const M = `find(${D}.meals, x => x.id == ${lit(m.id)})`;
  const name = mealLabel(t, m);
  const addPath = `='/api/ui/add?meal=${m.id}&day=' + ${dayPath}`;
  const entryRow = row({
    title: "=e.name",
    subtitle: `=${amountText("e.amount", "e.unit.label")} + if(e.brand != null, ' · ' + e.brand, '')`,
    value: `=${energyText(u, "e.kcal")}`,
    image: "=e.photo",
    onTap: act.navigate("='/api/ui/entry/' + e.id", "sheet"),
    swipe: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/entries/' + e.id", refresh: ["d"], then: act.haptic("light"), catch: failed(t) }) }],
    leadingSwipe: [
      {
        label: t.t("nutrition.copy_to_today", "Copy to today"),
        icon: "copy",
        tint: "accent",
        if: `=${dayPath} != today()`,
        action: post("/api/copy", { entryIds: ["=e.id"], to: { day: "=today()" } }, t, [act.toast(t.t("nutrition.copied_today", "Copied to today"), "success")]),
      },
    ],
    menu: [
      { label: t.t("nutrition.edit", "Edit"), icon: "edit", action: act.navigate("='/api/ui/entry/' + e.id", "sheet") },
      { label: t.t("nutrition.copy_to_today", "Copy to today"), icon: "copy", if: `=${dayPath} != today()`, action: post("/api/copy", { entryIds: ["=e.id"], to: { day: "=today()" } }, t) },
      { label: t.t("nutrition.add_again", "Add again"), icon: "add", action: post("/api/copy", { entryIds: ["=e.id"], to: { day: `=${dayPath}` } }, t) },
      { divider: true },
      { label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/entries/' + e.id", refresh: ["d"], catch: failed(t) }) },
    ],
  });
  const more = menuButton({
    label: fill(t.t("nutrition.meal.menu", "More for {meal}", holes("meal")), { meal: lit(name) }),
    icon: "more",
    iconOnly: true,
    style: "plain",
    items: [
      { label: t.t("nutrition.quick_add", "Quick add"), icon: "bolt", action: act.navigate(`='/api/ui/quick?meal=${m.id}&day=' + ${dayPath}`, "sheet") },
      { label: t.t("nutrition.scan", "Scan a barcode"), icon: "camera", action: act.navigate(`='/api/ui/barcode?meal=${m.id}&day=' + ${dayPath}`, "sheet") },
      { label: t.t("nutrition.saved_meals", "Saved meals"), icon: "bookmark", action: act.navigate(`='/api/ui/add?tab=meals&meal=${m.id}&day=' + ${dayPath}`) },
      { divider: true },
      { label: t.t("nutrition.meal.copy_yesterday", "Copy from the day before"), icon: "copy", action: post("/api/copy", { from: { day: `=addDays(${dayPath}, -1)`, meal: m.id }, to: { day: `=${dayPath}`, meal: m.id } }, t) },
      { label: t.t("nutrition.meal.copy_today", "Copy to today"), icon: "copy", if: `=${dayPath} != today() and not isEmpty(${M}.entries)`, action: post("/api/copy", { from: { day: `=${dayPath}`, meal: m.id }, to: { day: "=today()", meal: m.id } }, t, [act.toast(t.t("nutrition.copied_today", "Copied to today"), "success")]) },
      { label: t.t("nutrition.meal.save", "Save as a meal"), icon: "bookmark", if: `=not isEmpty(${M}.entries)`, action: act.navigate(`='/api/ui/meals/save?meal=${m.id}&day=' + ${dayPath}`, "sheet") },
      { label: t.t("nutrition.meal.clear", "Clear this meal"), icon: "trash", role: "destructive", if: `=not isEmpty(${M}.entries)`, action: act.confirm({ title: fill(t.t("nutrition.meal.clear.confirm", "Delete everything in {meal}?", holes("meal")), { meal: lit(name) }), confirm: t.t("nutrition.delete", "Delete"), role: "destructive", then: post("/api/entries/delete", { ids: `=map(${M}.entries, x => x.id)` }, t) }) },
    ],
  });
  return section(
    [
      repeat({ items: expr(`coalesce(${M}.entries, [])`), key: expr("e.id"), as: "e", template: entryRow }),
      row({ title: t.t("nutrition.add_food", "Add food"), icon: "addCircle", iconColor: "accent", onTap: act.navigate(addPath), trailing: more }),
    ],
    {
      header: `=${lit(name)} + if(coalesce(${M}.kcal, 0) > 0, '  ·  ' + ${energyText(u, `${M}.kcal`)} + ' ' + ${lit(u.eu)}, '')`,
      footer: `=if(isEmpty(${M}.entries), null, ${fill(t.t("nutrition.meal.macros", "Protein {p} g · Carbs {c} g · Fat {f} g", holes("p", "c", "f")), { p: gramsText(`${M}.protein`), c: gramsText(`${M}.carbs`), f: gramsText(`${M}.fat`) }).slice(1)})`,
    },
  );
}

function waterCard(t: Translator, u: U): Block {
  const W = `${D}.water`;
  const amount = (ml: string) => `formatNumber(round((${ml}) * ${u.vf}, ${u.vf === 1 ? 0 : 1}))`;
  return card(
    [
      hstack(
        [
          vstack(
            [
              text(t.t("nutrition.water", "Water"), { style: "headline" }),
              text(fill(t.t("nutrition.water.of", "{amount} of {goal} {unit}", { ...holes("amount", "goal"), unit: u.vu }), { amount: amount(`${W}.ml`), goal: amount(`${W}.goal`) }), { style: "footnote", color: "ink2", monospacedDigits: true }),
            ],
            { spacing: "xxs", align: "start", grow: 1 },
          ),
          button(t.t("nutrition.water.less", "Less water"), post("/api/water", { day: `=${dayPath}`, ml: -u.vstep }, t), { icon: "remove", iconOnly: true, style: "secondary", disabled: `=${W}.ml <= 0` }),
          button(fill(t.t("nutrition.water.add", "+{amount} {unit}", { ...holes("amount"), unit: u.vu }), { amount: amount(String(u.vstep)) }), post("/api/water", { day: `=${dayPath}`, ml: u.vstep }, t, [act.haptic("light")]), { icon: "drop", style: "primary", size: "small" }),
        ],
        { spacing: "sm", align: "center" },
      ),
      bar(`${W}.ml`, `${W}.goal`, "cyan", 8),
    ],
    { if: `=${D} != null` },
  );
}

function exerciseSection(t: Translator, u: U): Block {
  const H = `${D}.exercise.health`;
  return section(
    [
      // what the phone sent: the whole day's moving energy, then its workouts (already in it)
      row({
        title: t.t("nutrition.activity.active_energy", "Active energy"),
        subtitle: `=if(${H}.steps != null, ${fill(t.t("nutrition.activity.steps", "{n} steps", holes("n")), { n: `formatNumber(${H}.steps)` }).slice(1)}, null)`,
        value: `=${energyText(u, `coalesce(${H}.activeKcal, 0)`)} + ' ' + ${lit(u.eu)}`,
        icon: "flame",
        iconColor: "red",
        accessory: "chevron",
        if: `=${H} != null`,
        onTap: act.navigate("/api/ui/activity"),
      }),
      repeat({
        items: expr(`coalesce(${H}.workouts, [])`),
        key: expr("w.id"),
        as: "w",
        template: row({ title: "=w.name", subtitle: "=formatNumber(w.minutes) + ' min'", value: `=if(w.kcal != null, ${energyText(u, "w.kcal")} + ' ' + ${lit(u.eu)}, '')`, icon: "heart", iconColor: "pink" }),
      }),
      repeat({
        items: expr(`coalesce(${D}.exercise.items, [])`),
        key: expr("x.id"),
        as: "x",
        template: row({
          title: "=x.name",
          subtitle: `=if(x.minutes != null, formatNumber(x.minutes) + ' min', null)`,
          value: `=${energyText(u, "x.kcal")} + ' ' + ${lit(u.eu)}`,
          icon: "dumbbell",
          iconColor: "orange",
          swipe: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/exercise/' + x.id", refresh: ["d"], catch: failed(t) }) }],
          menu: [{ label: t.t("nutrition.delete", "Delete"), icon: "trash", role: "destructive", action: act.http({ method: "DELETE", path: "='/api/exercise/' + x.id", refresh: ["d"], catch: failed(t) }) }],
        }),
      }),
      row({ title: t.t("nutrition.exercise.add", "Add exercise"), icon: "addCircle", iconColor: "orange", onTap: act.navigate(`='/api/ui/exercise/new?day=' + ${dayPath}`, "sheet") }),
    ],
    {
      header: t.t("nutrition.exercise", "Exercise"),
      footer: `=if(${D}.exercise.addedBack > 0, ${fill(t.t("nutrition.exercise.added_back", "{kcal} {unit} added back to today's target.", { ...holes("kcal"), unit: u.eu }), { kcal: energyText(u, `${D}.exercise.addedBack`) }).slice(1)}, null)`,
    },
  );
}

function daySection(t: Translator, u: U): Block {
  return section(
    [
      row({
        title: t.t("nutrition.weigh_in", "Weigh in"),
        icon: "chartLine",
        iconColor: "indigo",
        value: `=if(${D}.weight != null, ${weightText(u)} + ' ' + ${lit(u.wu)}, '')`,
        accessory: "chevron",
        onTap: act.navigate(`='/api/ui/weight/new?day=' + ${dayPath}`, "sheet"),
      }),
      row({
        title: t.t("nutrition.fast.start", "Start a fast"),
        icon: "hourglass",
        iconColor: "teal",
        if: `=${D}.fast == null and ${dayPath} == today()`,
        accessory: "chevron",
        onTap: act.navigate("/api/ui/fast/new", "sheet"),
      }),
      row({
        title: t.t("nutrition.note", "Note"),
        subtitle: `=${D}.note`,
        icon: "note",
        iconColor: "yellow",
        accessory: "chevron",
        onTap: act.navigate(`='/api/ui/day-note?day=' + ${dayPath}`, "sheet"),
      }),
      row({
        title: t.t("nutrition.day.complete", "Day complete"),
        subtitle: t.t("nutrition.day.complete.hint", "Everything you ate is logged"),
        icon: `=if(${D}.complete == true, 'checkCircle', 'circle')`,
        iconColor: `=if(${D}.complete == true, 'green', 'ink3')`,
        a11y: { role: "button", value: `=if(${D}.complete == true, ${lit(t.t("nutrition.on", "On"))}, ${lit(t.t("nutrition.off", "Off"))})` },
        onTap: [act.http({ method: "PUT", path: `='/api/days/' + ${dayPath}`, body: { complete: `=not (${D}.complete == true)` }, refresh: ["d"], catch: failed(t) }), act.haptic("selection")],
      }),
    ],
    { header: t.t("nutrition.day", "The day"), footer: t.t("nutrition.day.complete.footer", "The coach learns from complete days only: mark a day incomplete when you didn't log all of it.") },
  );
}

const weightText = (u: U) => `formatNumber(round(${D}.weight.kg * ${u.wf}, 1), {maxDecimals: 1})`;

/** A first-run card, until the goal is set. */
function setupCard(t: Translator, s: Settings): Block | null {
  if (s.onboarded) return null;
  return card(
    [
      text(t.t("nutrition.setup.card.title", "Set your goal"), { style: "headline" }),
      text(t.t("nutrition.setup.card.text", "A few questions about you and what you want, and Nutrition works out your calories and macros. You can change them any time."), { style: "subheadline", color: "ink2" }),
      button(t.t("nutrition.setup.card.button", "Get started"), act.navigate("/api/ui/setup", "sheet"), { style: "primary" }),
    ],
    { background: "accentSoft" },
  );
}

export function diaryTab(t: Translator, s: Settings, u: U): Block {
  const setup = setupCard(t, s);
  // wide: the day and its numbers on one side, the meals on the other; a phone: the numbers, then the meals
  return {
    type: "scroll",
    onRefresh: act.refresh(["d"]),
    children: [
      wideColumn([
        split(
          [
            vstack([dayBar(t), weekStrip()], { spacing: "sm", align: "stretch" }),
            ...(setup ? [setup] : []),
            when(`=${D} == null`, { type: "progress", style: "spinner", label: t.t("nutrition.loading", "Loading") } as Block, vstack([summary(t, u), fastCard(t)], { spacing: "lg", align: "stretch" })),
            dayPlan(t, s, u, D, dayPath),
            waterCard(t, u),
            weekCard(t, u, { if: `=${D} != null and ${WIDE}` }),
          ],
          [
            list([...s.meals.map((m) => mealSection(t, u, m))], { style: "insetGrouped" }),
            list([exerciseSection(t, u), daySection(t, u)], { style: "insetGrouped" }),
          ],
        ),
        spacer({ height: 24 }),
      ]),
    ],
  } as Block;
}
