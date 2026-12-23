import { act, screen, tabs, type ScreenDocument } from "@ownwing/sdk/ui";
import type { Translator } from "@ownwing/sdk/i18n";
import type { Settings } from "../service.js";
import { D, daySource, diaryTab } from "./diary.js";
import { nutrientsBody, nutrientsSource, planState, planTab, progressTab, settingsState, settingsTab } from "./insights.js";
import { lit, unitsOf } from "./kit.js";
import { mealsSource, mealsState, mealsTab } from "./recipes.js";

/**
 * The first screen (manifest `ui.entry`): six places, the sidebar's on the web, the tab bar on the phones (four and
 * More). Each place reads its own source only while it is open.
 */

export const TABS = ["diary", "meals", "progress", "plan", "nutrients", "settings"] as const;
export type Tab = (typeof TABS)[number];

export function homeScreen(t: Translator, s: Settings, tab: Tab, extra: { counts: { catalog: number; products: number }; offOn: boolean }): ScreenDocument {
  const u = unitsOf(t, s);
  const names: Record<Tab, string> = {
    diary: t.t("nutrition.tab.diary", "Diary"),
    meals: t.t("nutrition.tab.meals", "Meals"),
    progress: t.t("nutrition.tab.progress", "Progress"),
    nutrients: t.t("nutrition.tab.nutrients", "Nutrients"),
    plan: t.t("nutrition.tab.plan", "Plan"),
    settings: t.t("nutrition.tab.settings", "Settings"),
  };
  const title = `=${TABS.slice(1).reduceRight((rest, id) => `if(state.tab == '${id}', ${lit(names[id])}, ${rest})`, lit(names.diary))}`;
  const tz = "urlEncode(coalesce(env.timeZone, 'UTC'))";
  const only = (tabId: Tab, url: string) => `=if(state.tab == '${tabId}', ${url}, null)`;
  return screen({
    title,
    largeTitle: true,
    state: { tab, day: "=today()", range: "30", span: "day", ...mealsState, ...planState(s, u), ...settingsState(s) },
    persist: { tab: "screen", range: "app", span: "app" },
    data: {
      d: { ...daySource, url: only("diary", `'/api/day?day=' + state.day + '&tz=' + ${tz}`) },
      g: { ...mealsSource, url: only("meals", `'${mealsSource.url}'`) },
      h: { url: only("progress", `'/api/history?days=' + state.range + '&tz=' + ${tz}`), on: ["changed"] },
      b: { url: only("progress", `'/api/body?tz=' + ${tz}`), on: ["changed"] },
      n: { ...nutrientsSource, url: only("nutrients", nutrientsSource.url.slice(1)) },
      p: { url: only("plan", `'/api/plan?tz=' + ${tz}`), on: ["changed"] },
    },
    events: { url: "/api/ui/events" },
    toolbar: [
      { id: "add", label: t.t("nutrition.add_food", "Add food"), icon: "add", placement: "primary", if: "=state.tab == 'diary'", action: act.navigate("='/api/ui/add?meal=auto&day=' + state.day"), shortcut: "mod+k" },
      { id: "scan", label: t.t("nutrition.scan", "Scan a barcode"), icon: "camera", if: "=state.tab == 'diary'", action: act.navigate("='/api/ui/barcode?meal=auto&day=' + state.day", "sheet") },
      { id: "weigh", label: t.t("nutrition.weigh_in", "Weigh in"), icon: "add", placement: "primary", if: "=state.tab == 'progress'", action: act.navigate("='/api/ui/weight/new?day=' + today()", "sheet") },
    ],
    shortcuts: [
      { keys: "alt+t", label: t.t("nutrition.day.today", "Today"), action: act.set("day", "=today()"), if: "=state.tab == 'diary'" },
      { keys: "alt+q", label: t.t("nutrition.quick_add", "Quick add"), action: act.navigate("='/api/ui/quick?meal=auto&day=' + state.day", "sheet") },
      { keys: "alt+w", label: t.t("nutrition.weigh_in", "Weigh in"), action: act.navigate("='/api/ui/weight/new?day=' + today()", "sheet") },
    ],
    body: tabs({
      bind: "tab",
      tabs: [
        { id: "diary", label: names.diary, icon: "book", body: diaryTab(t, s, u) },
        { id: "meals", label: names.meals, icon: "fork", body: mealsTab(t, u) },
        { id: "progress", label: names.progress, icon: "chartLine", body: progressTab(t, s, u) },
        { id: "plan", label: names.plan, icon: "target", body: planTab(t, s, u) },
        { id: "nutrients", label: names.nutrients, icon: "leaf", body: nutrientsBody(t, u) },
        { id: "settings", label: names.settings, icon: "settings", body: settingsTab(t, s, u, extra.counts, extra.offOn) },
      ],
    }),
  });
}

export { D };
