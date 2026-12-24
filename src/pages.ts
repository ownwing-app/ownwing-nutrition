import type { Translator } from "@ownwing/sdk/i18n";
import { MOMENT } from "./moment.js";

/**
 * The one page Nutrition draws itself: OwnWing's error page, for what goes wrong before anyone is signed in
 * (a refused sign-in, no access). Everything after sign-in is Nutrition's screens (src/screens.ts), drawn by
 * the web renderer the SDK serves (`@ownwing/sdk/ui/host`), so Nutrition has no front-end code. The look is
 * OwnWing's quiet page (`ownwing-design`, brand-moments.md): a bird on the blue floor, a title, one sentence, one button.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Why the page is here, which says the bird on it: the page being mended, the plug out, the sand run through, Luna at the gate. */
const BIRDS = { failed: MOMENT.failed, offline: MOMENT.offline, expired: MOMENT.expired, info: MOMENT.expired, locked: MOMENT.locked } as const;

export type Problem = {
  symbol: keyof typeof BIRDS;
  title: string;
  /** one sentence: what to do */
  text: string;
  /** the one button */
  action: string;
  href: string;
};

/** Something went wrong (a sign-in refused, a role missing, a bad form): OwnWing's error page. */
export function problemPage(t: Translator, p: Problem) {
  return `<!doctype html><html lang="${t.lang}" dir="${t.dir}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>${esc(p.title)} · Nutrition</title>
<link rel="icon" href="/icon.svg"><style>${MOMENT.css}</style></head><body><main class="ow-moment"><div class="ow-sky"><span class="ow-logo">${MOMENT.logo}</span>${BIRDS[p.symbol]}</div>
<div class="ow-column"><h1 class="ow-title">${esc(p.title)}</h1><p class="ow-text">${esc(p.text)}</p><a class="ow-btn" href="${esc(p.href)}">${esc(p.action)}</a></div></main></body></html>`;
}
