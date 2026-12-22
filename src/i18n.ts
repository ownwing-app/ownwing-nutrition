import { negotiate, parseAcceptLanguage, speaksTags, translator, type Catalog, type Translator } from "@ownwing/sdk/i18n";
import manifest from "../ownwing-extension.json" with { type: "json" };

/**
 * Nutrition in the person's language (the ownwing-i18n skill). The English sits in the code,
 * `tr.t("nutrition.start", "Start")`; `tools/scripts/i18n/i18n` copies it into src/locales/en.json and writes one
 * catalog per language next to it, which esbuild bundles into dist/server.js.
 * Which language: OwnWing's `locale` claim (kept with the session, a `prefs` event changes it),
 * else the browser's Accept-Language, else English; only among those its manifest's `languages` says it has.
 */
export const languages: readonly string[] = (manifest as { languages?: string[] }).languages ?? [];
const speaks = speaksTags(languages);
const loaded = new Map<string, Catalog | null>();

async function catalog(code: string): Promise<Catalog | null> {
  if (code === "en") return null;
  if (!loaded.has(code)) {
    const c = await import(`./locales/${code}.json`).then((m: { default: Catalog }) => m.default, () => null);
    loaded.set(code, c);
  }
  return loaded.get(code) ?? null;
}

/** The translator for a request: the session's language if it has one, else the browser's. */
export async function translatorFor(locale: string | null | undefined, acceptLanguage: string | undefined): Promise<Translator> {
  const code = negotiate(locale, parseAcceptLanguage(acceptLanguage), speaks);
  return translator(code, await catalog(code));
}
