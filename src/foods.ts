import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cleanNutrients, type Nutrients } from "./nutrients.js";

/**
 * The shared food database, the same for everyone on the install:
 * - the **catalog** (`catalog.db`, read-only, built into the image by `scripts/build-catalog.ts` (`npm run catalog`) from USDA FoodData
 *   Central: Foundation, SR Legacy and FNDDS, public domain), generic foods with their household portions;
 * - the **products** (`<data>/products.db`), packaged foods by barcode as Open Food Facts answered them (src/off.ts),
 *   kept so a barcode is asked once, and searched like the catalog.
 * Both have the same table. A person's own foods and recipes are in their own database (src/service.ts).
 *
 * Every amount is per 100 g (or 100 ml, taken as grams); a serving says how many grams it is.
 */

export type Serving = { label: string; grams: number };
export type FoodSource = "usda" | "off" | "my" | "recipe" | "ai";

export type Food = {
  /** `usda:<fdcId>`, `off:<barcode>`, `my:<id>`, `recipe:<id>` */
  id: string;
  source: FoodSource;
  name: string;
  brand: string | null;
  barcode: string | null;
  category: string | null;
  per100: Nutrients;
  /** household portions, the default one first; "100 g" and "1 g" are always offered besides */
  servings: Serving[];
  kind: "food" | "recipe";
};

export const CATALOG_SCHEMA = `
  CREATE TABLE IF NOT EXISTS foods (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, name TEXT NOT NULL, brand TEXT, barcode TEXT, category TEXT,
    per100 TEXT NOT NULL, servings TEXT NOT NULL, popularity REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS foods_barcode ON foods(barcode);
  CREATE VIRTUAL TABLE IF NOT EXISTS foods_fts USING fts5(
    name, brand, category, content='foods', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2', prefix='2 3'
  );
  CREATE TRIGGER IF NOT EXISTS foods_ai AFTER INSERT ON foods BEGIN
    INSERT INTO foods_fts(rowid, name, brand, category) VALUES (new.rowid, new.name, new.brand, new.category);
  END;
  CREATE TRIGGER IF NOT EXISTS foods_ad AFTER DELETE ON foods BEGIN
    INSERT INTO foods_fts(foods_fts, rowid, name, brand, category) VALUES ('delete', old.rowid, old.name, old.brand, old.category);
  END;
  CREATE TRIGGER IF NOT EXISTS foods_au AFTER UPDATE ON foods BEGIN
    INSERT INTO foods_fts(foods_fts, rowid, name, brand, category) VALUES ('delete', old.rowid, old.name, old.brand, old.category);
    INSERT INTO foods_fts(rowid, name, brand, category) VALUES (new.rowid, new.name, new.brand, new.category);
  END;
`;

type Row = { id: string; source: string; name: string; brand: string | null; barcode: string | null; category: string | null; per100: string; servings: string; popularity: number; rank?: number };

export function parseServings(s: unknown): Serving[] {
  let v: unknown = s;
  if (typeof s === "string") {
    try {
      v = JSON.parse(s);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is { label: string; grams: number } => typeof x?.label === "string" && typeof x?.grams === "number" && Number.isFinite(x.grams) && x.grams > 0 && x.grams < 100_000)
    .map((x) => ({ label: x.label.slice(0, 80), grams: x.grams }))
    .slice(0, 30);
}

const parseJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

export const rowToFood = (r: Row): Food => ({
  id: r.id,
  source: (["usda", "off", "my", "recipe", "ai"].includes(r.source) ? r.source : "usda") as FoodSource,
  name: r.name,
  brand: r.brand,
  barcode: r.barcode,
  category: r.category,
  per100: cleanNutrients(parseJson(r.per100)),
  servings: parseServings(r.servings),
  kind: "food",
});

/** A search typed by a person as an FTS5 query: each word a prefix, every word required. */
export function ftsQuery(q: string): string | null {
  const words = q
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 8);
  if (!words.length) return null;
  return words.map((w) => `"${w.replace(/"/g, "")}"*`).join(" ");
}

/** Valid retail barcodes (EAN-13, EAN-8, UPC-A, UPC-E as 8): digits with a right check digit. */
export function validBarcode(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  let sum = 0;
  digits.reverse().forEach((d, i) => (sum += d * (i % 2 === 0 ? 3 : 1)));
  return (10 - (sum % 10)) % 10 === check;
}

/** The same product under its 13-digit form: a UPC-A (12) gets a leading 0, so both spellings find it. */
export function canonicalBarcode(code: string): string {
  const c = code.replace(/\D/g, "");
  return c.length === 12 ? `0${c}` : c.length === 14 && c.startsWith("0") ? c.slice(1) : c;
}

export class Catalog {
  private catalog: DatabaseSync | null;
  private products: DatabaseSync;

  /** `catalogFile` may be missing (a dev checkout before `npm run catalog`): then only products and people's foods. */
  constructor(catalogFile: string | null, productsFile: string) {
    this.catalog = catalogFile && existsSync(catalogFile) ? new DatabaseSync(catalogFile, { readOnly: true }) : null;
    if (productsFile !== ":memory:") mkdirSync(dirname(productsFile), { recursive: true });
    this.products = new DatabaseSync(productsFile);
    this.products.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.products.exec(CATALOG_SCHEMA);
  }

  get hasCatalog() {
    return this.catalog !== null;
  }

  /** How many foods each part holds (Settings › About the data). */
  counts(): { catalog: number; products: number } {
    const n = (db: DatabaseSync | null) => (db ? (db.prepare("SELECT count(*) AS n FROM foods").get() as { n: number }).n : 0);
    return { catalog: n(this.catalog), products: n(this.products) };
  }

  get(id: string): Food | null {
    for (const db of [this.products, this.catalog]) {
      if (!db) continue;
      const r = db.prepare("SELECT * FROM foods WHERE id = ?").get(id) as Row | undefined;
      if (r) return rowToFood(r);
    }
    return null;
  }

  byBarcode(code: string): Food | null {
    const c = canonicalBarcode(code);
    for (const db of [this.products, this.catalog]) {
      if (!db) continue;
      const r = db.prepare("SELECT * FROM foods WHERE barcode = ? OR barcode = ? LIMIT 1").get(c, code) as Row | undefined;
      if (r) return rowToFood(r);
    }
    return null;
  }

  /** Foods matching every word, best first: the text's rank, then how common the food is, then shorter names. */
  search(q: string, limit = 25): Food[] {
    const fts = ftsQuery(q);
    if (!fts) return [];
    const rows: Row[] = [];
    for (const db of [this.products, this.catalog]) {
      if (!db) continue;
      try {
        rows.push(
          ...(db
            .prepare(
              `SELECT f.*, bm25(foods_fts, 10.0, 3.0, 1.0) AS rank FROM foods_fts JOIN foods f ON f.rowid = foods_fts.rowid
               WHERE foods_fts MATCH ? ORDER BY rank LIMIT ?`,
            )
            .all(fts, limit * 3) as Row[]),
        );
      } catch {
        // a query FTS5 can't read: nothing from this part
      }
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const score = (r: Row) => {
      const name = r.name.toLowerCase();
      let s = -(r.rank ?? 0) + Math.log1p(r.popularity) * 2 - name.length / 40;
      if (words.length && name.startsWith(words[0])) s += 3;
      if (r.source === "usda" && /, raw\b|^[^,]+$/.test(name)) s += 0.5;
      return s;
    };
    return rows
      .sort((a, b) => score(b) - score(a))
      .slice(0, limit)
      .map(rowToFood);
  }

  /** Keep a product Open Food Facts answered (or refresh it). */
  saveProduct(f: Food) {
    this.products
      .prepare(
        `INSERT INTO foods (id, source, name, brand, barcode, category, per100, servings, popularity, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, brand = excluded.brand, barcode = excluded.barcode,
           category = excluded.category, per100 = excluded.per100, servings = excluded.servings, updated_at = excluded.updated_at`,
      )
      .run(f.id, f.source, f.name, f.brand, f.barcode, f.category, JSON.stringify(f.per100), JSON.stringify(f.servings), Date.now());
  }

  /** One more use of a shared food (anyone's): common foods rise in everyone's search. */
  bump(id: string) {
    this.products.prepare("UPDATE foods SET popularity = popularity + 1 WHERE id = ?").run(id);
  }

  close() {
    this.catalog?.close();
    this.products.close();
  }
}
