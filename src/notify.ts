import type { Translator } from "@ownwing/sdk/i18n";
import type { Notification } from "@ownwing/sdk/notify";

/**
 * What Nutrition tells OwnWing's notifications (packages/contracts/notifications/README.md; the manifest's
 * `notifications.kinds`): `fast.done` when a fast reaches its goal, in the person's language, with the same words as
 * the live activity's alert (src/live.ts). One row that comes back unread (`key`); tapping it opens the diary.
 */
export const FAST_DONE = "fast.done";

export function fastDone(t: Translator, hours: number): Notification {
  return {
    kind: FAST_DONE,
    title: t.t("nutrition.alert.fast_done", "Fast complete"),
    body: t.t("nutrition.alert.fast_done.body", "You reached your {hours} h goal. Break it when you're ready.", { hours }),
    url: "/",
    key: "fast",
  };
}
