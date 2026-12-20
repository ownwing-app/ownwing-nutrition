import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { writeCatalog, usdaFoodToRow, foodsOf, cleanName } from "../scripts/build-catalog.js";
import { Catalog } from "../src/foods.js";

const fixture = (n: string) => foodsOf(JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), "utf8")));
const sr = fixture("usda-sr-legacy");
const fndds = fixture("usda-fndds");
const dir = mkdtempSync(join(tmpdir(), "catalog-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("usdaFoodToRow", () => {
  it("maps an SR Legacy food: clean name, nutrients by our ids, portions most typical first", () => {
    const r = usdaFoodToRow(sr[0])!;
    expect(r).toMatchObject({ id: "usda:169998", source: "usda", name: "Broccoli, raw", brand: null, barcode: null, category: "Vegetables and Vegetable Products", popularity: 1 });
    expect(r.per100).toEqual({ kcal: 34, protein: 2.82, carbs: 6.64, fat: 0.37, sodium: 33, vitC: 89.2, vitD: 0.5 });
    expect(r.servings).toEqual([
      { label: "1 bunch", grams: 148 },
      { label: "1 cup, chopped", grams: 91 },
    ]);
  });
  it("skips a food with no energy and no macros", () => {
    expect(usdaFoodToRow(sr[1])).toBeNull();
    expect(usdaFoodToRow({ description: "no id" })).toBeNull();
  });
  it("maps an FNDDS food: its portion descriptions, popularity 3, WWEIA category", () => {
    const r = usdaFoodToRow(fndds[0])!;
    expect(r.name).toBe("Milk, reduced fat (2%)");
    expect(r.category).toBe("Milk, reduced fat");
    expect(r.popularity).toBe(3);
    expect(r.servings).toEqual([
      { label: "1 cup", grams: 244 },
      { label: "1 fl oz", grams: 30.5 },
    ]);
    expect(r.per100.vitD).toBeCloseTo(0.03, 6);
  });
  it("takes Atwater energy when 208 is missing", () => {
    expect(usdaFoodToRow(fndds[1])!.per100.kcal).toBe(380);
  });
  it("cleans names", () => {
    expect(cleanName("Beans (Includes foods for USDA's Food Distribution Program)")).toBe("Beans");
  });
});

describe("writeCatalog", () => {
  it("writes a database the Catalog reads and searches", () => {
    const out = join(dir, "catalog.db");
    expect(writeCatalog(out, [...sr, ...fndds], 1_700_000_000_000)).toBe(3);
    const db = new DatabaseSync(out, { readOnly: true });
    expect((db.prepare("SELECT count(*) AS n FROM foods").get() as { n: number }).n).toBe(3);
    db.close();
    const c = new Catalog(out, ":memory:");
    expect(c.counts().catalog).toBe(3);
    expect(c.get("usda:169998")?.per100.vitC).toBe(89.2);
    expect(c.search("broccoli")[0].name).toBe("Broccoli, raw");
    c.close();
  });
});
