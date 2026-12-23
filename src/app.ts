import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { ReplayCache, SignIn, STATE_COOKIE, eventAction, hasScope, ownwingLocale, ownwingTheme, safeNext, verifyOwnWingEvent, verifyOwnWingToken } from "@ownwing/sdk";
import type { Translator } from "@ownwing/sdk/i18n";
import { ZodError, z } from "zod";
import { notificationsRoutes, notifier } from "@ownwing/sdk/notify";
import { rank, searchAnswer, searchQuery } from "@ownwing/sdk/search";
import { serve, serveLive, type ScreenDocument } from "@ownwing/sdk/ui";
import { webRenderer } from "@ownwing/sdk/ui/host";
import type { Config } from "./config.js";
import { translatorFor } from "./i18n.js";
import { DB_FILE } from "./db.js";
import { addDays } from "./expenditure.js";
import { Catalog, type Food } from "./foods.js";
import { liveDocument } from "./live.js";
import { createNutritionMcp } from "./mcp.js";
import { HealthInput } from "./health.js";
import { fastDone } from "./notify.js";
import { isNutrientId, scale } from "./nutrients.js";
import { OffBusyError, OffUnavailableError, OpenFoodFacts } from "./off.js";
import { problemPage, type Problem } from "./pages.js";
import { activity, applyCheckIn, daySummary, exportCsv, history, nutrientsReport, targetsOn, weeklyCheckIn } from "./reports.js";
import { EntryPatch, FoodInput, ItemInput, LogInput, MEASUREMENTS, Nutrition, NutritionError, PlanItemInput, PrepInput, RecipeInput, SettingsPatch, mealAt, photoKind, systemClock, type Clock, type MyFood, type ShoppingFor } from "./service.js";
import { ADD_TABS, addScreen, barcodeScreen, barcodeUnknown, exerciseScreen, fastScreen, foodFormScreen, foodScreen, noteScreen, quickScreen, recipeEditScreen, saveMealScreen, weightScreen, type AddTab, type Where } from "./screens/food.js";
import { TABS, homeScreen } from "./screens/home.js";
import { activityScreen, aiScreen, fastsScreen, mealsEditScreen, measureScreen, microsScreen, nutrientScreen, nutrientsScreen, photoScreen, scheduleScreen, setupScreen } from "./screens/insights.js";
import { unitsOf, workoutName } from "./screens/kit.js";
import { mealPlanScreen, planAddScreen, savedMealScreen, shoppingScreen, stepsScreen } from "./screens/meals.js";
import { prepAddScreen, prepItemScreen, prepScreen } from "./screens/prep.js";
import { recipePhotoScreen, recipePlanScreen, recipeScreen, recipeStepsScreen } from "./screens/recipes.js";
import { ideaOf } from "./ideas.js";
import { editSteps, parseSteps, stepsText } from "./prep.js";
import { SESSION_COOKIE, SESSION_SECONDS, Sessions, type Session } from "./sessions.js";
import { navyBodyFat } from "./targets.js";

/** The launcher icon (manifest `launcher.icon`), served at /icon.svg too. */
const ICON = readFileSync(new URL("../icon.svg", import.meta.url), "utf8");

/** The role every action here needs (the manifest's `auth.roles`). */
const ROLE = "use";

/**
 * Nutrition, as a Hono app. `deps.fetch` lets the tests stand in for OwnWing (its token endpoint and its notifications)
 * and Open Food Facts, `deps.clock` for the time; `deps.catalog` for the food database (the tests' own).
 */
export function createApp(config: Config, deps: { fetch?: typeof fetch; clock?: Clock; catalog?: Catalog } = {}) {
  const replay = new ReplayCache(); // spent token ids: sign-ins and events alike are single use
  const signIn = new SignIn({ ...config.signIn, replay, fetch: deps.fetch });
  const sessions = new Sessions();
  const clock = deps.clock ?? systemClock;
  // the shared food database: the generic foods built into the image, and the products Open Food Facts answered (kept)
  const catalog = deps.catalog ?? new Catalog(config.catalogFile, join(config.dataDir, "products.db"));
  const off = config.off.enabled ? new OpenFoodFacts({ baseUrl: config.off.baseUrl, userAgent: config.off.userAgent, fetch: deps.fetch, now: () => clock.now() }) : null;
  const nutrition = new Nutrition(config.usersDir, catalog, off ? { lookup: (code) => off.lookup(code), search: (q) => off.search(q, 20) } : {}, clock);
  const mcp = createNutritionMcp(config, nutrition);
  // a change tells the agents watching it (MCP) and every open screen of that person (`events`: /api/ui/events)
  const watchers = new Map<string, Set<() => void>>();
  // OwnWing's notifications (packages/contracts/notifications/README.md; the manifest's `notifications.kinds`): a fast
  // that reaches its goal is told to its person, in their language, server to server with no key (OwnWing knows
  // Nutrition by its address); their Notifications place reads through `/api/notifications` below
  const notify = notifier({ ownwing: config.ownwingInternal, fetch: deps.fetch });
  const relayNotifications = notificationsRoutes(notify);
  const alarms = new Map<string, ReturnType<typeof setTimeout>>();
  /** The one alarm per person: their fast's end (set again whenever their fast changes, and when the server starts). */
  const armFast = (usr: string) => {
    clearTimeout(alarms.get(usr));
    alarms.delete(usr);
    const f = nutrition.currentFast(usr);
    if (!f || f.endsAt <= clock.now()) return;
    const timer = setTimeout(() => {
      alarms.delete(usr);
      const now = nutrition.currentFast(usr);
      if (!now || now.id !== f.id) return;
      if (now.endsAt > clock.now()) return armFast(usr);
      const { sub } = nutrition.settings(usr);
      if (sub) void notify.notify(sub, async (locale) => fastDone(await translatorFor(locale, undefined), now.targetHours));
    }, Math.min(f.endsAt - clock.now(), 2_000_000_000));
    timer.unref?.();
    alarms.set(usr, timer);
  };
  nutrition.onChange = (change) => {
    mcp.notify(change);
    if (change.what === "fast") armFast(change.usr);
    for (const w of watchers.get(change.usr) ?? []) w();
  };
  // the fasts that were going when the server stopped: each wakes at its end again
  if (config.usersDir !== ":memory:")
    try {
      for (const usr of readdirSync(config.usersDir))
        if (existsSync(join(config.usersDir, usr, "Nutrition", DB_FILE)))
          try {
            armFast(usr);
          } catch (e) {
            console.warn(`[nutrition] couldn't read ${usr}'s fast: ${(e as Error).message}`);
          }
    } catch {
      // no users folder yet: nothing to arm
    }
  // the web renderer (the SDK's prebuilt one, `NUTRITION_WEB`): Nutrition serves it at its root and has no web code of its own
  const web = webRenderer({ dir: config.webDir, entry: config.uiEntry, accessory: config.uiAccessory, live: config.uiLive, notifications: config.notifications, app: config.app });
  const secure = config.publicUrl.startsWith("https://");
  const origin = new URL(config.publicUrl).origin;
  const app = new Hono<{ Variables: { session: Session } }>();

  if (!signIn.ready) console.warn("[nutrition] OWNWING_ID_PUBLIC_KEY is not set: every sign-in is refused until it is");

  // every answer (the renderer's page, the problem pages, the API): never framed by another site, no plugins, its own base
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("content-security-policy")) c.res.headers.set("Content-Security-Policy", web.csp);
  });

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/icon.svg", (c) => c.body(ICON, 200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" }));

  // ───── MCP: coding agents, through OwnWing's MCP gateway (src/mcp.ts; manifest `mcp`). Its own token check, no session.

  app.all(config.mcpPath, (c) => mcp.handle(c.req.raw));

  // ───── 1. Sign-in: OpenID Connect, code + PKCE, with OwnWing (the SDK does the protocol)

  // Where a person goes when Nutrition can't let them in: OwnWing, which lists their apps.
  const ownwing = `${config.signIn.url}/`;

  /** The words for this request: the person's language (the session's, from OwnWing), else the
   * browser's (src/i18n.ts; the ownwing-i18n skill). */
  const tr = (c: Context, locale?: string | null) => translatorFor(locale, c.req.header("accept-language"));

  app.get("/auth/login", async (c) => {
    if (!signIn.ready) {
      const t = await tr(c);
      return c.html(problemPage(t, notSetUp(t)), 500);
    }
    const prompt = c.req.query("prompt") === "login" ? "login" : undefined;
    const { url, cookie } = signIn.begin(safeNext(c.req.query("next")), { prompt });
    setCookie(c, STATE_COOKIE.name, cookie, { path: STATE_COOKIE.path, httpOnly: true, secure, sameSite: "Lax", maxAge: STATE_COOKIE.maxAge });
    return c.redirect(url, 302);
  });

  app.get("/auth/callback", async (c) => {
    const pending = getCookie(c, STATE_COOKIE.name);
    deleteCookie(c, STATE_COOKIE.name, { path: STATE_COOKIE.path, secure });
    const r = await signIn.finish({ code: c.req.query("code"), state: c.req.query("state"), iss: c.req.query("iss"), error: c.req.query("error") }, pending);
    if (!r.ok) {
      if (r.relogin) return c.redirect(r.relogin, 302);
      console.warn(`[nutrition] sign-in refused: ${r.reason}`);
      // the reason is for the log (it can name OwnWing's inner address); the person gets a page
      const t = await tr(c);
      return c.html(problemPage(t, r.status === 403 ? noAccess(t, ownwing) : refused(t, r.status)), r.status);
    }
    const { claims } = r;
    // 2. Roles: the token's `scope` holds this person's roles here (the manifest's `auth.roles`)
    if (!hasScope(claims, ROLE) || !claims.usr) {
      const t = await tr(c, ownwingLocale(claims.locale));
      return c.html(problemPage(t, noAccess(t, ownwing)), 403);
    }
    nutrition.seen(claims.usr, null, claims.sub); // who they are at OwnWing: a fast that ends unseen is told to them
    const id = sessions.start({
      sub: claims.sub, usr: claims.usr, name: claims.name ?? claims.usr, roles: claims.scope.split(" "),
      theme: ownwingTheme(claims.theme) ?? "system", locale: ownwingLocale(claims.locale) ?? null,
    });
    setCookie(c, SESSION_COOKIE, id, { path: "/", httpOnly: true, secure, sameSite: "Lax", maxAge: SESSION_SECONDS });
    return c.redirect(r.next, 302);
  });

  /** "Your OwnWing account" and "All apps" (the renderer's avatar menu): OwnWing's own pages, through our address. */
  app.get("/auth/account", (c) => c.redirect(`${config.signIn.url}/account`, 302));
  app.get("/auth/apps", (c) => c.redirect(`${config.signIn.url}/`, 302));
  app.post("/auth/logout", async (c) => {
    if (!sameOrigin(c)) return forbidden(c);
    sessions.end(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure });
    return c.redirect(signIn.logoutUrl(), 303); // out of OwnWing too, then back here
  });

  // ───── 3. Events: OwnWing tells us, server to server, when someone is signed out or changes light/dark or language

  app.post("/auth/events", async (c) => {
    // JSON only: a form on another site can't post here without a preflight
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ ok: false, error: "JSON only" }, 415);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown } | null;
    if (!signIn.ready || typeof body?.token !== "string") return c.json({ ok: false, error: "no token" }, 400);
    const { publicKey, issuer, clientId } = config.signIn;
    const r = verifyOwnWingEvent(body.token, { publicKey: publicKey!, issuer, audience: clientId, replay });
    if (!r.ok) return c.json({ ok: false, error: r.reason }, 401);
    const action = eventAction(r.event);
    if (action.kind === "revoke") sessions.endAll(action.sub);
    if (action.kind === "prefs") sessions.setPrefs(action.sub, action.theme, action.locale);
    return c.json({ ok: true }); // an event we don't know is verified, then ignored
  });

  // ───── The phone's sign-in: OwnWing's iPhone and Android apps trade a five-minute OwnWing token for a session

  app.post("/api/auth/phone", async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ ok: false, error: "JSON only" }, 415);
    const body = (await c.req.json().catch(() => null)) as { token?: unknown; deviceName?: unknown } | null;
    if (!signIn.ready || typeof body?.token !== "string") return c.json({ ok: false, error: "no token" }, 400);
    const { publicKey, issuer, clientId } = config.signIn;
    // the phone's kind of token: no nonce, amr ["device"] (packages/contracts/auth/README.md § OwnWing token); the SDK
    // refuses a coding agent's (`act`): that one is for /mcp alone, never a session
    const r = verifyOwnWingToken(body.token, { publicKey: publicKey!, issuer, audience: clientId, nonce: null, replay });
    if (!r.ok) return c.json({ ok: false, error: r.reason }, 401);
    const { claims } = r;
    if (!hasScope(claims, ROLE) || !claims.usr) return c.json({ ok: false, error: "no access" }, 403);
    const device = typeof body.deviceName === "string" ? body.deviceName.trim().slice(0, 80) : "";
    nutrition.seen(claims.usr, null, claims.sub);
    const id = sessions.start({
      sub: claims.sub, usr: claims.usr, name: claims.name ?? claims.usr, roles: claims.scope.split(" "),
      theme: ownwingTheme(claims.theme) ?? "system", locale: ownwingLocale(claims.locale) ?? null, device: device || null,
    });
    // a bearer for the app (it keeps it in the keychain): the same kind of session a browser keeps in its cookie
    return c.json({ ok: true, session: id, expiresIn: SESSION_SECONDS });
  });

  // ───── The app itself: everything below needs a session

  app.use("*", async (c, next) => {
    // a browser's cookie, or the phone's bearer (from /api/auth/phone)
    const bearer = bearerOf(c);
    const s = sessions.get(bearer ?? getCookie(c, SESSION_COOKIE));
    if (!s) {
      if (c.req.path.startsWith("/api/")) return c.json({ ok: false, error: "signed out" }, 401);
      return c.redirect(`/auth/login?next=${encodeURIComponent(c.req.method === "GET" ? c.req.path : "/")}`, 302);
    }
    // the role, on every request too (a session outlives nothing: a role change sends `revoke`)
    if (!s.roles.includes(ROLE)) return c.json({ ok: false, error: "no access" }, 403);
    // a write comes with the renderers' header (a form on another site can't send it), and a browser's from our own address
    // only (another site can't send the phone's bearer)
    if (c.req.method !== "GET" && (c.req.header("x-ownwing-ui") !== "1" || (!bearer && !sameOrigin(c)))) return forbidden(c);
    c.set("session", s);
    await next();
  });

    // ───── The JSON API: what the screens, the live controls and anything else read (contract/), on the one service layer

  const usr = (c: Context) => (c.get("session") as Session).usr;
  const param = (c: Context, name: string) => c.req.param(name) ?? "";
  /** A screen or source says where the person is (`?tz=`, else the renderers' header): kept for the day's boundaries. */
  const seen = (c: Context) => {
    const tz = c.req.query("tz") ?? c.req.header("x-ownwing-time-zone") ?? null;
    if (tz) nutrition.seen(usr(c), tz);
  };
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const dayOf = (c: Context, v: string | undefined = c.req.query("day")) => (v && DAY.test(v) ? v : nutrition.today(usr(c)));
  const json = async (c: Context): Promise<unknown> => c.req.json().catch(() => null);
  /** A route that writes or reads: errors become the person's words (the renderers toast `error`). */
  const route =
    (fn: (c: Context) => Response | Promise<Response>) =>
    async (c: Context): Promise<Response> => {
      try {
        return await fn(c);
      } catch (e) {
        return failed(c, e);
      }
    };

  /** A food as the lists show it: its first serving and the calories in it. */
  const foodItem = (f: Food) => {
    const serving = f.servings[0] ?? { label: "100 g", grams: 100 };
    return { id: f.id, name: f.name, brand: f.brand, source: f.source, serving, kcalPerServing: Math.round(((f.per100.kcal ?? 0) * serving.grams) / 100) };
  };

  /** An instant from a screen: epoch ms, an ISO instant, or the person's wall clock ("2026-12-20T07:30:00") in their zone. */
  const instantOf = (v: unknown, tz: string): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v !== "string" || !v) return undefined;
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(v)) return Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return undefined;
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
    const offset = (at: number) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at;
    };
    const guess = wall - offset(wall);
    return wall - offset(guess);
  };

  app.get("/api/day", route(async (c) => {
    seen(c);
    const d = daySummary(nutrition, usr(c), dayOf(c));
    const h = d.exercise.health;
    if (!h?.workouts.length) return c.json(d);
    // the phone names a workout by its kind: said in the person's language
    const t = await tr(c, c.get("session").locale);
    return c.json({ ...d, exercise: { ...d.exercise, health: { ...h, workouts: h.workouts.map((w) => ({ ...w, name: workoutName(t, w.type) })) } } });
  }));

  // ── Foods

  app.get("/api/foods/search", route((c) => c.json({ items: nutrition.search(usr(c), (c.req.query("q") ?? "").slice(0, 120)).map(foodItem) })));

  app.get("/api/foods/list", route((c) => {
    const who = usr(c);
    const tab = c.req.query("tab");
    const out = { entries: [] as unknown[], foods: [] as unknown[], meals: [] as unknown[] };
    if (tab === "frequent") out.entries = nutrition.frequents(who);
    else if (tab === "favorites") out.foods = nutrition.favorites(who).map(foodItem);
    else if (tab === "mine") out.foods = nutrition.myFoods(who, "food").map(foodItem);
    else if (tab === "recipes") out.foods = nutrition.myFoods(who, "recipe").map(foodItem);
    else if (tab === "meals") out.meals = nutrition.savedMeals(who);
    else out.entries = nutrition.recents(who);
    return c.json(out);
  }));

  app.post("/api/foods/remote", route(async (c) => {
    const { q } = z.object({ q: z.string().trim().min(2).max(120) }).parse(await json(c));
    if (!off) throw new NutritionError("unavailable");
    return c.json({ items: (await nutrition.searchRemote(q)).map(foodItem) });
  }));

  app.get("/api/foods/:id", route((c) => {
    const who = usr(c);
    const f = nutrition.food(who, param(c, "id"));
    if (!f) throw new NutritionError("not_found");
    const serving = f.servings[0] ?? { label: "100 g", grams: 100 };
    return c.json({ ...f, favorite: nutrition.isFavorite(who, f.id), perServing: scale(f.per100, serving.grams / 100), ingredients: "ingredients" in f ? f.ingredients : null });
  }));

  app.post("/api/foods", route(async (c) => c.json(nutrition.createFood(usr(c), FoodInput.parse(await json(c)), "app"), 201)));
  app.put("/api/foods/:id", route(async (c) => c.json(nutrition.updateFood(usr(c), param(c, "id"), FoodInput.parse(await json(c))))));
  app.delete("/api/foods/:id", route((c) => {
    nutrition.archiveFood(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));
  app.post("/api/foods/:id/favorite", route(async (c) => {
    const { on } = z.object({ on: z.boolean() }).parse(await json(c));
    nutrition.setFavorite(usr(c), param(c, "id"), on);
    return c.json({ ok: true, favorite: on });
  }));

  // ── The diary

  app.post("/api/log", route(async (c) => c.json({ entries: nutrition.log(usr(c), LogInput.parse(await json(c)), "app") }, 201)));
  app.patch("/api/entries/:id", route(async (c) => c.json(nutrition.updateEntry(usr(c), param(c, "id"), EntryPatch.parse(await json(c))))));
  app.delete("/api/entries/:id", route((c) => c.json({ ok: true, deleted: nutrition.deleteEntries(usr(c), [param(c, "id")]) })));
  app.post("/api/entries/delete", route(async (c) => {
    const { ids } = z.object({ ids: z.array(z.string().max(40)).min(1).max(200) }).parse(await json(c));
    return c.json({ ok: true, deleted: nutrition.deleteEntries(usr(c), ids) });
  }));
  const To = z.object({ day: z.string().regex(DAY), meal: z.string().max(24).optional() });
  app.post("/api/copy", route(async (c) => {
    const body = z.union([z.object({ entryIds: z.array(z.string().max(40)).min(1).max(200), to: To }), z.object({ from: To, to: To })]).parse(await json(c));
    const entries = "entryIds" in body ? nutrition.copyEntries(usr(c), body.entryIds, body.to, "app") : nutrition.copy(usr(c), body.from, body.to, "app");
    return c.json({ entries }, 201);
  }));
  app.put("/api/days/:day", route(async (c) => {
    const d = param(c, "day");
    if (!DAY.test(d)) throw new NutritionError("invalid");
    nutrition.setDay(usr(c), d, z.object({ complete: z.boolean().nullable(), note: z.string().max(2000).nullable() }).partial().parse(await json(c)));
    return c.json({ ok: true, ...nutrition.dayFlags(usr(c), d) });
  }));

  // ── Recipes and saved meals

  const recipeOf = (who: string, raw: string): MyFood => nutrition.recipe(who, raw);
  app.post("/api/recipes", route(async (c) => c.json(nutrition.saveRecipe(usr(c), RecipeInput.parse(await json(c)), "app"), 201)));
  app.patch("/api/recipes/:id", route(async (c) => {
    const r = recipeOf(usr(c), param(c, "id"));
    const patch = RecipeInput.pick({ name: true, servings: true, yieldGrams: true, notes: true, category: true, fridgeDays: true, freezerDays: true }).extend({ stepsText: z.string().max(8000) }).partial().parse(await json(c));
    const { stepsText: typed, ...rest } = patch;
    const input = { ...nutrition.recipeAsInput(r), ...rest };
    return c.json(nutrition.saveRecipe(usr(c), typed === undefined ? input : { ...input, steps: editSteps(typed, r.cooking?.steps ?? parseSteps(r.notes).steps).slice(0, 40) }, "app", r.id));
  }));
  /** For how many portions a recipe is shown (1 to 60; else what it makes). */
  const portionsOf = (c: Context) => {
    const n = Math.round(Number(c.req.query("portions")));
    return n >= 1 && n <= 60 ? n : undefined;
  };
  app.get("/api/recipes/:id/view", route((c) => c.json(nutrition.recipeView(usr(c), param(c, "id"), portionsOf(c)))));
  app.post("/api/recipes/:id/photo", route(async (c) => {
    const r = recipeOf(usr(c), param(c, "id"));
    const { bytes } = await photoBytes(c);
    nutrition.setRecipePhoto(usr(c), r.id, bytes);
    return c.json({ ok: true }, 201);
  }));
  app.delete("/api/recipes/:id/photo", route((c) => {
    nutrition.setRecipePhoto(usr(c), param(c, "id"), null);
    return c.json({ ok: true });
  }));

  // ── The gallery, and the built-in recipes (src/ideas.ts) with their pictures

  app.get("/api/gallery", route((c) => c.json({ items: nutrition.gallery(usr(c)) })));
  app.get("/api/ideas/:slug", route((c) => c.json(nutrition.ideaView(usr(c), param(c, "slug"), portionsOf(c)))));
  app.post("/api/ideas/:slug/keep", route((c) => c.json({ id: nutrition.keepIdea(usr(c), param(c, "slug"), "app").id }, 201)));
  app.get("/api/ideas/:slug/picture", (c) => {
    const i = ideaOf(param(c, "slug"));
    const file = i && join(config.ideasDir, `${i.slug}.webp`);
    if (!file || !existsSync(file)) return c.json({ ok: false, error: "not found" }, 404);
    return c.body(readFileSync(file) as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "image/webp", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=604800" });
  });
  const creditsFile = join(config.ideasDir, "credits.json");
  const credits = (existsSync(creditsFile) ? JSON.parse(readFileSync(creditsFile, "utf8")) : {}) as Record<string, { by: string; license: string; page: string }>;
  app.post("/api/recipes/:id/ingredients", route(async (c) => {
    const r = recipeOf(usr(c), param(c, "id"));
    const item = ItemInput.omit({ note: true }).parse(await json(c));
    const input = nutrition.recipeAsInput(r);
    return c.json(nutrition.saveRecipe(usr(c), { ...input, ingredients: [...input.ingredients, item] }, "app", r.id), 201);
  }));
  app.delete("/api/recipes/:id/ingredients/:index", route((c) => {
    const r = recipeOf(usr(c), param(c, "id"));
    const input = nutrition.recipeAsInput(r);
    const i = Number(param(c, "index"));
    if (!Number.isInteger(i) || i < 0 || i >= input.ingredients.length) throw new NutritionError("not_found");
    return c.json(nutrition.saveRecipe(usr(c), { ...input, ingredients: input.ingredients.filter((_, k) => k !== i) }, "app", r.id));
  }));

  app.get("/api/meals", route((c) => c.json({ meals: nutrition.savedMeals(usr(c)) })));
  app.post("/api/meals", route(async (c) => {
    const body = z.union([z.object({ name: z.string().trim().min(1).max(80), entryIds: z.array(z.string().max(40)).min(1).max(40) }), z.object({ name: z.string().trim().min(1).max(80), day: z.string().regex(DAY), meal: z.string().max(24) })]).parse(await json(c));
    return c.json(nutrition.saveMeal(usr(c), body.name, "entryIds" in body ? { entryIds: body.entryIds } : { day: body.day, meal: body.meal }), 201);
  }));
  app.delete("/api/meals/:id", route((c) => {
    nutrition.deleteSavedMeal(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));
  app.get("/api/meals/:id", route((c) => c.json(nutrition.savedMeal(usr(c), param(c, "id")))));
  app.patch("/api/meals/:id", route(async (c) => c.json(nutrition.updateSavedMeal(usr(c), param(c, "id"), z.object({ name: z.string().trim().min(1).max(80), notes: z.string().max(4000).nullable() }).partial().parse(await json(c))))));
  app.post("/api/meals/:id/log", route(async (c) => {
    const to = z.object({ day: z.string().regex(DAY).optional(), meal: z.string().max(24).optional() }).parse((await json(c)) ?? {});
    return c.json({ entries: nutrition.logSavedMeal(usr(c), param(c, "id"), to, "app") }, 201);
  }));

  // ── The meal plan and its shopping list

  app.get("/api/meal-plan", route((c) => {
    seen(c);
    return c.json(nutrition.mealPlan(usr(c)));
  }));
  app.post("/api/meal-plan/items", route(async (c) => c.json(nutrition.addToPlan(usr(c), PlanItemInput.parse(await json(c))), 201)));
  app.delete("/api/meal-plan/items/:id", route((c) => {
    nutrition.removeFromPlan(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));
  const shoppingFor = (v: unknown): ShoppingFor => (v === "prep" ? "prep" : "week");
  app.get("/api/shopping", route((c) => c.json({ items: nutrition.shoppingList(usr(c), shoppingFor(c.req.query("list"))) })));
  app.post("/api/shopping", route(async (c) => {
    const { key, on, list } = z.object({ key: z.string().min(1).max(200), on: z.boolean(), list: z.enum(["week", "prep"]).optional() }).parse(await json(c));
    nutrition.tickShopping(usr(c), key, on, shoppingFor(list));
    return c.json({ ok: true });
  }));
  app.post("/api/shopping/clear", route(async (c) => {
    nutrition.clearShopping(usr(c), shoppingFor(((await json(c)) as { list?: unknown } | null)?.list));
    return c.json({ ok: true });
  }));

  // ── Meal prep: some days cooked at once

  app.get("/api/prep", route((c) => {
    seen(c);
    return c.json(nutrition.mealPrep(usr(c)));
  }));
  app.patch("/api/prep", route(async (c) => c.json(nutrition.changePrep(usr(c), z.object({ start: PrepInput.shape.start, days: PrepInput.shape.days, before: z.boolean(), freeze: z.boolean() }).partial().parse(await json(c))))));
  app.post("/api/prep/items", route(async (c) => c.json(nutrition.addToPrep(usr(c), z.object({ recipe: z.string().max(80) }).parse(await json(c)).recipe, "app"), 201)));
  app.patch("/api/prep/items/:id", route(async (c) => c.json(nutrition.changePrepItem(usr(c), param(c, "id"), z.object({ portions: z.number().int().min(1).max(60), meal: z.string().max(24), recipe: z.string().max(80) }).partial().parse(await json(c)), "app"))));
  app.delete("/api/prep/items/:id", route((c) => c.json(nutrition.removeFromPrep(usr(c), param(c, "id")))));
  app.post("/api/prep/from-plan", route((c) => c.json(nutrition.prepFromPlan(usr(c)))));
  app.post("/api/prep/to-plan", route((c) => c.json(nutrition.prepToPlan(usr(c), "app"))));
  app.post("/api/prep/tick", route(async (c) => {
    const { step, on } = z.object({ step: z.string().min(1).max(80), on: z.boolean() }).parse(await json(c));
    nutrition.tickPrep(usr(c), step, on);
    return c.json({ ok: true });
  }));

  // ── Water, exercise, the body

  app.post("/api/water", route(async (c) => {
    const { day, ml } = z.object({ day: z.string().regex(DAY), ml: z.number().finite().min(-5000).max(5000) }).parse(await json(c));
    nutrition.addWater(usr(c), day, ml);
    return c.json({ ok: true, ml: nutrition.water(usr(c), day) });
  }));
  app.post("/api/exercise", route(async (c) => {
    const body = z.object({ day: z.string().regex(DAY).optional(), name: z.string().trim().min(1).max(80), minutes: z.number().min(0).max(1440).nullable().optional(), kcal: z.number().min(0).max(19999), steps: z.number().int().min(0).max(200000).nullable().optional() }).parse(await json(c));
    return c.json({ id: nutrition.addExercise(usr(c), body, "app") }, 201);
  }));
  /** The person's phone sends what it reads (manifest `health`; OwnWing's packages/contracts/health/README.md). */
  app.post("/api/health", route(async (c) => c.json({ days: nutrition.saveHealth(usr(c), HealthInput.parse(await json(c))) })));
  app.delete("/api/health", route((c) => {
    nutrition.deleteHealth(usr(c));
    return c.json({ ok: true });
  }));
  app.get("/api/activity", route(async (c) => {
    seen(c);
    const who = usr(c);
    const t = await tr(c, c.get("session").locale);
    const today = nutrition.today(who);
    const a = activity(nutrition, who, addDays(today, c.req.query("span") === "month" ? -29 : -6), today);
    return c.json({ ...a, workouts: a.workouts.map((w) => ({ ...w, name: workoutName(t, w.type) })) });
  }));
  app.delete("/api/exercise/:id", route((c) => {
    nutrition.deleteExercise(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));

  app.get("/api/weights", route((c) => c.json({ weights: nutrition.weights(usr(c)) })));
  app.post("/api/weights", route(async (c) => {
    const { day, kg, bodyFat, note } = z.object({ day: z.string().regex(DAY), kg: z.number().finite().min(20).max(400), bodyFat: z.number().min(2).max(70).nullable().optional(), note: z.string().max(500).nullable().optional() }).parse(await json(c));
    nutrition.logWeight(usr(c), day, Math.round(kg * 100) / 100, bodyFat ?? null, note ?? null);
    return c.json({ ok: true }, 201);
  }));
  app.delete("/api/weights/:day", route((c) => {
    nutrition.deleteWeight(usr(c), param(c, "day"));
    return c.json({ ok: true });
  }));
  app.post("/api/measurements", route(async (c) => {
    const { day, values } = z.object({ day: z.string().regex(DAY), values: z.partialRecord(z.enum(MEASUREMENTS), z.number().min(5).max(400).nullable()) }).parse(await json(c));
    const given = Object.entries(values).filter((e): e is [(typeof MEASUREMENTS)[number], number] => typeof e[1] === "number");
    if (!given.length) throw new NutritionError("invalid");
    for (const [kind, cm] of given) nutrition.logMeasurement(usr(c), day, kind, Math.round(cm * 10) / 10);
    return c.json({ ok: true }, 201);
  }));

  /** The body at a glance (Progress): each measurement's latest, body fat (the scale's, else the Navy method's), photos, the streak, the fasts. */
  app.get("/api/body", route((c) => {
    seen(c);
    const who = usr(c);
    const latest: Record<string, { cm: number; day: string }> = {};
    for (const m of nutrition.measurements(who)) if (!latest[m.kind] || latest[m.kind].day <= m.day) latest[m.kind] = { cm: m.cm, day: m.day };
    const s = nutrition.settings(who);
    const w = nutrition.latestWeight(who);
    const navy = navyBodyFat(s.plan.sex, s.plan.heightCm, latest.waist?.cm ?? null, latest.neck?.cm ?? null, latest.hips?.cm ?? null);
    const today = nutrition.today(who);
    return c.json({
      latest,
      bodyFat: w?.bodyFat ?? (navy === null ? null : Math.round(navy * 10) / 10),
      photos: nutrition.progressPhotos(who),
      streak: daySummary(nutrition, who, today).streak,
      fasts: nutrition.fasts(who),
    });
  }));

  // ── Photos: a meal's (an agent attaches them) and progress photos, each person's own, served only to them

  const PHOTO_MAX = 15 * 1024 * 1024;
  const photoBytes = async (c: Context): Promise<{ bytes: Uint8Array; fields: Record<string, string> }> => {
    if (Number(c.req.header("content-length") ?? 0) > PHOTO_MAX + 64 * 1024) throw new NutritionError("invalid", "too large");
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.photo;
    if (!(file instanceof File) || file.size > PHOTO_MAX) throw new NutritionError("invalid");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!photoKind(bytes)) throw new NutritionError("invalid");
    const fields = Object.fromEntries(Object.entries(form ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
    return { bytes, fields };
  };
  app.post("/api/progress-photos", route(async (c) => {
    const { bytes, fields } = await photoBytes(c);
    const pose = ["front", "side", "back"].includes(fields.pose) ? fields.pose : null;
    nutrition.addProgressPhoto(usr(c), dayOf(c, fields.day), bytes, pose);
    return c.json({ ok: true }, 201);
  }));
  app.delete("/api/progress-photos/:id", route((c) => {
    nutrition.deleteProgressPhoto(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));
  app.get("/api/photos/:name", (c) => {
    const p = nutrition.photo(usr(c), param(c, "name"));
    if (!p) return c.json({ ok: false, error: "not found" }, 404);
    return c.body(p.bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": p.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" });
  });

  // ── Fasting

  app.post("/api/fast/start", route(async (c) => {
    const body = z.object({ hours: z.number().min(1).max(168).optional(), startedAt: z.union([z.number(), z.string()]).nullable().optional() }).parse((await json(c)) ?? {});
    const at = instantOf(body.startedAt, nutrition.settings(usr(c)).timeZone);
    return c.json(nutrition.startFast(usr(c), body.hours, at === undefined ? undefined : Math.min(at, clock.now())), 201);
  }));
  app.post("/api/fast/end", route((c) => {
    nutrition.endFast(usr(c));
    return c.json({ ok: true });
  }));
  app.get("/api/fasts", route((c) => c.json({ fasts: nutrition.fasts(usr(c), 100) })));
  app.delete("/api/fasts/:id", route((c) => {
    nutrition.deleteFast(usr(c), param(c, "id"));
    return c.json({ ok: true });
  }));

  /** The live activity and its alerts (manifest `ui.live`; README § 2.2): a fast that is going, in the person's language. */
  app.get("/api/live", async (c) => {
    const t = await tr(c, c.get("session").locale);
    return serveLive(liveDocument(t, nutrition.currentFast(usr(c)), clock.now()));
  });

  // ── Settings, the plan, the coach

  app.get("/api/settings", route((c) => c.json(nutrition.settings(usr(c)))));
  app.patch("/api/settings", route(async (c) => c.json(nutrition.updateSettings(usr(c), SettingsPatch.parse(await json(c))))));

  /** The first questions (or the plan's again): the goal, the body, the activity; targets follow. */
  app.post("/api/setup", route(async (c) => {
    const who = usr(c);
    const b = z
      .object({
        goal: z.enum(["lose", "maintain", "gain"]),
        rateKg: z.number().min(0).max(1.5),
        targetKg: z.number().min(20).max(400).nullable().optional(),
        sex: z.enum(["male", "female"]).nullable(),
        birthDate: z.string().regex(DAY).nullable(),
        heightCm: z.number().min(50).max(260).nullable(),
        weightKg: z.number().min(20).max(400).nullable(),
        activity: SettingsPatch.shape.activity.unwrap(),
        preset: SettingsPatch.shape.preset.unwrap(),
        coach: z.boolean(),
      })
      .parse(await json(c));
    if (b.weightKg) nutrition.logWeight(who, nutrition.today(who), Math.round(b.weightKg * 100) / 100);
    const s = nutrition.updateSettings(who, {
      goal: b.goal, rateKg: b.goal === "maintain" ? 0 : b.rateKg, targetKg: b.targetKg ?? null, sex: b.sex, birthDate: b.birthDate, heightCm: b.heightCm,
      activity: b.activity, preset: b.preset, mode: b.coach ? "coach" : "formula", onboarded: true,
    });
    return c.json({ settings: s, targets: targetsOn(nutrition, who, nutrition.today(who), s) });
  }));

  app.get("/api/history", route((c) => {
    seen(c);
    const who = usr(c);
    const days = Math.min(Math.max(Number(c.req.query("days")) || 30, 7), 730);
    const today = nutrition.today(who);
    return c.json(history(nutrition, who, addDays(today, -(days - 1)), today));
  }));

  app.get("/api/nutrients", route((c) => {
    seen(c);
    const d = dayOf(c);
    const span = c.req.query("span");
    const back = span === "week" ? 6 : span === "month" ? 29 : 0;
    const one = c.req.query("id");
    return c.json(nutrientsReport(nutrition, usr(c), addDays(d, -back), d, one && isNutrientId(one) ? one : undefined));
  }));

  app.get("/api/plan", route((c) => {
    seen(c);
    const who = usr(c);
    const s = nutrition.settings(who);
    const today = nutrition.today(who);
    const checkin = weeklyCheckIn(nutrition, who);
    const applied = nutrition.checkins(who).some((x) => x.week === checkin.week && x.applied);
    return c.json({ targets: targetsOn(nutrition, who, today, s), goal: s.plan.goal, mode: s.plan.mode, checkin: { ...checkin, applied } });
  }));
  app.post("/api/checkin/apply", route((c) => c.json(applyCheckIn(nutrition, usr(c)))));

  app.get("/api/export/:what{diary\\.csv|weights\\.csv}", (c) => {
    const what = param(c, "what") === "weights.csv" ? "weights" : "diary";
    return c.body(exportCsv(nutrition, usr(c), what), 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="nutrition-${what}.csv"`, "Cache-Control": "no-store" });
  });

  /** OwnWing's Home search (manifest `search`; contract/search.json): what this person logged, and their foods and recipes. */
  app.get("/api/search", (c) => {
    const { q, limit } = searchQuery(c.req.url);
    const who = usr(c);
    const t0 = q.trim();
    // what they logged, once per food (the latest), after their own foods and recipes
    const named = new Set<string>();
    const entries = (t0.length >= 2 ? nutrition.searchDiary(who, t0, limit * 4) : []).filter((e) => !named.has(e.name.toLowerCase()) && !!named.add(e.name.toLowerCase()));
    const mine = rank([...nutrition.myFoods(who, "food"), ...nutrition.myFoods(who, "recipe")], q, [(f) => f.name, (f) => f.brand ?? ""]);
    const hits = [
      ...mine.map((f) => ({ id: f.id, title: f.name, subtitle: f.brand ?? undefined, kind: f.kind === "recipe" ? "recipe" : "food", url: `/?entry=${encodeURIComponent(f.kind === "recipe" ? `/api/ui/recipe?id=${encodeURIComponent(f.id)}` : `/api/ui/food?id=${encodeURIComponent(f.id)}`)}` })),
      ...entries.map((e) => ({ id: e.id, title: e.name, subtitle: `${e.kcal} kcal`, kind: "entry", url: `/?entry=${encodeURIComponent(`/api/ui/entry/${e.id}`)}`, date: new Date(`${e.day}T12:00:00Z`).toISOString() })),
    ];
    return c.json(searchAnswer("nutrition", hits, limit));
  });

  /** Its own Notifications place (the web renderer's; the phones ask OwnWing directly): this person's, Nutrition's only,
   * relayed to OwnWing (`GET /api/notifications`, `POST /api/notifications/read|clear`; contract/README.md). */
  app.on(["GET", "POST"], ["/api/notifications", "/api/notifications/*"], async (c) => (await relayNotifications(c.req.raw, c.get("session").sub)) ?? c.notFound());

  /** The phone signing out of this app: its session ends (OwnWing's own sign-out is the app's). */
  app.delete("/api/session", (c) => {
    sessions.end(bearerOf(c) ?? getCookie(c, SESSION_COOKIE));
    return c.json({ ok: true });
  });

  /** A refused write or read, in the person's language (the renderers toast `error` as it is). */
  async function failed(c: Context, e: unknown): Promise<Response> {
    if (e instanceof ZodError || (e instanceof NutritionError && e.code === "invalid"))
      return c.json({ ok: false, error: await said(c, "nutrition.err.invalid", "That doesn't look right. Check it and try again.") }, 400);
    if (e instanceof NutritionError && e.code === "not_found") return c.json({ ok: false, error: await said(c, "nutrition.err.missing", "That isn't here any more.") }, 404);
    if (e instanceof OffBusyError || (e instanceof NutritionError && e.code === "busy")) return c.json({ ok: false, error: await said(c, "nutrition.err.off_busy", "Open Food Facts is busy. Try again in a minute.") }, 429);
    if (e instanceof OffUnavailableError || (e instanceof NutritionError && e.code === "unavailable"))
      return c.json({ ok: false, error: await said(c, "nutrition.err.off_down", "Open Food Facts isn't answering. Try again later, or type the food in.") }, 503);
    throw e;
  }

  // ───── The screens (src/screens/): documents the web, iPhone and Android renderers draw; the manifest's `ui.entry` is the first

  /** A screen as JSON says it (an absent value, `undefined` in the builders, is no key at all), checked by serve(). */
  const show = (doc: ScreenDocument) => serve(JSON.parse(JSON.stringify(doc)) as ScreenDocument);
  /** The words, the settings and the units for this request, then a screen the SDK checks before it leaves (an invalid one is a bug here: 500, with the problems in the log). */
  const screenOf = (make: (x: { t: Translator; s: ReturnType<Nutrition["settings"]>; u: ReturnType<typeof unitsOf>; who: string; c: Context }) => Response | Promise<Response>) =>
    route(async (c) => {
      const session = c.get("session") as Session;
      const t = await tr(c, session.locale);
      const s = nutrition.settings(session.usr);
      return make({ t, s, u: unitsOf(t, s), who: session.usr, c });
    });
  /** Where a screen logs to: `meal` (`auto`: by the time of day) and `day`, and the recipe it adds to. */
  const whereOf = (c: Context): Where => {
    const who = usr(c);
    const s = nutrition.settings(who);
    const q = c.req.query("meal");
    const now = nutrition.now(who);
    const meal = q && s.meals.some((m) => m.id === q) ? q : mealAt(now.hour, Number(now.time.slice(3, 5)) || 0, s.meals);
    const recipe = c.req.query("recipe");
    if (recipe) recipeOf(who, recipe);
    return { meal, day: dayOf(c), recipe: recipe || null };
  };

  app.get("/api/ui/home", screenOf(({ t, s, c }) => {
    seen(c);
    const tab = TABS.find((x) => x === c.req.query("tab")) ?? "diary";
    return show(homeScreen(t, s, tab, { counts: catalog.counts(), offOn: !!off }));
  }));
  app.get("/api/ui/add", screenOf(({ t, s, u, c }) => {
    const w = whereOf(c);
    const want = ADD_TABS.find((x) => x === c.req.query("tab"));
    const tab: AddTab = want && !(w.recipe && want === "meals") ? want : "recent";
    return show(addScreen(t, s, u, w, tab));
  }));
  app.get("/api/ui/food", screenOf(({ t, s, u, who, c }) => {
    const f = nutrition.food(who, c.req.query("id") ?? "");
    if (!f) throw new NutritionError("not_found");
    const amount = Number(c.req.query("amount"));
    return show(foodScreen(t, s, u, f, whereOf(c), { favorite: nutrition.isFavorite(who, f.id), amount: amount > 0 ? amount : undefined, unit: c.req.query("unit") || undefined }));
  }));
  app.get("/api/ui/entry/:id", screenOf(({ t, s, u, who, c }) => {
    const e = nutrition.entry(who, param(c, "id"));
    if (!e) throw new NutritionError("not_found");
    const w = { meal: e.meal, day: e.day };
    const f = e.foodId ? nutrition.food(who, e.foodId) : null;
    return show(f ? foodScreen(t, s, u, f, w, { entry: e, favorite: nutrition.isFavorite(who, f.id), amount: e.amount, unit: e.unit.label }) : quickScreen(t, s, u, w, e));
  }));
  app.get("/api/ui/quick", screenOf(({ t, s, u, c }) => show(quickScreen(t, s, u, whereOf(c)))));
  app.get("/api/ui/barcode", screenOf(({ t, c }) => show(barcodeScreen(t, whereOf(c)))));

  /** A barcode the scanner read or the person typed: its food, ready to log; else the form to make it from its label. */
  app.post("/api/ui/barcode/lookup", screenOf(async ({ t, s, who, c }) => {
    const code = z.object({ code: z.string().trim().min(6).max(20) }).parse(await json(c)).code.replace(/\D/g, "");
    const w = whereOf(c);
    const f = code.length >= 6 ? await nutrition.barcode(who, code) : null;
    if (!f) return show(barcodeUnknown(t, w, code));
    return show(foodScreen(t, s, unitsOf(t, s), f, w, { favorite: nutrition.isFavorite(who, f.id) }));
  }));

  app.get("/api/ui/foods/new", screenOf(({ t, u, c }) => show(foodFormScreen(t, u, whereOf(c), undefined, c.req.query("barcode")?.replace(/\D/g, "").slice(0, 14) || undefined))));
  app.get("/api/ui/foods/edit", screenOf(({ t, u, who, c }) => {
    const f = nutrition.food(who, c.req.query("id") ?? "");
    if (!f || f.source !== "my" || !("ingredients" in f)) throw new NutritionError("not_found");
    return show(foodFormScreen(t, u, whereOf(c), f));
  }));
  app.get("/api/ui/recipe", screenOf(({ t, u, who, c }) => {
    const idea = c.req.query("idea");
    const v = idea ? nutrition.ideaView(who, idea) : nutrition.recipeView(who, c.req.query("id") ?? "");
    return show(recipeScreen(t, u, v, (v.idea && credits[v.idea]) || null));
  }));
  app.get("/api/ui/recipe/edit", screenOf(({ t, u, c }) => {
    const r = recipeOf(usr(c), c.req.query("id") ?? "");
    return show(recipeEditScreen(t, u, r, r.makes ?? 1));
  }));
  app.get("/api/ui/recipe/photo", screenOf(({ t, who, c }) => show(recipePhotoScreen(t, nutrition.recipeView(who, c.req.query("id") ?? "")))));
  app.get("/api/ui/recipe/steps", screenOf(({ t, who, c }) => {
    const r = recipeOf(who, c.req.query("id") ?? "");
    const said = r.cooking?.steps?.length ? { steps: r.cooking.steps, tips: r.notes } : parseSteps(r.notes);
    return show(recipeStepsScreen(t, r.id, stepsText(said.steps), said.tips, nutrition.recipeView(who, r.id)));
  }));
  app.get("/api/ui/prep", screenOf(({ t, s, u, who, c }) => {
    seen(c);
    return show(prepScreen(t, s, u, nutrition.mealPrep(who)));
  }));
  app.get("/api/ui/prep/add", screenOf(({ t, u }) => show(prepAddScreen(t, u))));
  app.get("/api/ui/prep/item", screenOf(({ t, s, who, c }) => {
    const item = nutrition.mealPrep(who).items.find((i) => i.id === c.req.query("id"));
    if (!item) throw new NutritionError("not_found");
    return show(prepItemScreen(t, s, item, nutrition.gallery(who)));
  }));
  app.get("/api/ui/meal", screenOf(({ t, u, who, c }) => show(savedMealScreen(t, u, nutrition.savedMeal(who, c.req.query("id") ?? ""), whereOf(c)))));
  app.get("/api/ui/meal/steps", screenOf(({ t, who, c }) => {
    const m = nutrition.savedMeal(who, c.req.query("id") ?? "");
    return show(stepsScreen(t, `/api/meals/${encodeURIComponent(m.id)}`, m.notes));
  }));
  app.get("/api/ui/meal-plan", screenOf(({ t, s, u, who, c }) => {
    seen(c);
    return show(mealPlanScreen(t, s, u, nutrition.mealPlan(who).weekday));
  }));
  app.get("/api/ui/meal-plan/add", screenOf(({ t, s, who, c }) => {
    const weekday = Number(c.req.query("weekday"));
    const recipe = c.req.query("recipe");
    if (recipe) return show(recipePlanScreen(t, s, recipe, ideaOf(recipe) ? nutrition.ideaView(who, recipe) : nutrition.recipeView(who, recipe), nutrition.mealPlan(who).weekday));
    return show(planAddScreen(t, s, nutrition.savedMeals(who), weekday >= 1 && weekday <= 7 ? Math.round(weekday) : 1));
  }));
  app.get("/api/ui/shopping", screenOf(({ t, c }) => show(shoppingScreen(t, shoppingFor(c.req.query("list"))))));
  app.get("/api/ui/meals/save", screenOf(({ t, s, c }) => show(saveMealScreen(t, s, whereOf(c)))));
  app.get("/api/ui/meals/edit", screenOf(({ t, s }) => show(mealsEditScreen(t, s))));
  app.get("/api/ui/exercise/new", screenOf(({ t, u, c }) => show(exerciseScreen(t, u, dayOf(c)))));
  app.get("/api/ui/weight/new", screenOf(({ t, u, who, c }) => {
    const d = dayOf(c);
    const w = nutrition.weights(who, d, d)[0];
    return show(weightScreen(t, u, d, w ? { kg: w.kg, bodyFat: w.bodyFat } : null));
  }));
  app.get("/api/ui/fast/new", screenOf(({ t, s }) => show(fastScreen(t, s))));
  app.get("/api/ui/fasts", screenOf(({ t }) => show(fastsScreen(t))));
  app.get("/api/ui/day-note", screenOf(({ t, who, c }) => {
    const d = dayOf(c);
    return show(noteScreen(t, d, nutrition.dayFlags(who, d).note));
  }));
  app.get("/api/ui/activity", screenOf(({ t, u }) => show(activityScreen(t, u))));
  app.get("/api/ui/nutrients", screenOf(({ t, u, c }) => show(nutrientsScreen(t, u, dayOf(c)))));
  app.get("/api/ui/nutrient", screenOf(({ t, u, c }) => {
    const id = c.req.query("id") ?? "";
    if (!isNutrientId(id)) throw new NutritionError("not_found");
    const span = ["day", "week", "month"].includes(c.req.query("span") ?? "") ? c.req.query("span")! : "day";
    return show(nutrientScreen(t, u, id, dayOf(c), span));
  }));
  app.get("/api/ui/setup", screenOf(({ t, s, u, who }) => show(setupScreen(t, s, u, nutrition.latestWeight(who)?.kg ?? null))));
  app.get("/api/ui/schedule", screenOf(({ t, s, u }) => show(scheduleScreen(t, s, u))));
  app.get("/api/ui/micros", screenOf(({ t, s, u }) => show(microsScreen(t, s, u))));
  app.get("/api/ui/measure/new", screenOf(({ t, u, c }) => show(measureScreen(t, u, dayOf(c)))));
  app.get("/api/ui/photo/new", screenOf(({ t, c }) => show(photoScreen(t, dayOf(c)))));
  app.get("/api/ui/ai", screenOf(({ t }) => show(aiScreen(t))));

  /** Server-sent events: `changed` whenever this person's diary, foods, body, settings or fast change, so every open screen reads again (the screens' `events`). */
  app.get("/api/ui/events", (c) =>
    streamSSE(c, async (stream) => {
      const who = usr(c);
      let wake: (() => void) | null = null;
      let changed = false;
      const poke = () => {
        changed = true;
        wake?.();
      };
      const mine = watchers.get(who) ?? new Set();
      watchers.set(who, mine);
      mine.add(poke);
      const leave = () => {
        mine.delete(poke);
        if (!mine.size && watchers.get(who) === mine) watchers.delete(who);
      };
      stream.onAbort(leave);
      await stream.writeSSE({ event: "ready", data: "" });
      try {
        while (!stream.aborted) {
          if (!changed) await Promise.race([new Promise<void>((r) => (wake = r)), new Promise<void>((r) => setTimeout(r, 25_000))]);
          wake = null;
          if (changed) {
            changed = false;
            await stream.writeSSE({ event: "changed", data: "" });
          } else await stream.write(": keep-alive\n\n");
        }
      } finally {
        leave();
      }
    }),
  );

  // ───── The web: the renderer's page at the root (a person is signed in: the middleware above), its files, its config

  app.get("*", async (c) => {
    const s = c.get("session");
    const r = await web.handle(c.req.raw, { person: { sub: s.sub, name: s.name, username: s.usr }, locale: s.locale, theme: s.theme });
    return r ?? c.notFound();
  });

  /** A write that didn't come from the renderers (or from another site): plain text. */
  function forbidden(c: Context) {
    return c.text("forbidden", 403);
  }

  /** The person's words for one message (the API's errors are shown as they are: the renderers toast them). */
  async function said(c: Context, id: string, english: string) {
    return (await tr(c, c.get("session")?.locale)).t(id, english);
  }

  /** A write from our own address (the Origin header), never from another site. */
  function sameOrigin(c: Context) {
    return c.req.header("origin") === origin;
  }

  /** The phone's session, sent as `Authorization: Bearer <session>`. */
  function bearerOf(c: Context) {
    return c.req.header("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{20,})$/)?.[1];
  }

  return Object.assign(app, {
    nutrition,
    catalog,
    /** Stop the fasts' alarms and close the databases (the tests; a server that stops). */
    close() {
      for (const t of alarms.values()) clearTimeout(t);
      alarms.clear();
      nutrition.people.closeAll();
    },
  });
}

// ───── What a person sees when something can't go on (pages.ts, OwnWing's error page), in their language

const notSetUp = (t: Translator): Problem => ({
  symbol: "failed",
  title: t.t("nutrition.setup.title", "Sign-in isn't set up"),
  text: t.t("nutrition.setup.text", "Nutrition isn't connected to OwnWing yet. Whoever runs it can finish the setup."),
  action: t.t("nutrition.try_again", "Try again"),
  href: "/auth/login",
});

/** A sign-in OwnWing or the checks refused, by the SDK's status (403 is `noAccess`). */
function refused(t: Translator, status: 400 | 401 | 500 | 502): Problem {
  const again = t.t("nutrition.try_again", "Try again");
  if (status === 400)
    return {
      symbol: "expired",
      title: t.t("nutrition.refused.stale.title", "This sign-in didn't go through"),
      text: t.t("nutrition.refused.stale.text", "It took too long, it was started in another tab, or its answer didn't check out. Start again from here."),
      action: t.t("nutrition.sign_in_again", "Sign in again"),
      href: "/auth/login",
    };
  if (status === 401)
    return {
      symbol: "failed",
      title: t.t("nutrition.refused.bad.title", "Sign-in wasn't accepted"),
      text: t.t("nutrition.refused.bad.text", "OwnWing's answer couldn't be verified, or it was already used. Try again."),
      action: again,
      href: "/auth/login",
    };
  if (status === 502)
    return {
      symbol: "offline",
      title: t.t("nutrition.refused.offline.title", "OwnWing isn't answering"),
      text: t.t("nutrition.refused.offline.text", "Nutrition couldn't reach it to finish signing you in. Try again in a moment."),
      action: again,
      href: "/auth/login",
    };
  return notSetUp(t);
}

const noAccess = (t: Translator, ownwing: string): Problem => ({
  symbol: "locked",
  title: t.t("nutrition.access.title", "No access to Nutrition"),
  text: t.t("nutrition.access.text", "Your OwnWing account doesn't include Nutrition yet. Ask whoever runs OwnWing to give it to you."),
  action: t.t("nutrition.back_to_ownwing", "Back to OwnWing"),
  href: ownwing,
});
