import type { Translator } from "@ownwing/sdk/i18n";
import { live, type LiveDocument } from "@ownwing/sdk/ui";

/**
 * The live document (manifest `ui.live`; packages/contracts/ui/README.md § 2.2): a fast that is going, shown outside
 * the app (the iPhone's Live Activity and Dynamic Island, Android's ongoing notification, the web's tab title), with
 * End as its one control, and the alert each device schedules for when the goal is reached. Plain data in the
 * person's language (no expressions); instants in epoch milliseconds.
 */

export type Fast = { id: string; startedAt: number; targetHours: number; endsAt: number } | null;

export function liveDocument(t: Translator, fast: Fast, now: number): LiveDocument {
  if (!fast) return live({ activity: null, alerts: [] });
  const total = fast.targetHours * 3_600_000;
  return live({
    activity: {
      id: `f${fast.startedAt.toString(36)}`,
      title: t.t("nutrition.fast.title", "Fasting"),
      subtitle: t.t("nutrition.fast.live_goal", "{hours} h goal", { hours: fast.targetHours }),
      icon: "hourglass",
      timer: { since: fast.startedAt, running: true, total },
      actions: [{ id: "end", label: t.t("nutrition.fast.end", "End fast"), icon: "stop", path: "/api/fast/end" }],
      open: "/api/ui/home",
    },
    alerts: fast.endsAt > now ? [{ id: `fast-${fast.endsAt.toString(36)}`, at: fast.endsAt, title: t.t("nutrition.alert.fast_done", "Fast complete"), body: t.t("nutrition.alert.fast_done.body", "You reached your {hours} h goal. Break it when you're ready.", { hours: fast.targetHours }), sound: true }] : [],
    ...(fast.endsAt > now ? { refreshAt: fast.endsAt } : {}),
  });
}
