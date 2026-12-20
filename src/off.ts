import { canonicalBarcode, validBarcode, type Food, type Serving } from "./foods.js";
import { NUTRIENTS, cleanNutrients, type Nutrients } from "./nutrients.js";

/**
 * Open Food Facts (ODbL data, free): packaged foods by barcode or name. The API asks for a User-Agent that names the
 * app, and limits reads to 15 product requests and 10 searches per minute per IP: a sliding-window limiter per kind
 * here keeps this instance under both (over the limit: `OffBusyError`, never a request). A slow or unreachable service
 * is `OffUnavailableError`. The caller keeps what it gets (Catalog.saveProduct), so a barcode is asked once.
 */

export type OffConfig = {
  /** default https://world.openfoodfacts.org */
  baseUrl?: string;
  userAgent: string;
  fetch?: typeof fetch;
  /** per request, default 8000 */
  timeoutMs?: number;
  now?: () => number;
};

export class OffBusyError extends Error {
  constructor(message = "Open Food Facts rate limit reached, try again in a minute") {
    super(message);
    this.name = "OffBusyError";
  }
}

export class OffUnavailableError extends Error {
  constructor(message = "Open Food Facts is not reachable") {
    super(message);
    this.name = "OffUnavailableError";
  }
}

const FIELDS = "code,product_name,product_name_en,product_name_fr,generic_name,brands,categories,serving_size,serving_quantity,quantity,nutriments,nutrition_data_per";
const LIMITS = { lookup: { max: 15, windowMs: 60_000 }, search: { max: 10, windowMs: 60_000 } } as const;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v.replace(",", ".")) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** One Open Food Facts product as a Food, or null when it has no usable name, barcode or energy and macros. */
export function productToFood(product: unknown): Food | null {
  if (typeof product !== "object" || product === null) return null;
  const p = product as Record<string, unknown>;
  const code = str(p.code).replace(/\D/g, "");
  if (!validBarcode(code)) return null;
  const barcode = canonicalBarcode(code);
  const name = str(p.product_name) || str(p.product_name_en) || str(p.product_name_fr) || str(p.generic_name);
  if (!name) return null;

  const nm = (typeof p.nutriments === "object" && p.nutriments !== null ? p.nutriments : {}) as Record<string, unknown>;
  const per100: Record<string, number> = {};
  for (const n of NUTRIENTS) {
    if (!n.off) continue;
    const v = num(nm[`${n.off.key}_100g`]);
    if (v !== null && v >= 0) per100[n.id] = n.id === "kcal" ? v : v * n.off.factor;
  }
  if (per100.kcal === undefined) {
    const kj = num(nm["energy_100g"]) ?? num(nm["energy-kj_100g"]);
    if (kj !== null && kj >= 0) per100.kcal = kj / 4.184;
  }
  const clean: Nutrients = cleanNutrients(per100);
  if (clean.kcal === undefined && clean.protein === undefined && clean.carbs === undefined && clean.fat === undefined) return null;
  if (clean.kcal === undefined) clean.kcal = 4 * (clean.protein ?? 0) + 4 * (clean.carbs ?? 0) + 9 * (clean.fat ?? 0);
  for (const k of Object.keys(clean) as (keyof Nutrients)[]) clean[k] = Math.round(clean[k]! * 10000) / 10000;

  const brand = str(p.brands).split(",")[0]?.trim() || null;
  const cats = str(p.categories).split(",").map((c) => c.trim()).filter(Boolean);
  const category = cats.length ? cats[cats.length - 1].replace(/^[a-z]{2}:/, "") : null;

  const servings: Serving[] = [];
  const grams = num(p.serving_quantity);
  if (grams !== null && grams > 0 && grams < 100_000) servings.push({ label: str(p.serving_size) || `${grams} g`, grams });

  return { id: `off:${barcode}`, source: "off", name, brand, barcode, category, per100: clean, servings, kind: "food" };
}

export class OpenFoodFacts {
  private readonly baseUrl: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly hits: Record<keyof typeof LIMITS, number[]> = { lookup: [], search: [] };

  constructor(private readonly cfg: OffConfig) {
    this.baseUrl = (cfg.baseUrl ?? "https://world.openfoodfacts.org").replace(/\/+$/, "");
    this.doFetch = cfg.fetch ?? fetch;
    this.timeoutMs = cfg.timeoutMs ?? 8000;
    this.now = cfg.now ?? Date.now;
  }

  private take(kind: keyof typeof LIMITS) {
    const { max, windowMs } = LIMITS[kind];
    const t = this.now();
    const h = this.hits[kind];
    while (h.length && t - h[0] >= windowMs) h.shift();
    if (h.length >= max) throw new OffBusyError();
    h.push(t);
  }

  private async get(kind: keyof typeof LIMITS, path: string): Promise<{ status: number; body: unknown }> {
    this.take(kind);
    let res: Response;
    try {
      res = await this.doFetch(`${this.baseUrl}${path}`, { headers: { "User-Agent": this.cfg.userAgent, Accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new OffUnavailableError(e instanceof Error && e.name === "TimeoutError" ? "Open Food Facts timed out" : undefined);
    }
    if (res.status === 404) return { status: 404, body: null };
    if (res.status === 429) throw new OffBusyError();
    if (!res.ok) throw new OffUnavailableError(`Open Food Facts answered ${res.status}`);
    try {
      return { status: res.status, body: await res.json() };
    } catch {
      throw new OffUnavailableError("Open Food Facts answered something unreadable");
    }
  }

  async lookup(barcode: string): Promise<Food | null> {
    const code = canonicalBarcode(barcode);
    if (!validBarcode(code)) return null;
    const { body } = await this.get("lookup", `/api/v2/product/${encodeURIComponent(code)}?fields=${FIELDS}`);
    const b = body as { status?: unknown; product?: unknown } | null;
    if (!b || b.status === 0 || !b.product) return null;
    return productToFood(b.product);
  }

  async search(query: string, limit = 10): Promise<Food[]> {
    const q = query.trim();
    if (!q) return [];
    const size = Math.max(1, Math.min(50, Math.floor(limit)));
    const { body } = await this.get("search", `/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&json=1&page_size=${size}&fields=${FIELDS}`);
    const products = (body as { products?: unknown } | null)?.products;
    if (!Array.isArray(products)) return [];
    return products.map(productToFood).filter((f): f is Food => f !== null).slice(0, size);
  }
}
