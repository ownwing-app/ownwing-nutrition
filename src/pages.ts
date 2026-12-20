import type { Translator } from "@ownwing/sdk/i18n";

/**
 * The one page Nutrition draws itself: OwnWing's error page, for what goes wrong before anyone is signed in
 * (a refused sign-in, no access). Everything after sign-in is Nutrition's screens (src/screens.ts), drawn by
 * the web renderer the SDK serves (`@ownwing/sdk/ui/host`), so Nutrition has no front-end code. The look is
 * OwnWing's "brand moment" (`ownwing-design`): a symbol in a soft circle, a title, one sentence, one button.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** OwnWing's tokens, light then dark, as the browser's setting says. */
const DARK = "--accent:#3D8BFF;--bg:#000000;--canvas:#000000;--card:#1C1C1E;--card-2:#2C2C2E;--label:#FFFFFF;--label-2:rgb(235 235 245/.6);--label-3:rgb(235 235 245/.3);--separator:rgb(84 84 88/.65);--danger:#FF453A;--shadow:0 12px 32px -8px rgb(0 0 0/.7);color-scheme:dark;";
const CSS = `
:root { --accent:#1068F0; --bg:#F2F2F7; --canvas:#E5E5EA; --card:#FFFFFF; --card-2:#F2F2F7; --label:#000000; --label-2:rgb(60 60 67/.6); --label-3:rgb(60 60 67/.3); --separator:rgb(60 60 67/.29); --danger:#FF3B30; --tint:#317D3F; --shadow:0 12px 32px -8px rgb(0 0 0/.18); color-scheme:light; }
:root[data-theme=dark] { ${DARK} }
@media (prefers-color-scheme: dark) { :root[data-theme=system] { ${DARK} } }
* { box-sizing:border-box; }
html { background:var(--bg); }
body { margin:0; background:var(--bg); color:var(--label); font:16px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Inter", system-ui, sans-serif; -webkit-font-smoothing:antialiased; -webkit-text-size-adjust:100%; }
:focus-visible { outline:3px solid color-mix(in srgb, var(--accent) 45%, transparent); outline-offset:2px; }
/* the brand moment: an error, centred */
body.moment { min-height:100vh; min-height:100dvh; display:grid; place-items:center; background:var(--bg); }
.moment main { width:100%; max-width:432px; display:grid; justify-items:center; text-align:center; }
.moment .card { width:100%; background:var(--card); border-radius:12px; padding:32px 20px 20px; }
.symbol { width:64px; height:64px; margin:0 auto 16px; border-radius:50%; display:grid; place-items:center; background:var(--card-2); color:var(--label-2); }
.symbol svg { width:30px; height:30px; }
.symbol.danger { background:color-mix(in srgb, var(--danger) 14%, transparent); color:var(--danger); }
.moment h1 { margin:0; font-size:22px; line-height:28px; font-weight:600; letter-spacing:-.26px; }
.moment .card p { margin:8px 0 24px; font-size:15px; line-height:20px; color:var(--label-2); }
.btn { display:flex; align-items:center; justify-content:center; width:100%; height:50px; border-radius:12px; background:var(--accent); color:#FFFFFF; font-size:17px; font-weight:600; text-decoration:none; }
.btn:active { opacity:.75; }
.foot { margin:20px 0 0; display:inline-flex; align-items:center; gap:8px; font-size:13px; line-height:18px; color:var(--label-2); }
.foot img { width:18px; height:18px; }
`;

/** SF-style symbols for the soft circle: red only for a real failure, grey otherwise. */
const SYMBOLS = {
  failed: `<circle cx="15" cy="15" r="12"/><path d="M15 8.5v8"/><circle cx="15" cy="21.5" r=".6" fill="currentColor"/>`,
  expired: `<circle cx="15" cy="15" r="12"/><path d="M15 8.5V15l4.5 3"/>`,
  locked: `<rect x="7" y="13" width="16" height="12" rx="3"/><path d="M10.5 13V10a4.5 4.5 0 0 1 9 0v3"/>`,
  offline: `<path d="M9 22h12.5a5.5 5.5 0 0 0 .9-10.93A7.5 7.5 0 0 0 8.1 13.1 4.5 4.5 0 0 0 9 22Z"/><path d="M5 5l20 20"/>`,
  info: `<circle cx="15" cy="15" r="12"/><path d="M15 13.5v7"/><circle cx="15" cy="9.5" r=".6" fill="currentColor"/>`,
} as const;

export type Problem = {
  symbol: keyof typeof SYMBOLS;
  title: string;
  /** one sentence: what to do */
  text: string;
  /** the one button */
  action: string;
  href: string;
};

/** Something went wrong (a sign-in refused, a role missing, a bad form): OwnWing's error page. */
export function problemPage(t: Translator, p: Problem) {
  const tone = p.symbol === "failed" ? "symbol danger" : "symbol";
  return layout(
    t,
    "moment",
    `<main><section class="card"><div class="${tone}"><svg viewBox="0 0 30 30" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SYMBOLS[p.symbol]}</svg></div>
    <h1>${esc(p.title)}</h1><p>${esc(p.text)}</p><a class="btn" href="${esc(p.href)}">${esc(p.action)}</a></section>
    <p class="foot"><img src="/icon.svg" alt=""><span>${esc(t.t("nutrition.foot", "Nutrition · with OwnWing"))}</span></p></main>`,
    p.title,
  );
}

function layout(t: Translator, bodyClass: string, body: string, title?: string) {
  return `<!doctype html><html lang="${t.lang}" dir="${t.dir}" data-theme="system"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>${title ? `${esc(title)} · Nutrition` : "Nutrition"}</title>
<link rel="icon" href="/icon.svg"><style>${CSS}</style></head><body${bodyClass ? ` class="${bodyClass}"` : ""}>${body}</body></html>`;
}
