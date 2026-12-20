import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OffBusyError, OffUnavailableError, OpenFoodFacts, productToFood } from "../src/off.js";

const fixture = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8"));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("productToFood", () => {
  it("converts kJ-only energy and keeps the first brand, last category and serving", () => {
    const f = productToFood(fixture("off-hazelnut-spread").product)!;
    expect(f.id).toBe("off:3017620422003");
    expect(f.source).toBe("off");
    expect(f.barcode).toBe("3017620422003");
    expect(f.brand).toBe("Spreadco");
    expect(f.category).toBe("Cocoa and hazelnuts spreads");
    expect(f.per100.kcal).toBeCloseTo(538.2, 0);
    expect(f.per100.fat).toBe(30.9);
    expect(f.per100.satFat).toBe(10.6);
    expect(f.per100.sodium).toBeCloseTo(42.8, 3);
    expect(f.servings).toEqual([{ label: "15 g", grams: 15 }]);
  });
  it("converts vitamins and minerals from grams, prefers energy-kcal, falls back through names", () => {
    const f = productToFood(fixture("off-vitamins").product)!;
    expect(f.name).toBe("Céréales enrichies");
    expect(f.per100.kcal).toBe(370);
    expect(f.per100.vitC).toBeCloseTo(60, 6);
    expect(f.per100.vitD).toBeCloseTo(7.5, 6);
    expect(f.per100.vitB12).toBeCloseTo(2.5, 6);
    expect(f.per100.iron).toBeCloseTo(12, 6);
    expect(f.per100.calcium).toBeCloseTo(400, 6);
    expect(f.servings).toEqual([{ label: "30 g", grams: 30 }]);
  });
  it("skips products with no energy or macros, no name or a bad barcode", () => {
    expect(productToFood({ code: "3017620422003", product_name: "X", nutriments: { salt_100g: 1 } })).toBeNull();
    expect(productToFood({ code: "3017620422003", nutriments: { "energy-kcal_100g": 5 } })).toBeNull();
    expect(productToFood({ code: "1234567890123", product_name: "X", nutriments: { "energy-kcal_100g": 5 } })).toBeNull();
    expect(productToFood(null)).toBeNull();
  });
});

describe("OpenFoodFacts", () => {
  const make = (handler: (url: string, init: RequestInit) => Response | Promise<Response>, extra: object = {}) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const off = new OpenFoodFacts({
      userAgent: "OwnWing-Nutrition/0.1 (test)",
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init });
        return handler(String(url), init);
      }) as unknown as typeof fetch,
      ...extra,
    });
    return { off, calls };
  };

  it("looks a barcode up with the User-Agent", async () => {
    const { off, calls } = make(() => json(fixture("off-hazelnut-spread")));
    const f = await off.lookup("3017620422003");
    expect(f?.name).toBe("Hazelnut spread with cocoa");
    expect(calls[0].url).toMatch(/^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/3017620422003\?fields=code,product_name/);
    expect((calls[0].init.headers as Record<string, string>)["User-Agent"]).toBe("OwnWing-Nutrition/0.1 (test)");
  });
  it("answers null for status 0 and for 404", async () => {
    expect(await make(() => json(fixture("off-notfound"))).off.lookup("3017620422003")).toBeNull();
    expect(await make(() => json({ status: 0 }, 404)).off.lookup("3017620422003")).toBeNull();
  });
  it("searches and drops unusable products", async () => {
    const { off, calls } = make(() => json({ products: [fixture("off-hazelnut-spread").product, { code: "1", product_name: "bad" }, fixture("off-vitamins").product] }));
    const r = await off.search("nutella spread", 5);
    expect(r.map((f) => f.id)).toEqual(["off:3017620422003", "off:5449000000996"]);
    expect(calls[0].url).toContain("/cgi/search.pl?search_terms=nutella%20spread&search_simple=1&json=1&page_size=5&fields=");
  });
  it("limits reads per minute with a sliding window", async () => {
    let t = 0;
    const { off, calls } = make(() => json(fixture("off-hazelnut-spread")), { now: () => t });
    for (let i = 0; i < 15; i++) await off.lookup("3017620422003");
    await expect(off.lookup("3017620422003")).rejects.toBeInstanceOf(OffBusyError);
    expect(calls).toHaveLength(15);
    await expect(off.search("x")).resolves.toBeDefined(); // searches count apart
    t = 60_001;
    await expect(off.lookup("3017620422003")).resolves.not.toBeNull();
  });
  it("limits searches to 10 a minute", async () => {
    const { off } = make(() => json({ products: [] }), { now: () => 0 });
    for (let i = 0; i < 10; i++) await off.search("a");
    await expect(off.search("a")).rejects.toBeInstanceOf(OffBusyError);
  });
  it("turns network failures, server errors and timeouts into OffUnavailableError", async () => {
    await expect(make(() => { throw new TypeError("fetch failed"); }).off.lookup("3017620422003")).rejects.toBeInstanceOf(OffUnavailableError);
    await expect(make(() => new Response("", { status: 503 })).off.lookup("3017620422003")).rejects.toBeInstanceOf(OffUnavailableError);
    const slow = make((_u, init) => new Promise<Response>((_r, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason))), { timeoutMs: 20 });
    await expect(slow.off.lookup("3017620422003")).rejects.toBeInstanceOf(OffUnavailableError);
  });
});
