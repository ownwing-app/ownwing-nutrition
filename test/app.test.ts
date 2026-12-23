import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pkceChallenge } from "@ownwing/sdk";
import { testIssuer } from "@ownwing/sdk/testing";
import { evaluate, parseShortcut, validateDocument, validateLive, type Block, type LiveDocument, type ScreenDocument } from "@ownwing/sdk/ui";
import { createApp } from "../src/app.js";
import { configFromEnv } from "../src/config.js";
import { Catalog, type Food } from "../src/foods.js";
import { IDEAS } from "../src/ideas.js";

// A throwaway OwnWing: its key signs the tokens our fake token endpoint answers.
const id = testIssuer("https://ownwing.example.com");
const ORIGIN = "https://nutrition.example.com";
const SAM = { sub: "u_abcdefgh23", usr: "sam", name: "Sam", scope: "use", amr: ["passkey"] };
const ANA = { sub: "owner", usr: "ana", name: "Ana", scope: "use", amr: ["passkey"] };

let app: ReturnType<typeof createApp>;
let dirs: { data: string; users: string };
/** What the fake token endpoint will answer next: the person, and the sign-in it belongs to. */
let pending: { claims: Record<string, unknown>; nonce: string; challenge: string };

/** What Nutrition asked OwnWing's notifications (the fake's record), and what it answers. */
let notes: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
let notePerson = { locale: "en", on: true };
/** What Nutrition asked Open Food Facts (the fake's record). */
let offAsked: string[] = [];
const OFF_PRODUCT = readFileSync(new URL("./fixtures/off-hazelnut-spread.json", import.meta.url), "utf8");

/** OwnWing, faked: its token endpoint checks the code, the PKCE verifier and the client like the real one; its
 * internal notification routes record what they were sent (packages/contracts/notifications/README.md). */
const fakeFetch = (async (url: string, init: RequestInit = {}) => {
  if (url.startsWith("https://world.openfoodfacts.org/")) {
    offAsked.push(url);
    if (url.includes("/api/v2/product/3017620422003")) return new Response(OFF_PRODUCT, { headers: { "content-type": "application/json" } });
    if (url.includes("/cgi/search.pl")) return Response.json({ products: [JSON.parse(OFF_PRODUCT).product] });
    return Response.json({ status: 0 }, { status: 404 });
  }
  if (url.startsWith("http://id:3000/internal/notifications")) {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    notes.push({ url, method: init.method ?? "GET", body });
    const path = new URL(url).pathname;
    if (path === "/internal/notifications/person") return Response.json(notePerson);
    if (path === "/internal/notifications" && init.method === "POST") return Response.json({ id: "n_abcdefghijklmnop", kept: true }, { status: 201 });
    if (path === "/internal/notifications") return Response.json({ items: [], unread: 0, apps: [], next: null });
    return Response.json({ unread: 0 });
  }
  expect(url).toBe("http://id:3000/oauth/token");
  const form = new URLSearchParams(String(init.body));
  const ok = form.get("code") === "hac_test" && form.get("client_id") === "nutrition" && pkceChallenge(form.get("code_verifier")!) === pending.challenge;
  if (!ok) return Response.json({ error: "invalid_grant" }, { status: 400 });
  const now = Math.floor(Date.now() / 1000);
  return Response.json({ id_token: id.sign({ aud: "nutrition", auth_time: now - 5, nonce: pending.nonce, ...pending.claims }, now) });
}) as typeof fetch;

/** The shared food database, as small as the tests need (the real one is built from USDA's: npm run catalog). */
const FOODS: Food[] = [
  { id: "usda:169705", source: "usda", name: "Oats, raw", brand: null, barcode: null, category: "Cereal grains", per100: { kcal: 379, protein: 13.2, carbs: 67.7, fat: 6.5, fiber: 10.1, iron: 4.25, magnesium: 138 }, servings: [{ label: "1 cup", grams: 81 }], kind: "food" },
  { id: "usda:173944", source: "usda", name: "Bananas, raw", brand: null, barcode: null, category: "Fruits", per100: { kcal: 89, protein: 1.09, carbs: 22.8, fat: 0.33, fiber: 2.6, potassium: 358, vitC: 8.7 }, servings: [{ label: "1 medium", grams: 118 }], kind: "food" },
  { id: "usda:170894", source: "usda", name: "Yogurt, Greek, plain, nonfat", brand: null, barcode: null, category: "Dairy", per100: { kcal: 59, protein: 10.2, carbs: 3.6, fat: 0.39, calcium: 110 }, servings: [{ label: "1 container", grams: 170 }], kind: "food" },
];
const testCatalog = () => {
  const c = new Catalog(null, ":memory:");
  for (const f of FOODS) c.saveProduct(f);
  return c;
};
const envOf = (more: Record<string, string> = {}) => ({ NUTRITION_PUBLIC_URL: ORIGIN, NUTRITION_DATA: dirs.data, NUTRITION_USERS: dirs.users, OWNWING_ID_ISSUER: id.issuer, OWNWING_ID_PUBLIC_KEY: id.publicKey, ...more });
let web = "";

beforeEach(() => {
  offAsked = [];
  notes = [];
  notePerson = { locale: "en", on: true };
  const base = mkdtempSync(join(tmpdir(), "nutrition-"));
  dirs = { data: join(base, "data"), users: join(base, "users") };
  // a stand-in for the web renderer's build, which `npm run web` makes from packages/sdk/react
  web = join(base, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), '<!doctype html><title>Nutrition</title><div id="root"></div>');
  writeFileSync(join(web, "assets", "app.js"), "export {};");
  app = createApp(configFromEnv(envOf({ NUTRITION_WEB: web })), { fetch: fakeFetch, catalog: testCatalog() });
});

afterEach(() => app.close());

/** A page's text as a person reads it (pages.ts escapes the apostrophes). */
const shown = (html: string) => html.replace(/&#39;/g, "'");

const cookie = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

/** The whole browser dance: /auth/login → OwnWing (faked) → /auth/callback. The session cookie. */
async function signIn(claims: Record<string, unknown>) {
  const login = await app.request("/auth/login?next=/");
  expect(login.status).toBe(302);
  const authorize = new URL(login.headers.get("location")!);
  pending = { claims, nonce: authorize.searchParams.get("nonce")!, challenge: authorize.searchParams.get("code_challenge")! };
  const state = authorize.searchParams.get("state")!;
  const callback = await app.request(`/auth/callback?code=hac_test&state=${state}&iss=${encodeURIComponent(id.issuer)}`, { headers: { cookie: cookie(login, "ow_state")! } });
  return { callback, session: cookie(callback, "nutrition_session") };
}

const post = (path: string, session: string, form: Record<string, string> = {}) =>
  app.request(path, { method: "POST", body: new URLSearchParams(form), headers: { cookie: session, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" } });

describe("signing in with OwnWing", () => {
  it("sends a stranger to OwnWing with PKCE", async () => {
    const res = await app.request("/");
    expect(res.headers.get("location")).toBe("/auth/login?next=%2F");
    const login = await app.request("/auth/login?next=/");
    const u = new URL(login.headers.get("location")!);
    expect(u.origin + u.pathname).toBe("https://ownwing.example.com/oauth/authorize");
    expect(u.searchParams.get("client_id")).toBe("nutrition");
    expect(u.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(login.headers.getSetCookie()[0]).toMatch(/^ow_state=.+Path=\/auth; HttpOnly; Secure; SameSite=Lax/);
  });

  it("trades the code, verifies the token and starts a session", async () => {
    const { callback, session } = await signIn(SAM);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");
    const home = await app.request("/", { headers: { cookie: session! } });
    expect(home.status).toBe(200);
    // the page is the web renderer's, and it learns who this is from the config
    expect(await home.text()).toContain('<div id="root">');
    // its own scripts only, and no other site may frame it (clickjacking), nor the API's answers or the problem pages
    const csp = home.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(csp).toContain("frame-ancestors 'self'");
    expect((await app.request("/api/state", { headers: { cookie: session! } })).headers.get("content-security-policy")).toBe(csp);
    expect((await app.request("/auth/callback?code=x&state=nope")).headers.get("content-security-policy")).toBe(csp);
    const cfg = await (await app.request("/__ow/config", { headers: { cookie: session! } })).json();
    const manifest = JSON.parse(readFileSync(new URL("../ownwing-extension.json", import.meta.url), "utf8")) as { id: string; name: string; launcher: { color: string } };
    expect(cfg).toMatchObject({ entry: "/api/ui/home", app: { id: manifest.id, name: manifest.name, color: manifest.launcher.color }, person: { sub: SAM.sub, name: "Sam", username: "sam" } });
  });

  it("sends Your OwnWing account to OwnWing", async () => {
    const res = await app.request("/auth/account");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://ownwing.example.com/account");
  });

  it("sends All apps to OwnWing's launcher", async () => {
    const res = await app.request("/auth/apps");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://ownwing.example.com/");
  });

  it("refuses a state from another browser", async () => {
    const login = await app.request("/auth/login?next=/");
    const res = await app.request(`/auth/callback?code=hac_test&state=${"x".repeat(32)}&iss=${encodeURIComponent(id.issuer)}`, { headers: { cookie: cookie(login, "ow_state")! } });
    expect(res.status).toBe(400);
    expect(cookie(res, "nutrition_session")).toBeUndefined();
    // OwnWing's error page: what happened and one way on, never the SDK's reason
    const page = shown(await res.text());
    expect(page).toContain("This sign-in didn't go through");
    expect(page).toContain('href="/auth/login"');
    expect(page).not.toContain("was not started here");
  });

  it("refuses someone without the use role", async () => {
    const { callback, session } = await signIn({ ...SAM, scope: "other" });
    expect(callback.status).toBe(403);
    expect(session).toBeUndefined();
    const page = await callback.text();
    expect(page).toContain("No access to Nutrition");
    expect(page).toContain('href="https://ownwing.example.com/"');
  });

  it("says OwnWing isn't answering without naming its inner address", async () => {
    const down = createApp(configFromEnv({ NUTRITION_PUBLIC_URL: ORIGIN, NUTRITION_DATA: dirs.data, NUTRITION_USERS: dirs.users, OWNWING_ID_ISSUER: id.issuer, OWNWING_ID_PUBLIC_KEY: id.publicKey }), {
      fetch: (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const login = await down.request("/auth/login?next=/");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    const res = await down.request(`/auth/callback?code=hac_test&state=${state}&iss=${encodeURIComponent(id.issuer)}`, { headers: { cookie: cookie(login, "ow_state")! } });
    expect(res.status).toBe(502);
    const page = shown(await res.text());
    expect(page).toContain("OwnWing isn't answering");
    expect(page).not.toContain("id:3000");
  });

  it("signs out here and at OwnWing", async () => {
    const { session } = await signIn(SAM);
    const out = await post("/auth/logout", session!);
    expect(out.headers.get("location")).toBe("https://ownwing.example.com/oauth/logout?client_id=nutrition&post_logout_redirect_uri=https%3A%2F%2Fnutrition.example.com%2F");
    expect((await app.request("/", { headers: { cookie: session! } })).status).toBe(302);
  });
});

describe("OwnWing's events", () => {
  const event = (claims: Record<string, unknown>, token = id.sign({ aud: "nutrition", ...claims })) =>
    app.request("/auth/events", { method: "POST", body: JSON.stringify({ token }), headers: { "content-type": "application/json" } });

  it("revoke signs the person out everywhere", async () => {
    const { session } = await signIn(SAM);
    const other = await signIn(ANA);
    expect((await event({ sub: SAM.sub, evt: "revoke" })).status).toBe(200);
    expect((await app.request("/", { headers: { cookie: session! } })).status).toBe(302);
    expect((await app.request("/", { headers: { cookie: other.session! } })).status).toBe(200);
  });

  it("prefs changes light or dark for the renderer", async () => {
    const { session } = await signIn(SAM);
    const theme = async () => ((await (await app.request("/__ow/config", { headers: { cookie: session! } })).json()) as { theme?: string }).theme;
    expect(await theme()).toBe("system");
    await event({ sub: SAM.sub, evt: "prefs", theme: "dark" });
    expect(await theme()).toBe("dark");
  });

  it("refuses a forged, replayed or misaddressed event", async () => {
    const forged = testIssuer(id.issuer).sign({ aud: "nutrition", sub: SAM.sub, evt: "revoke" });
    expect((await event({}, forged)).status).toBe(401);
    const token = id.sign({ aud: "nutrition", sub: SAM.sub, evt: "revoke" });
    expect((await event({}, token)).status).toBe(200);
    expect((await event({}, token)).status).toBe(401);
    expect((await event({ sub: SAM.sub, evt: "revoke", aud: "photos" })).status).toBe(401);
    // a form can't post one
    const form = await app.request("/auth/events", { method: "POST", body: `token=${token}`, headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(form.status).toBe(415);
  });
});


/** A screen of the app, with a session (cookie or bearer). */
const screen = async (path: string, session: string, headers: Record<string, string> = {}) => {
  const res = await app.request(path, { headers: { cookie: session, ...headers } });
  return { res, doc: (res.status === 200 ? await res.json() : null) as ScreenDocument };
};

/** A write the way the renderers make one: JSON, with their header, from the app's own address. */
const write = (method: string, path: string, session: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { cookie: session, origin: ORIGIN, "x-ownwing-ui": "1", "content-type": "application/json", ...headers },
  });

/** A multipart write, the way the renderers send a photo. */
const upload = (path: string, session: string, fields: Record<string, string | Blob>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return app.request(path, { method: "POST", body: form, headers: { cookie: session, origin: ORIGIN, "x-ownwing-ui": "1" } });
};
/** A 1 × 1 PNG, for the photo uploads. */
const png = () => new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")], "photo.png", { type: "image/png" });

/** A language's catalog, when it has been translated (until then the English shows). */
const catalog = (code: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(new URL(`../src/locales/${code}.json`, import.meta.url), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
};

/** GET with a session, the JSON answer. */
const get = async (path: string, session: string) => (await app.request(path, { headers: { cookie: session } })).json();

/** Waits for something a promise in the background does (a notification posted when a fast ends). */
async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
}

const TODAY = () => new Date().toISOString().slice(0, 10);
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The person's database, as the app keeps it. */
const dbOf = (usr: string) => join(dirs.users, usr, "Nutrition", "nutrition.db");

/** A day of food, the way a person logs it: breakfast from the database, a quick add, a recipe, water, a walk, a weigh-in. */
async function aDay(session: string, day = TODAY()) {
  const log = async (body: unknown) => {
    const res = await write("POST", "/api/log", session, body);
    expect(res.status, JSON.stringify(body)).toBe(201);
    return ((await res.json()) as { entries: { id: string }[] }).entries;
  };
  const [oats] = await log({ day, meal: "breakfast", items: [{ foodId: "usda:169705", amount: 0.5, unit: "1 cup" }] });
  const [banana] = await log({ day, meal: "breakfast", items: [{ foodId: "usda:173944" }] });
  const [quick] = await log({ day, meal: "lunch", source: "quick", items: [{ name: "Sandwich", nutrients: { kcal: 520, protein: 28, carbs: 55, fat: 19 } }] });
  const food = await (await write("POST", "/api/foods", session, { name: "Protein bar", brand: "Barco", barcode: "4006381333931", servingLabel: "1 bar", servingGrams: 60, nutrients: { kcal: 210, protein: 20, carbs: 22, fat: 7, fiber: 5 } })).json();
  const [bar] = await log({ day, meal: "snacks", items: [{ foodId: food.id }] });
  const recipe = await (await write("POST", "/api/recipes", session, { name: "Overnight oats", servings: 2, ingredients: [] })).json();
  await write("POST", `/api/recipes/${encodeURIComponent(recipe.id)}/ingredients`, session, { foodId: "usda:169705", grams: 80 });
  await write("POST", `/api/recipes/${encodeURIComponent(recipe.id)}/ingredients`, session, { foodId: "usda:170894", amount: 1, unit: "1 container" });
  const [dinner] = await log({ day, meal: "dinner", items: [{ foodId: recipe.id }] });
  await write("POST", "/api/water", session, { day, ml: 750 });
  await write("POST", "/api/exercise", session, { day, name: "Walk", minutes: 40, kcal: 180 });
  await write("POST", "/api/weights", session, { day, kg: 72.4 });
  const saved = await (await write("POST", "/api/meals", session, { name: "Usual breakfast", day, meal: "breakfast" })).json();
  await write("POST", "/api/meal-plan/items", session, { savedMealId: saved.id, meal: "breakfast", weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const prep = await (await write("POST", "/api/prep/items", session, { recipe: recipe.id })).json();
  return { prep: prep.items[0].id as string, oats: oats!.id, banana: banana!.id, quick: quick!.id, bar: bar!.id, dinner: dinner!.id, food: food.id as string, recipe: recipe.id as string, saved: saved.id as string };
}

describe("languages", () => {
  const firstTab = async (session: string, headers: Record<string, string> = {}) => ((await screen("/api/ui/home", session, headers)).doc.body as unknown as { tabs: { label: string }[] }).tabs[0]!.label;

  it("follows the browser until OwnWing names a language", async () => {
    const { session } = await signIn(SAM);
    expect(await firstTab(session!)).toBe("Diary");
    const fr = catalog("fr");
    if (fr["nutrition.tab.diary"]) expect(await firstTab(session!, { "accept-language": "fr-CA, en;q=0.5" })).toBe(fr["nutrition.tab.diary"]);
  });

  it("the locale claim wins over the browser, and a prefs event changes it", async () => {
    const { session } = await signIn({ ...SAM, locale: "fr" });
    const fr = catalog("fr");
    if (fr["nutrition.tab.diary"]) expect(await firstTab(session!, { "accept-language": "en" })).toBe(fr["nutrition.tab.diary"]);
    const event = (locale: string) =>
      app.request("/auth/events", { method: "POST", body: JSON.stringify({ token: id.sign({ aud: "nutrition", sub: SAM.sub, evt: "prefs", theme: "dark", locale }) }), headers: { "content-type": "application/json" } });
    expect((await event("")).status).toBe(200); // automatic: the browser's language again
    expect(await firstTab(session!, { "accept-language": "en" })).toBe("Diary");
    expect((await (await app.request("/__ow/config", { headers: { cookie: session! } })).json()).locale).toBeUndefined();
  });

  it("answers errors in the person's language", async () => {
    const { session } = await signIn(SAM);
    const bad = await write("POST", "/api/log", session!, { items: [] });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("That doesn't look right. Check it and try again.");
    const fr = catalog("fr");
    const french = await write("POST", "/api/log", session!, { items: [] }, { "accept-language": "fr" });
    if (fr["nutrition.err.invalid"]) expect((await french.json()).error).toBe(fr["nutrition.err.invalid"]);
    expect((await (await write("DELETE", "/api/entries/nope", session!)).json()).error).toBe("That isn't here any more.");
  });
});

describe("screens", () => {
  const paths = (ids: Awaited<ReturnType<typeof aDay>>, day: string) => {
    const e = encodeURIComponent;
    return [
      ...["diary", "meals", "progress", "nutrients", "plan", "settings"].map((tab) => `/api/ui/home?tab=${tab}`),
      ...["recent", "frequent", "favorites", "mine", "recipes", "meals"].map((tab) => `/api/ui/add?tab=${tab}&meal=lunch&day=${day}`),
      "/api/ui/add?meal=auto",
      `/api/ui/add?recipe=${e(ids.recipe)}&meal=snacks&day=2000-01-01`,
      `/api/ui/food?id=usda:169705&meal=breakfast&day=${day}`,
      `/api/ui/food?id=${e(ids.recipe)}&meal=dinner&day=${day}`,
      `/api/ui/food?id=usda:173944&recipe=${e(ids.recipe)}&meal=snacks&day=2000-01-01`,
      `/api/ui/food?id=${e(ids.food)}&amount=2&unit=${e("1 bar")}`,
      `/api/ui/entry/${ids.oats}`,
      `/api/ui/entry/${ids.quick}`,
      `/api/ui/quick?meal=lunch&day=${day}`,
      `/api/ui/barcode?meal=snacks&day=${day}`,
      "/api/ui/foods/new?barcode=0123456789012&meal=snacks",
      `/api/ui/foods/edit?id=${e(ids.food)}`,
      `/api/ui/recipe?id=${e(ids.recipe)}`,
      `/api/ui/meals/save?meal=breakfast&day=${day}`,
      "/api/ui/meals/edit",
      `/api/ui/meal?id=${ids.saved}&meal=breakfast&day=${day}`,
      `/api/ui/meal/steps?id=${ids.saved}`,
      `/api/ui/recipe/steps?id=${e(ids.recipe)}`,
      `/api/ui/recipe/edit?id=${e(ids.recipe)}`,
      `/api/ui/recipe/photo?id=${e(ids.recipe)}`,
      "/api/ui/recipe?idea=overnight-oats",
      `/api/ui/meal-plan/add?recipe=${e(ids.recipe)}`,
      "/api/ui/meal-plan/add?recipe=overnight-oats",
      "/api/ui/prep",
      "/api/ui/prep/add",
      `/api/ui/prep/item?id=${ids.prep}`,
      "/api/ui/meal-plan",
      "/api/ui/meal-plan/add?weekday=3",
      "/api/ui/shopping",
      "/api/ui/shopping?list=prep",
      `/api/ui/exercise/new?day=${day}`,
      `/api/ui/weight/new?day=${day}`,
      "/api/ui/fast/new",
      "/api/ui/fasts",
      `/api/ui/day-note?day=${day}`,
      `/api/ui/nutrients?day=${day}`,
      "/api/ui/activity",
      `/api/ui/nutrient?id=iron&day=${day}&span=week`,
      `/api/ui/nutrient?id=kcal&day=${day}&span=day`,
      "/api/ui/setup",
      "/api/ui/schedule",
      "/api/ui/micros",
      `/api/ui/measure/new?day=${day}`,
      `/api/ui/photo/new?day=${day}`,
      "/api/ui/ai",
    ];
  };

  it("validate, empty and full, metric and imperial, in four languages", async () => {
    const { session } = await signIn(SAM);
    const day = TODAY();
    const ids = await aDay(session!, day);
    await write("POST", "/api/fast/start", session!, { hours: 16 });
    await write("POST", "/api/measurements", session!, { day, values: { waist: 82, neck: 38 } });
    expect((await upload("/api/progress-photos", session!, { photo: png(), pose: "front", day })).status).toBe(201);
    const empty = await signIn(ANA);
    for (const units of [{}, { weightUnit: "lb", heightUnit: "in", waterUnit: "oz", energyUnit: "kJ" }]) {
      await write("PATCH", "/api/settings", session!, units);
      for (const accept of ["en", "fr", "ar", "zh-CN"]) {
        for (const [who, p] of [...paths(ids, day).map((p) => [session!, p] as const), ...["/api/ui/home", "/api/ui/home?tab=progress", "/api/ui/home?tab=plan", "/api/ui/add", "/api/ui/setup", "/api/ui/meal-plan", "/api/ui/meal-plan/add", "/api/ui/shopping", "/api/ui/prep"].map((p) => [empty.session!, p] as const)]) {
          const { res, doc } = await screen(p, who, { "accept-language": accept });
          expect(res.status, p).toBe(200);
          const v = validateDocument(doc);
          expect({ p, accept, errors: v.errors, warnings: v.warnings }).toEqual({ p, accept, errors: [], warnings: [] });
        }
      }
    }
  }, 60_000);

  it("is what the manifest says: its entry and live document answer", async () => {
    const manifest = JSON.parse(readFileSync(new URL("../ownwing-extension.json", import.meta.url), "utf8")) as { ui: { entry: string; live: string; accessory?: string } };
    expect(manifest.ui.accessory).toBeUndefined();
    const { session } = await signIn(SAM);
    const res = await app.request(manifest.ui.entry, { headers: { cookie: session! } });
    expect(res.headers.get("content-type")).toBe("application/vnd.ownwing.ui+json");
    const live = await app.request(manifest.ui.live, { headers: { cookie: session! } });
    expect(live.headers.get("content-type")).toContain("application/json");
    expect(validateLive(await live.json()).errors).toEqual([]);
    const cfg = await (await app.request("/__ow/config", { headers: { cookie: session! } })).json();
    expect(cfg).toMatchObject({ entry: manifest.ui.entry, live: manifest.ui.live });
  });

  it("names each day of the calorie schedule after the day it saves, wherever the week starts", async () => {
    const { session } = await signIn(SAM);
    const { doc } = await screen("/api/ui/schedule", session!);
    const steppers: Block[] = [];
    JSON.stringify(doc.body, (_, v) => (v?.kind === "stepper" ? (steppers.push(v), v) : v));
    expect(steppers).toHaveLength(7);
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    for (const firstWeekday of [1, 6, 7]) {
      const env = { locale: "en-US", timeZone: "UTC", now: "2026-12-22T12:00:00Z", firstWeekday };
      for (const s of steppers) expect(evaluate(String(s.label).slice(1), {}, env).value).toContain(days[Number(String(s.bind).slice(1))]);
    }
  });

  it("shows how a recipe and a saved meal are made, and the week's shopping", async () => {
    const { session } = await signIn(SAM);
    const ids = await aDay(session!);
    expect((await write("PATCH", `/api/recipes/${encodeURIComponent(ids.recipe)}`, session!, { notes: "1. Stir\n2. Chill overnight" })).status).toBe(200);
    expect(JSON.stringify((await screen(`/api/ui/recipe?id=${encodeURIComponent(ids.recipe)}`, session!)).doc.body)).toContain("data.r.steps");
    expect((await (await app.request(`/api/recipes/${encodeURIComponent(ids.recipe)}/view`, { headers: { cookie: session! } })).json()).steps.map((s: { text: string }) => s.text)).toEqual(["Stir", "Chill overnight"]);
    expect((await (await app.request(`/api/foods/${encodeURIComponent(ids.recipe)}`, { headers: { cookie: session! } })).json()).notes).toBe("1. Stir\n2. Chill overnight");
    const meal = await (await write("PATCH", `/api/meals/${ids.saved}`, session!, { notes: "Toast it" })).json();
    expect(meal).toMatchObject({ name: "Usual breakfast", notes: "Toast it", parts: [{ recipe: false }, { recipe: false }] });
    const list = async () => (await (await app.request("/api/shopping", { headers: { cookie: session! } })).json()).items as { key: string; done: boolean }[];
    const [first] = await list();
    expect((await write("POST", "/api/shopping", session!, { key: first!.key, on: true })).status).toBe(200);
    expect((await list()).filter((i) => i.done).map((i) => i.key)).toEqual([first!.key]);
    const plan = await (await app.request("/api/meal-plan", { headers: { cookie: session! } })).json();
    expect((await write("DELETE", `/api/meal-plan/items/${plan.days[0].items[0].id}`, session!)).status).toBe(200);
    expect((await (await app.request("/api/meal-plan", { headers: { cookie: session! } })).json()).days[0].items).toEqual([]);
  });

  it("plans a meal prep: portions follow the days, the shopping follows the portions, a dish moves to the week", async () => {
    const { session } = await signIn(SAM);
    const ids = await aDay(session!);
    const get = async (path: string) => (await app.request(path, { headers: { cookie: session! } })).json();
    const day = TODAY();
    await write("PATCH", "/api/prep", session!, { start: day, days: 5 });
    let p = await get("/api/prep");
    expect(p).toMatchObject({ days: 5, end: shift(day, 4), portions: 5, empty: false, items: [{ id: ids.prep, portions: 5 }] });
    // three days in the fridge from the day before, the rest frozen
    expect(p.sessions).toHaveLength(1);
    expect(p.sessions[0]).toMatchObject({ day: shift(day, -1), dishes: [{ portions: 5, fridge: 3, freezer: 2, frozen: [shift(day, 3), shift(day, 4)] }] });
    const oats = async () => (await get("/api/shopping?list=prep")).items.find((i: { key: string }) => i.key === "usda:169705").amount;
    expect(await oats()).toBe(200); // 80 g for 2, 5 portions
    p = await (await write("PATCH", "/api/prep", session!, { days: 10 })).json();
    expect(p.items[0].portions).toBe(10);
    expect(await oats()).toBe(400);
    // no freezer: it is cooked again when the fridge can't keep it
    p = await (await write("PATCH", "/api/prep", session!, { freeze: false, days: 5 })).json();
    expect(p.sessions.map((s: { day: string; dishes: { portions: number }[] }) => [s.day, s.dishes[0].portions])).toEqual([[shift(day, -1), 3], [shift(day, 3), 2]]);
    p = await (await write("PATCH", `/api/prep/items/${ids.prep}`, session!, { portions: 2, meal: "dinner" })).json();
    expect(p.items[0]).toMatchObject({ portions: 2, meal: "dinner" });
    const first = p.sessions[0].steps[0]?.id;
    if (first) {
      await write("POST", "/api/prep/tick", session!, { step: first, on: true });
      expect((await get("/api/prep")).sessions[0].steps[0].done).toBe(true);
    }
    // ticks of the two lists are apart
    await write("POST", "/api/shopping", session!, { key: "usda:169705", on: true, list: "prep" });
    expect((await get("/api/shopping")).items.every((i: { done: boolean }) => !i.done)).toBe(true);
    const plan = await (await write("POST", "/api/prep/to-plan", session!)).json();
    expect(plan.days.flatMap((d: { items: { meal: string; name: string }[] }) => d.items).filter((i: { meal: string }) => i.meal === "dinner")).toHaveLength(2);
    // and back from the week
    p = await (await write("POST", "/api/prep/from-plan", session!)).json();
    expect(p.items).toMatchObject([{ portions: 2, on: [0, 1] }]);
    expect((await write("DELETE", `/api/prep/items/${p.items[0].id}`, session!)).status).toBe(200);
    expect(await get("/api/prep")).toMatchObject({ empty: true, sessions: [] });
  });

  it("shows the built-in recipes until they are the person's, with a picture they can replace", async () => {
    const { session } = await signIn(SAM);
    const get = async (path: string) => (await app.request(path, { headers: { cookie: session! } })).json();
    const all = (await get("/api/gallery")).items as { key: string; id: string | null; idea: string | null; image: string }[];
    expect(all).toHaveLength(IDEAS.length);
    const own = IDEAS.find((i) => i.slug === "overnight-oats")!;
    const view = await get("/api/ideas/overnight-oats?portions=6");
    expect(view.steps[0].text).toContain("300\u00a0g of oats");
    expect((await app.request("/api/ideas/nope", { headers: { cookie: session! } })).status).toBe(404);
    const plain = (await write("POST", "/api/recipes", session!, { name: "Oats", servings: own.servings, ingredients: [{ foodId: "usda:169705", grams: 100 }], idea: own.slug, steps: own.steps })).json();
    const { id } = await plain;
    const after = (await get("/api/gallery")).items as typeof all;
    expect(after).toHaveLength(IDEAS.length);
    expect(after[0]).toMatchObject({ id, image: "/api/ideas/overnight-oats/picture" });
    const path = `/api/recipes/${encodeURIComponent(id)}/photo`;
    expect((await upload(path, session!, { photo: png() })).status).toBe(201);
    const mine = await get(`/api/recipes/${encodeURIComponent(id)}/view`);
    expect(mine).toMatchObject({ ownPhoto: true });
    expect((await app.request(mine.image, { headers: { cookie: session! } })).status).toBe(200);
    // an edit keeps the picture and what the steps were known to take
    await write("PATCH", `/api/recipes/${encodeURIComponent(id)}`, session!, { name: "My oats", stepsText: own.steps.map((s) => s.text).join("\n") });
    expect(await get(`/api/recipes/${encodeURIComponent(id)}/view`)).toMatchObject({ name: "My oats", ownPhoto: true, minutes: mine.minutes });
    expect((await write("DELETE", path, session!)).status).toBe(200);
    expect((await get(`/api/recipes/${encodeURIComponent(id)}/view`)).image).toBe("/api/ideas/overnight-oats/picture");
  });

  it("keys every repeated row by its own item", async () => {
    const { session } = await signIn(SAM);
    const ids = await aDay(session!);
    for (const path of ["/api/ui/home", "/api/ui/home?tab=progress", "/api/ui/add?tab=recent", "/api/ui/add?tab=meals", `/api/ui/recipe?id=${encodeURIComponent(ids.recipe)}`, "/api/ui/fasts"]) {
      const { doc } = await screen(path, session!);
      const repeats: Block[] = [];
      const walk = (b: unknown) => {
        if (Array.isArray(b)) return b.forEach(walk);
        if (!b || typeof b !== "object") return;
        if ((b as Block).type === "repeat") repeats.push(b as Block);
        Object.values(b).forEach(walk);
      };
      walk(doc.body);
      expect(repeats.length, path).toBeGreaterThan(0);
      for (const r of repeats) {
        const env = { locale: "en-US", timeZone: "UTC", now: "2026-12-03T12:00:00Z" };
        const key = (v: string, index: number) => evaluate(String(r.key).slice(1), { [String(r.as)]: { id: v, key: v, day: v, kind: v }, index }, env).value;
        expect(key("b", 1), `${path} ${String(r.key)}`).not.toEqual(key("a", 0));
      }
    }
  });

  it("the home screen: six places, each reading its own source, events, the shortcuts", async () => {
    const { session } = await signIn(SAM);
    const { doc } = await screen("/api/ui/home", session!);
    const body = doc.body as unknown as { type: string; tabs: { id: string }[] };
    expect(body.type).toBe("tabs");
    expect(body.tabs.map((t) => t.id)).toEqual(["diary", "meals", "progress", "plan", "nutrients", "settings"]);
    expect(doc.state?.tab).toBe("diary");
    expect((await screen("/api/ui/home?tab=plan", session!)).doc.state?.tab).toBe("plan");
    expect((await screen("/api/ui/home?tab=nope", session!)).doc.state?.tab).toBe("diary");
    for (const [k, tab] of [["d", "diary"], ["h", "progress"], ["b", "progress"], ["n", "nutrients"], ["p", "plan"]]) {
      expect(String(doc.data?.[k]?.url), k).toContain(`state.tab == '${tab}'`);
      expect(String(doc.data?.[k]?.url), k).toContain("env.timeZone");
      expect(doc.data?.[k]?.on).toEqual(["changed"]);
    }
    expect(doc.events).toEqual({ url: "/api/ui/events" });
    const keys = doc.shortcuts!.map((s) => s.keys);
    for (const k of keys) expect(parseShortcut(k)).toMatchObject({ ok: true, canonical: k });
    expect(doc.title).toContain("state.tab == 'plan'");
    // the phones fetch and keep this document whole: each place stays small (rows repeat one template over the data)
    const sizes = Object.fromEntries(body.tabs.map((t) => [t.id, JSON.stringify(t).length]));
    if (process.env.NUTRITION_SIZES) console.log(sizes, JSON.stringify(doc).length);
    expect(JSON.stringify(doc).length).toBeLessThan(110 * 1024);
  });

  it("need a session", async () => {
    expect((await app.request("/api/ui/home")).status).toBe(401);
    expect((await app.request("/api/day")).status).toBe(401);
  });

  it("tell the person's open screens when anything changes (events), and only theirs", async () => {
    const { session } = await signIn(SAM);
    const other = await signIn(ANA);
    const open = async (s: string) => {
      const res = await app.request("/api/ui/events", { headers: { cookie: s } });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.getReader();
      const read = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await read()).toContain("event: ready");
      return { reader, read };
    };
    const sam = await open(session!);
    const ana = await open(other.session!);
    await write("POST", "/api/water", session!, { day: TODAY(), ml: 250 });
    expect(await sam.read()).toContain("event: changed");
    const quiet = await Promise.race([ana.read().then(() => "spoke"), new Promise((r) => setTimeout(() => r("quiet"), 100))]);
    expect(quiet).toBe("quiet");
    await sam.reader.cancel();
    await ana.reader.cancel();
  });
});

describe("the web", () => {
  it("serves the renderer's files to a signed-in person, and sends a stranger to sign in", async () => {
    expect((await app.request("/")).status).toBe(302);
    expect((await app.request("/assets/app.js")).status).toBe(302);
    const { session } = await signIn(SAM);
    expect((await app.request("/assets/app.js", { headers: { cookie: session! } })).headers.get("content-type")).toContain("javascript");
    expect((await app.request("/nope", { headers: { cookie: session! } })).status).toBe(404);
  });
  it("says when the renderer isn't built", async () => {
    app.close();
    app = createApp(configFromEnv(envOf({ NUTRITION_WEB: join(dirs.data, "none") })), { fetch: fakeFetch, catalog: testCatalog() });
    const { session } = await signIn(SAM);
    const res = await app.request("/", { headers: { cookie: session! } });
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("isn't built");
  });
});

describe("the diary", () => {
  it("logs from the database by serving or by gram, quick adds, and adds up the day against its target", async () => {
    const { session } = await signIn(SAM);
    const day = TODAY();
    await aDay(session!, day);
    const d = await get(`/api/day?day=${day}`, session!);
    const breakfast = d.meals.find((m: { id: string }) => m.id === "breakfast");
    expect(breakfast.entries.map((e: { name: string }) => e.name)).toEqual(["Oats, raw", "Bananas, raw"]);
    // half a cup of oats: 40.5 g × 3.79 kcal
    expect(breakfast.entries[0]).toMatchObject({ amount: 0.5, unit: { label: "1 cup", grams: 81 }, grams: 40.5, kcal: Math.round(379 * 0.405) });
    expect(breakfast.entries[1]).toMatchObject({ unit: { label: "1 medium", grams: 118 }, kcal: Math.round(89 * 1.18) });
    expect(d.meals.find((m: { id: string }) => m.id === "lunch").entries[0]).toMatchObject({ name: "Sandwich", kcal: 520, source: "quick" });
    const sum = d.meals.flatMap((m: { entries: { kcal: number }[] }) => m.entries).reduce((a: number, e: { kcal: number }) => a + e.kcal, 0);
    expect(Math.abs(d.eaten.kcal - sum)).toBeLessThanOrEqual(3);
    expect(d.water).toMatchObject({ ml: 750 });
    expect(d.exercise).toMatchObject({ kcal: 180, addedBack: 0 });
    expect(d.remaining).toBe(Math.round(d.targets.kcal - d.totals.kcal));
    expect(d.weight).toMatchObject({ kg: 72.4, day });
    // exercise added back when they ask for it
    await write("PATCH", "/api/settings", session!, { exerciseAddBack: "half" });
    expect((await get(`/api/day?day=${day}`, session!)).exercise.addedBack).toBe(90);
    // nutrients beyond the label follow the food: iron from the oats, potassium from the banana
    expect(d.totals.iron).toBeGreaterThan(1.5);
    expect(d.totals.potassium).toBeGreaterThan(400);
  });

  it("takes what the phone sends on its own session, and says the workouts in their language", async () => {
    const { session } = await signIn(SAM);
    const day = TODAY();
    const manifest = JSON.parse(readFileSync(new URL("../ownwing-extension.json", import.meta.url), "utf8")) as { health: { path: string } };
    const body = { source: "apple-health", timeZone: "Europe/Paris", days: [{ day, activeKcal: 640, restingKcal: 1890, steps: 9412, workouts: [{ id: "A", type: "strength", start: `${day}T17:05:00Z`, minutes: 52, kcal: 318 }] }] };
    expect(await (await write("POST", manifest.health.path, session!, body)).json()).toEqual({ days: 1 });
    const d = await get(`/api/day?day=${day}`, session!);
    expect(d.exercise).toMatchObject({ kcal: 640, health: { steps: 9412, workouts: [{ name: "Strength training", minutes: 52 }] } });
    expect((await get("/api/activity?span=week", session!)).workouts[0]).toMatchObject({ name: "Strength training", day });
    expect((await write("POST", manifest.health.path, session!, { ...body, days: [{ day, steps: -1 }] })).status).toBe(400);
    expect((await app.request(manifest.health.path, { method: "POST", headers: { "content-type": "application/json", "x-ownwing-ui": "1" }, body: "{}" })).status).toBe(401);
    expect((await write("DELETE", "/api/health", session!)).status).toBe(200);
    expect((await get(`/api/day?day=${day}`, session!)).exercise.health).toBeNull();
  });

  it("edits, copies, moves and deletes entries; marks a day complete with a note", async () => {
    const { session } = await signIn(SAM);
    const day = TODAY();
    const ids = await aDay(session!, day);
    const edited = await (await write("PATCH", `/api/entries/${ids.oats}`, session!, { amount: 1 })).json();
    expect(edited).toMatchObject({ amount: 1, kcal: Math.round(379 * 0.81) });
    expect((await write("PATCH", `/api/entries/${ids.quick}`, session!, { nutrients: { kcal: 600, protein: 30 } })).status).toBe(200);
    expect((await get(`/api/day?day=${day}`, session!)).meals[1].entries[0]).toMatchObject({ kcal: 600, protein: 30 });
    // a swipe: copy to another day
    const tomorrow = shift(day, 1);
    expect((await write("POST", "/api/copy", session!, { entryIds: [ids.banana], to: { day: tomorrow } })).status).toBe(201);
    // the meal's menu: copy from the day before
    expect((await write("POST", "/api/copy", session!, { from: { day, meal: "breakfast" }, to: { day: shift(day, 2), meal: "lunch" } })).status).toBe(201);
    expect((await get(`/api/day?day=${tomorrow}`, session!)).meals[0].entries.map((e: { name: string }) => e.name)).toEqual(["Bananas, raw"]);
    expect((await get(`/api/day?day=${shift(day, 2)}`, session!)).meals[1].entries).toHaveLength(2);
    expect((await write("POST", "/api/copy", session!, { from: { day: shift(day, 9) }, to: { day } })).status).toBe(404);
    expect((await write("POST", "/api/copy", session!, { entryIds: [ids.banana], to: { day, meal: "brunch" } })).status).toBe(400);
    // delete one, then a meal's
    expect((await write("DELETE", `/api/entries/${ids.bar}`, session!)).status).toBe(200);
    const lunch = (await get(`/api/day?day=${shift(day, 2)}`, session!)).meals[1].entries.map((e: { id: string }) => e.id);
    expect(await (await write("POST", "/api/entries/delete", session!, { ids: lunch })).json()).toMatchObject({ deleted: 2 });
    await write("PUT", `/api/days/${day}`, session!, { complete: true, note: "Dinner out" });
    expect(await get(`/api/day?day=${day}`, session!)).toMatchObject({ complete: true, note: "Dinner out" });
    expect((await write("PUT", "/api/days/yesterday", session!, { complete: true })).status).toBe(400);
  });

  it("knows the meal by the time of day, and opens Add food on it", async () => {
    const { session } = await signIn(SAM);
    const { doc } = await screen("/api/ui/add?meal=auto", session!);
    expect(["Breakfast", "Lunch", "Dinner", "Snacks"]).toContain(doc.title);
  });
});

describe("foods", () => {
  it("searches their own foods first, then the database; keeps recents, frequents and favorites", async () => {
    const { session } = await signIn(SAM);
    const ids = await aDay(session!);
    await write("POST", "/api/foods", session!, { name: "Oat bites", servingLabel: "1 bite", servingGrams: 10, nutrients: { kcal: 45 } });
    const found = (await get("/api/foods/search?q=oat", session!)).items as { id: string; name: string; serving: { label: string }; kcalPerServing: number }[];
    // theirs first (the recipe they ate today, then the rest), the shared database after
    expect(found.slice(0, 2).map((f) => f.name)).toEqual(["Overnight oats", "Oat bites"]);
    expect(found[1]).toMatchObject({ serving: { label: "1 bite", grams: 10 }, kcalPerServing: 45 });
    expect(found.map((f) => f.id)).toContain("usda:169705");
    expect(found.find((f) => f.id === "usda:169705")).toMatchObject({ kcalPerServing: Math.round(379 * 0.81) });
    const recent = (await get("/api/foods/list?tab=recent", session!)).entries.map((e: { name: string }) => e.name);
    expect(recent).toEqual(expect.arrayContaining(["Overnight oats", "Sandwich", "Oats, raw"]));
    expect((await get("/api/foods/list?tab=mine", session!)).foods.map((f: { name: string }) => f.name)).toEqual(["Oat bites", "Protein bar"]);
    expect((await get("/api/foods/list?tab=recipes", session!)).foods.map((f: { name: string }) => f.name)).toEqual(["Overnight oats"]);
    expect((await write("POST", "/api/foods/usda:173944/favorite", session!, { on: true })).status).toBe(200);
    expect((await get("/api/foods/list?tab=favorites", session!)).foods.map((f: { id: string }) => f.id)).toEqual(["usda:173944"]);
    expect((await get("/api/foods/usda:173944", session!)).favorite).toBe(true);
    expect((await write("POST", "/api/foods/usda:nope/favorite", session!, { on: true })).status).toBe(404);
    // a food of their own: per serving in, per 100 g kept
    const bar = await get(`/api/foods/${encodeURIComponent(ids.food)}`, session!);
    expect(bar).toMatchObject({ source: "my", servings: [{ label: "1 bar", grams: 60 }], perServing: { kcal: 210, protein: 20 } });
    expect(bar.per100.kcal).toBeCloseTo(350, 5);
    const changed = await (await write("PUT", `/api/foods/${encodeURIComponent(ids.food)}`, session!, { name: "Protein bar", servingLabel: "1 bar", servingGrams: 50, nutrients: { kcal: 200, protein: 20 } })).json();
    expect(changed.per100.kcal).toBeCloseTo(400, 5);
    expect((await write("DELETE", `/api/foods/${encodeURIComponent(ids.food)}`, session!)).status).toBe(200);
    expect((await get("/api/foods/list?tab=mine", session!)).foods.map((f: { name: string }) => f.name)).toEqual(["Oat bites"]);
    // what they logged with it stays
    expect((await get(`/api/day?day=${TODAY()}`, session!)).meals[3].entries[0].name).toBe("Protein bar");
    expect((await write("DELETE", "/api/foods/usda:169705", session!)).status).toBe(404);
  });

  it("finds a barcode the scanner read or typed: theirs, then Open Food Facts (kept for next time), else the label form", async () => {
    const { session } = await signIn(SAM);
    await aDay(session!);
    // their own food's barcode, without asking anyone
    const mine = await app.request("/api/ui/barcode/lookup?meal=snacks", { method: "POST", body: JSON.stringify({ code: "4006381333931" }), headers: { cookie: session!, origin: ORIGIN, "x-ownwing-ui": "1", "content-type": "application/json" } });
    expect(mine.status).toBe(200);
    expect((await mine.json()).title).toBe("Protein bar");
    expect(offAsked).toEqual([]);
    // the scanner read one; Open Food Facts knows it
    const scanned = await write("POST", "/api/ui/barcode/lookup?meal=snacks", session!, { code: "3017620422003" });
    expect(scanned.status).toBe(200);
    const doc = (await scanned.json()) as ScreenDocument;
    expect(doc.title).toBe("Hazelnut spread with cocoa");
    expect(validateDocument(doc).errors).toEqual([]);
    expect(offAsked).toHaveLength(1);
    expect((await write("POST", "/api/ui/barcode/lookup", session!, { code: " 3017620422003 " })).status).toBe(200);
    expect(offAsked).toHaveLength(1); // kept: not asked again
    // nobody knows it: make it from its label
    const unknown = (await (await write("POST", "/api/ui/barcode/lookup", session!, { code: "0012345678905" })).json()) as ScreenDocument;
    expect(JSON.stringify(unknown)).toContain("/api/ui/foods/new?barcode=0012345678905");
    // not a barcode
    expect((await write("POST", "/api/ui/barcode/lookup", session!, { code: "12345" })).status).toBe(400);
    // Open Food Facts' own search, on a tap
    const remote = await (await write("POST", "/api/foods/remote", session!, { q: "hazelnut spread" })).json();
    expect(remote.items[0]).toMatchObject({ id: "off:3017620422003", source: "off", serving: { label: "15 g", grams: 15 } });
    expect(offAsked.at(-1)).toContain("/cgi/search.pl");
  });

  it("with Open Food Facts off, nothing leaves the server", async () => {
    app.close();
    app = createApp(configFromEnv(envOf({ NUTRITION_WEB: web, NUTRITION_OPEN_FOOD_FACTS: "off" })), { fetch: fakeFetch, catalog: testCatalog() });
    const { session } = await signIn(SAM);
    expect((await write("POST", "/api/foods/remote", session!, { q: "hazelnut" })).status).toBe(503);
    expect(JSON.stringify((await write("POST", "/api/ui/barcode/lookup", session!, { code: "3017620422003" })).status)).toBe("200");
    expect(offAsked).toEqual([]);
  });
});

describe("recipes and saved meals", () => {
  it("a recipe adds up its ingredients per serving, and changes as they do", async () => {
    const { session } = await signIn(SAM);
    const ids = await aDay(session!);
    const path = `/api/foods/${encodeURIComponent(ids.recipe)}`;
    const r = await get(path, session!);
    expect(r.ingredients.map((i: { name: string }) => i.name)).toEqual(["Oats, raw", "Yogurt, Greek, plain, nonfat"]);
    const total = 379 * 0.8 + 59 * 1.7;
    expect(r.perServing.kcal).toBeCloseTo(total / 2, 0);
    // the diary's dinner is one serving
    expect((await get(`/api/day?day=${TODAY()}`, session!)).meals[2].entries[0].kcal).toBe(Math.round(total / 2));
    await write("PATCH", `/api/recipes/${encodeURIComponent(ids.recipe)}`, session!, { servings: 4 });
    expect((await get(path, session!)).perServing.kcal).toBeCloseTo(total / 4, 0);
    await write("DELETE", `/api/recipes/${encodeURIComponent(ids.recipe)}/ingredients/1`, session!);
    expect((await get(path, session!)).perServing.kcal).toBeCloseTo((379 * 0.8) / 4, 0);
    expect((await write("DELETE", `/api/recipes/${encodeURIComponent(ids.recipe)}/ingredients/5`, session!)).status).toBe(404);
    expect((await write("PATCH", "/api/recipes/recipe:nope", session!, { servings: 2 })).status).toBe(404);
  });

  it("saves a meal from the diary and logs all of it again", async () => {
    const { session } = await signIn(SAM);
    await aDay(session!);
    const { meals } = await get("/api/meals", session!);
    expect(meals).toMatchObject([{ name: "Usual breakfast" }]);
    expect(meals[0].items).toHaveLength(2);
    const tomorrow = shift(TODAY(), 1);
    expect((await write("POST", `/api/meals/${meals[0].id}/log`, session!, { day: tomorrow, meal: "breakfast" })).status).toBe(201);
    expect(Math.abs((await get(`/api/day?day=${tomorrow}`, session!)).meals[0].kcal - meals[0].kcal)).toBeLessThanOrEqual(1);
    expect((await write("DELETE", `/api/meals/${meals[0].id}`, session!)).status).toBe(200);
    expect((await get("/api/meals", session!)).meals).toEqual([]);
  });
});

describe("the body, the plan and the coach", () => {
  it("the first questions set the plan, and the targets follow", async () => {
    const { session } = await signIn(SAM);
    const res = await write("POST", "/api/setup", session!, { goal: "lose", rateKg: 0.5, targetKg: 68, sex: "male", birthDate: "1990-06-01", heightCm: 180, weightKg: 80, activity: "light", preset: "highProtein", coach: true });
    expect(res.status).toBe(200);
    const { settings, targets } = await res.json();
    expect(settings.onboarded).toBe(true);
    expect(settings.plan).toMatchObject({ sex: "male", heightCm: 180, goal: { kind: "lose", rateKg: 0.5, targetKg: 68 }, mode: "coach" });
    // Mifflin-St Jeor: 10 × 80 + 6.25 × 180 − 5 × age + 5, × 1.375, − 550 a day for half a kilo a week
    expect(targets.bmr).toBeGreaterThan(1650);
    expect(targets.kcal).toBeLessThan(targets.tdee);
    expect(targets.protein).toBeGreaterThan(120);
    const plan = await get("/api/plan", session!);
    expect(plan).toMatchObject({ goal: { kind: "lose" }, mode: "coach", checkin: { applied: false } });
    expect(typeof plan.checkin.kcal).toBe("number");
    expect((await write("POST", "/api/checkin/apply", session!)).status).toBe(200);
    expect((await get("/api/plan", session!)).checkin.applied).toBe(true);
    expect((await write("PATCH", "/api/settings", session!, { proteinPct: 90 })).status).toBe(400);
    expect((await write("PATCH", "/api/settings", session!, { mode: "manual", manualKcal: 2100 })).status).toBe(200);
    expect((await get(`/api/day?day=${TODAY()}`, session!)).targets.kcal).toBe(2100);
  });

  it("history: intake, weight and its trend over the range", async () => {
    const { session } = await signIn(SAM);
    const today = TODAY();
    for (let i = 13; i >= 0; i--) {
      const day = shift(today, -i);
      await write("POST", "/api/log", session!, { day, meal: "lunch", items: [{ name: "Lunch", nutrients: { kcal: 2000, protein: 120 } }] });
      await write("POST", "/api/weights", session!, { day, kg: 80 - i * 0.05 });
    }
    const h = await get("/api/history?days=30", session!);
    expect(h.days).toHaveLength(30);
    expect(h.days.at(-1)).toMatchObject({ day: today, kcal: 2000 });
    expect(h.averages).toMatchObject({ kcal: 2000, loggedDays: 14 });
    expect(h.weight.trendEnd).toBeGreaterThan(h.weight.trendStart);
    const n = await get(`/api/nutrients?day=${today}&span=week`, session!);
    expect(n.rows.find((r: { id: string }) => r.id === "protein")).toMatchObject({ amount: 120 });
  });

  it("nutrients against their targets, with the foods that gave them", async () => {
    const { session } = await signIn(SAM);
    await aDay(session!);
    const n = await get(`/api/nutrients?day=${TODAY()}&span=day`, session!);
    const iron = n.rows.find((r: { id: string }) => r.id === "iron");
    expect(iron.target).toBe(18);
    expect(iron.top[0].name).toMatch(/Oats|Overnight oats/);
    const sodium = n.rows.find((r: { id: string }) => r.id === "sodium");
    expect(sodium.limit).toBe(true);
  });

  it("weights, measurements with a body fat estimate, progress photos kept for their owner only", async () => {
    const sam = await signIn(SAM);
    const ana = await signIn(ANA);
    const day = TODAY();
    await write("PATCH", "/api/settings", sam.session!, { sex: "male", heightCm: 180 });
    expect((await write("POST", "/api/weights", sam.session!, { day, kg: 500 })).status).toBe(400);
    await write("POST", "/api/weights", sam.session!, { day, kg: 80, bodyFat: null });
    expect((await get("/api/weights", sam.session!)).weights).toEqual([{ day, kg: 80, bodyFat: null, note: null }]);
    await write("POST", "/api/measurements", sam.session!, { day, values: { waist: 86, neck: 38, hips: null } });
    const body = await get("/api/body", sam.session!);
    expect(body.latest).toMatchObject({ waist: { cm: 86, day }, neck: { cm: 38, day } });
    expect(body.bodyFat).toBeGreaterThan(10);
    expect(body.bodyFat).toBeLessThan(25);
    expect((await upload("/api/progress-photos", sam.session!, { photo: png(), pose: "side", day })).status).toBe(201);
    expect((await upload("/api/progress-photos", sam.session!, { photo: new File(["hello"], "x.jpg", { type: "image/jpeg" }), day })).status).toBe(400);
    const [photo] = (await get("/api/body", sam.session!)).photos;
    expect(photo).toMatchObject({ day, pose: "side" });
    const mine = await app.request(photo.url, { headers: { cookie: sam.session! } });
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-type")).toBe("image/png");
    expect(mine.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await app.request(photo.url, { headers: { cookie: ana.session! } })).status).toBe(404);
    expect((await write("DELETE", `/api/progress-photos/${photo.id}`, ana.session!)).status).toBe(404);
    expect((await write("DELETE", `/api/progress-photos/${photo.id}`, sam.session!)).status).toBe(200);
    expect((await write("DELETE", `/api/weights/${day}`, sam.session!)).status).toBe(200);
  });

  it("exports the diary and the weights as CSV, safe to open in a spreadsheet", async () => {
    const { session } = await signIn(SAM);
    await write("POST", "/api/log", session!, { items: [{ name: "=HYPERLINK(\"x\")", nutrients: { kcal: 100 } }] });
    const res = await app.request("/api/export/diary.csv", { headers: { cookie: session! } });
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("nutrition-diary.csv");
    const text = await res.text();
    expect(text.split("\n")[0]).toContain("day,meal,time,name");
    expect(text).toContain("'=HYPERLINK");
    expect((await app.request("/api/export/weights.csv", { headers: { cookie: session! } })).status).toBe(200);
    expect((await app.request("/api/export/other.csv", { headers: { cookie: session! } })).status).toBe(404);
  });
});

describe("fasting", () => {
  it("starts at the time they say in their own zone, shows outside the app, and ends", async () => {
    const { session } = await signIn(SAM);
    await get("/api/day?tz=Asia/Tokyo", session!); // a screen says where they are
    const yesterday = shift(TODAY(), -1);
    const started = await (await write("POST", "/api/fast/start", session!, { hours: 48, startedAt: `${yesterday}T06:30:00` })).json();
    expect(started.startedAt).toBe(Date.parse(`${yesterday}T06:30:00+09:00`));
    expect((await write("POST", "/api/fast/start", session!, { hours: 16 })).status).toBe(400);
    const live = (await get("/api/live", session!)) as LiveDocument;
    expect(validateLive(live).errors).toEqual([]);
    expect(live.activity).toMatchObject({ title: "Fasting", timer: { since: started.startedAt, running: true, total: 48 * 3_600_000 }, actions: [{ id: "end", path: "/api/fast/end" }] });
    expect(live.alerts).toMatchObject([{ at: started.startedAt + 48 * 3_600_000, title: "Fast complete" }]);
    expect((await get(`/api/day?day=${TODAY()}`, session!)).fast).toMatchObject({ startedAt: started.startedAt, targetHours: 48 });
    expect((await write("POST", "/api/fast/end", session!)).status).toBe(200);
    expect(((await get("/api/live", session!)) as LiveDocument).activity).toBeNull();
    const { fasts } = await get("/api/fasts", session!);
    expect(fasts).toMatchObject([{ targetHours: 48, reached: false }]);
    expect((await write("DELETE", `/api/fasts/${fasts[0].id}`, session!)).status).toBe(200);
    expect((await write("POST", "/api/fast/end", session!)).status).toBe(404);
  });
});

describe("storage", () => {
  it("keeps each person's diary in their own folder, and nobody else's", async () => {
    const sam = await signIn(SAM);
    const ana = await signIn(ANA);
    const ids = await aDay(sam.session!);
    expect(existsSync(dbOf("sam"))).toBe(true);
    expect(existsSync(join(dirs.users, "sam", "Nutrition", "Photos"))).toBe(true);
    expect(JSON.stringify(await get(`/api/day?day=${TODAY()}`, ana.session!))).not.toContain("Sandwich");
    expect((await write("DELETE", `/api/entries/${ids.quick}`, ana.session!)).status).toBe(404);
    expect((await screen(`/api/ui/entry/${ids.quick}`, ana.session!)).res.status).toBe(404);
    expect((await app.request(`/api/foods/${encodeURIComponent(ids.food)}`, { headers: { cookie: ana.session! } })).status).toBe(404);
    expect((await write("POST", "/api/copy", ana.session!, { entryIds: [ids.quick], to: { day: TODAY() } })).status).toBe(404);
  });

  it("refuses a write from another site, or without the renderers' header", async () => {
    const { session } = await signIn(ANA);
    const body = JSON.stringify({ items: [{ name: "x", nutrients: { kcal: 1 } }] });
    const cross = await app.request("/api/log", { method: "POST", body, headers: { cookie: session!, origin: "https://evil.example", "x-ownwing-ui": "1", "content-type": "application/json" } });
    expect(cross.status).toBe(403);
    expect(await cross.text()).toBe("forbidden");
    const plain = await app.request("/api/log", { method: "POST", body, headers: { cookie: session!, origin: ORIGIN, "content-type": "application/json" } });
    expect(plain.status).toBe(403);
    expect((await get(`/api/day`, session!)).entryCount).toBe(0);
    expect((await write("POST", "/api/log", session!, JSON.parse(body))).status).toBe(201);
  });
});

describe("the phone (POST /api/auth/phone and the JSON API)", () => {
  /** An OwnWing token as OwnWing's token exchange mints it for the phone: amr ["device"], no nonce. */
  const deviceToken = (claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return id.sign({ aud: "nutrition", auth_time: now - 30, ...SAM, amr: ["device"], ...claims }, now);
  };
  const exchange = (token: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
    app.request("/api/auth/phone", { method: "POST", body: JSON.stringify({ token, deviceName: "Sam's iPhone" }), headers });
  const api = (method: string, path: string, bearer: string, body?: unknown) =>
    app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: `Bearer ${bearer}`, "x-ownwing-ui": "1", "content-type": "application/json" } });
  const fixtureUrl = (name: string) => new URL(`../contract/${name}`, import.meta.url);
  /** The contract's fixtures are real answers: `NUTRITION_WRITE_FIXTURES=1 npx vitest run test/app.test.ts` writes them again. */
  const fixture = (name: string, real?: unknown) => {
    if (real !== undefined && process.env.NUTRITION_WRITE_FIXTURES === "1") writeFileSync(fixtureUrl(name), JSON.stringify(real, null, 2) + "\n");
    return JSON.parse(readFileSync(fixtureUrl(name), "utf8"));
  };
  /** The same keys, all the way down (arrays: their first item): a real answer matches the fixture. */
  const shape = (v: unknown): unknown =>
    Array.isArray(v) ? [v.length ? shape(v[0]) : null] : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, shape(x)])) : v === null ? "null" : typeof v;

  it("trades a device token for a bearer session, once", async () => {
    const token = deviceToken();
    const res = await exchange(token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(shape(body)).toEqual(shape(fixture("auth-phone.json")));
    expect((await api("GET", "/api/day", body.session)).status).toBe(200);
    expect((await exchange(token)).status).toBe(401);
  });

  it("refuses a browser's token, a forged one, someone without the use role, and a form", async () => {
    expect((await exchange(deviceToken({ amr: ["passkey"] }))).status).toBe(401);
    expect((await exchange(deviceToken({ nonce: "n" }))).status).toBe(401);
    expect((await exchange(testIssuer(id.issuer).sign({ aud: "nutrition", ...SAM, amr: ["device"], auth_time: 1 }))).status).toBe(401);
    expect((await exchange(deviceToken({ aud: "photos" }))).status).toBe(401);
    expect((await exchange(deviceToken({ scope: "other" }))).status).toBe(403);
    expect((await exchange(deviceToken(), { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
  });

  it("never trades a coding agent's token (the MCP gateway's, for /mcp alone) for a session", async () => {
    for (const access of ["read", "write"]) {
      const res = await exchange(deviceToken({ ...ANA, amr: ["device"], act: { sub: "agent:ag_test", name: "Claude Code" }, access }));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: "a coding agent's token can't sign anyone in" });
    }
  });

  it("answers the day, the live document and the search in the contract's shape, with a bearer", async () => {
    const { session } = (await (await exchange(deviceToken({ ...ANA, amr: ["device"] }))).json()) as { session: string };
    const day = TODAY();
    expect((await api("POST", "/api/log", session, { day, meal: "breakfast", items: [{ foodId: "usda:169705", amount: 0.5, unit: "1 cup", note: "with cinnamon" }] })).status).toBe(201);
    await api("POST", "/api/exercise", session, { day, name: "Run", minutes: 30, kcal: 300, steps: 4000 });
    await api("POST", "/api/weights", session, { day, kg: 61.2 });
    await api("POST", "/api/fast/start", session, { hours: 16 });
    await api("PUT", `/api/days/${day}`, session, { complete: false, note: "Busy day" });
    const d = await (await api("GET", `/api/day?day=${day}`, session)).json();
    expect(shape(d)).toEqual(shape(fixture("nutrition.json", d)));
    const live = await (await api("GET", "/api/live", session)).json();
    expect(shape(live)).toEqual(shape(fixture("live.json", live)));
    expect(validateLive(fixture("live.json")).errors).toEqual([]);
    expect(existsSync(dbOf("ana"))).toBe(true);
    // the phone draws the same screens, and the same documents validate
    expect(validateDocument(await (await api("GET", "/api/ui/home", session)).json()).errors).toEqual([]);
    // a web session of the same person sees what the phone did
    const web = await signIn(ANA);
    expect((await get(`/api/day?day=${day}`, web.session!)).meals[0].entries[0].name).toBe("Oats, raw");
  });

  it("answers 401 JSON when signed out, after a revoke, and after DELETE /api/session", async () => {
    expect((await app.request("/api/day")).status).toBe(401);
    const { session } = (await (await exchange(deviceToken())).json()) as { session: string };
    await app.request("/auth/events", { method: "POST", body: JSON.stringify({ token: id.sign({ aud: "nutrition", sub: SAM.sub, evt: "revoke" }) }), headers: { "content-type": "application/json" } });
    expect((await api("GET", "/api/day", session)).status).toBe(401);
    const again = (await (await exchange(deviceToken())).json()) as { session: string };
    expect((await api("DELETE", "/api/session", again.session)).status).toBe(200);
    expect((await api("GET", "/api/day", again.session)).status).toBe(401);
  });
});

describe("search (GET /api/search, OwnWing's Home search)", () => {
  const search = (session: string, query: string) => app.request(`/api/search${query}`, { headers: { cookie: session } });

  it("finds this person's foods, recipes and what they logged, never another person's", async () => {
    const sam = await signIn(SAM);
    const ana = await signIn(ANA);
    await aDay(sam.session!);
    // oats again yesterday: what was logged shows once, the latest
    await write("POST", "/api/log", sam.session!, { day: shift(TODAY(), -1), items: [{ foodId: "usda:169705" }] });
    await write("POST", "/api/log", ana.session!, { items: [{ name: "Ana's secret oats", nutrients: { kcal: 300 } }] });
    const res = await search(sam.session!, "?q=OATS&limit=10");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { app: string; items: { id: string; title: string; kind: string; url: string }[] };
    expect(body.app).toBe("nutrition");
    expect(body.items.map((i) => [i.kind, i.title])).toEqual([["recipe", "Overnight oats"], ["entry", "Overnight oats"], ["entry", "Oats, raw"]]);
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body.items[0]!.url).toBe(`/?entry=${encodeURIComponent(`/api/ui/recipe?id=${encodeURIComponent(body.items[0]!.id)}`)}`);
    expect(body.items[2]!.url).toBe(`/?entry=${encodeURIComponent(`/api/ui/entry/${body.items[2]!.id}`)}`);
  });

  it("answers no items for an empty query, honours the limit, needs a session, and matches the fixture", async () => {
    const ana = await signIn(ANA);
    for (const n of [1, 2, 3]) await write("POST", "/api/log", ana.session!, { items: [{ name: `Soup ${n}`, nutrients: { kcal: 100 } }] });
    expect(await (await search(ana.session!, "?q=")).json()).toEqual({ app: "nutrition", items: [] });
    expect(((await (await search(ana.session!, "?q=soup&limit=2")).json()) as { items: unknown[] }).items).toHaveLength(2);
    expect((await app.request("/api/search?q=soup")).status).toBe(401);
    const body = await (await search(ana.session!, "?q=soup")).json();
    if (process.env.NUTRITION_WRITE_FIXTURES === "1") writeFileSync(new URL("../contract/search.json", import.meta.url), JSON.stringify(body, null, 2) + "\n");
    const fixture = JSON.parse(readFileSync(new URL("../contract/search.json", import.meta.url), "utf8"));
    const keys = (v: { app: string; items: Record<string, unknown>[] }) => [Object.keys(v).sort(), Object.keys(v.items[0]!).sort()];
    expect(keys(body)).toEqual(keys(fixture));
  });
});

describe("notifications", () => {
  it("the manifest declares what Nutrition posts, and the renderer draws its Notifications place", async () => {
    const manifest = JSON.parse(readFileSync(new URL("../ownwing-extension.json", import.meta.url), "utf8"));
    expect(manifest.notifications).toEqual({ kinds: { "fast.done": "When a fast reaches its goal" } });
    const { session } = await signIn(SAM);
    expect(await (await app.request("/__ow/config", { headers: { cookie: session! } })).json()).toMatchObject({ notifications: true });
    // who Sam is at OwnWing is kept at sign-in: a fast that ends unseen can still be told to them
    expect((await get("/api/settings", session!)).sub).toBe(SAM.sub);
  });

  it("tells the person in their language when a fast reaches its goal, and nothing when they turned Nutrition off", async () => {
    notePerson = { locale: "fr", on: true };
    const sam = await signIn(SAM);
    await write("POST", "/api/fast/start", sam.session!, { hours: 1, startedAt: Date.now() - 3_600_000 + 60 });
    await until(() => notes.some((n) => n.method === "POST"));
    const posted = notes.find((n) => n.method === "POST")!.body!;
    expect(posted).toMatchObject({ sub: SAM.sub, kind: "fast.done", url: "/", key: "fast" });
    const fr = catalog("fr");
    expect(posted.title).toBe(fr["nutrition.alert.fast_done"] ?? "Fast complete");
    notes = [];
    notePerson = { locale: "en", on: false };
    const ana = await signIn(ANA);
    await write("POST", "/api/fast/start", ana.session!, { hours: 1, startedAt: Date.now() - 3_600_000 + 60 });
    await until(() => notes.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    expect(notes.map((n) => n.method)).toEqual(["GET"]);
  });

  it("wakes again for a fast that was going when the server stopped", async () => {
    const sam = await signIn(SAM);
    await write("POST", "/api/fast/start", sam.session!, { hours: 1, startedAt: Date.now() - 3_600_000 + 150 });
    app.close();
    app = createApp(configFromEnv(envOf({ NUTRITION_WEB: web })), { fetch: fakeFetch, catalog: testCatalog() });
    await until(() => notes.some((n) => n.method === "POST" && n.body?.kind === "fast.done"));
  });

  it("relays its own Notifications place for the session's person only", async () => {
    const { session } = await signIn(SAM);
    expect((await app.request("/api/notifications")).status).toBe(401);
    const list = await app.request("/api/notifications?limit=20&sub=owner", { headers: { cookie: session! } });
    expect(await list.json()).toEqual({ items: [], unread: 0, apps: [], next: null });
    expect(notes.at(-1)!.url).toBe(`http://id:3000/internal/notifications?sub=${SAM.sub}&limit=20`);
    // a write needs the renderers' header, like every other
    expect((await app.request("/api/notifications/read", { method: "POST", body: "{}", headers: { cookie: session!, origin: ORIGIN } })).status).toBe(403);
    expect((await write("POST", "/api/notifications/read", session!, {})).status).toBe(200);
    expect(notes.at(-1)!.body).toEqual({ sub: SAM.sub });
    expect((await write("POST", "/api/notifications/clear", session!, { ids: ["n_abcdefghijklmnop"] })).status).toBe(200);
    expect(notes.at(-1)).toMatchObject({ url: "http://id:3000/internal/notifications/clear", body: { sub: SAM.sub, ids: ["n_abcdefghijklmnop"] } });
    expect((await write("POST", "/api/notifications/nope", session!, {})).status).toBe(404);
  });
});
