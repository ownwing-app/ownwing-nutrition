/**
 * Builds `catalog.db`, the shared food catalog, from USDA FoodData Central's bulk JSON (public domain): SR Legacy,
 * Foundation Foods and FNDDS (Survey). Same table as src/foods.ts (`CATALOG_SCHEMA`), one row per food, every amount per 100 g.
 *
 *   npm run catalog -- [--out catalog.db] [--cache .data/usda] [--from <dir of extracted .json files>]
 *
 * How it runs: this is TypeScript with `.js` import specifiers, which Node's type stripping can't resolve, so
 * `npm run catalog` bundles it with esbuild to `.data/build-catalog.mjs` (dependencies stay external, so run it from
 * this folder after `npm ci`) and runs that. Without `--from`, the three zips are downloaded once into `--cache` and
 * reused on a rerun; they are unzipped in memory with fflate (no `unzip` needed, so it also runs on node:alpine).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { unzipSync } from "fflate";
import { CATALOG_SCHEMA, parseServings, type Serving } from "../src/foods.js";
import { NUTRIENTS, cleanNutrients, type Nutrients } from "../src/nutrients.js";

export const USDA_BASE = "https://fdc.nal.usda.gov/fdc-datasets/";
export const USDA_FILES = [
  "FoodData_Central_sr_legacy_food_json_2018-04.zip",
  "FoodData_Central_foundation_food_json_2026-10-29.zip",
  "FoodData_Central_survey_food_json_2024-10-31.zip",
];

export type CatalogRow = {
  id: string;
  source: "usda";
  name: string;
  brand: null;
  barcode: null;
  category: string | null;
  per100: Nutrients;
  servings: Serving[];
  popularity: number;
};

type UsdaFood = {
  fdcId?: number;
  description?: string;
  dataType?: string;
  foodCategory?: { description?: string };
  wweiaFoodCategory?: { wweiaFoodCategoryDescription?: string };
  foodNutrients?: { nutrient?: { number?: string | number }; amount?: number }[];
  foodPortions?: { amount?: number; value?: number; modifier?: string; gramWeight?: number; portionDescription?: string; sequenceNumber?: number; measureUnit?: { name?: string } }[];
};

const POPULARITY: Record<string, number> = { "Survey (FNDDS)": 3, Foundation: 2, "SR Legacy": 1 };

export function cleanName(description: string): string {
  return description
    .replace(/\s*\(Includes foods for USDA's Food Distribution Program\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The nutrients of a food per 100 g by our ids: for each, the first of its USDA numbers present ("324:0.025" = number 324 times 0.025). */
export function usdaNutrients(list: UsdaFood["foodNutrients"]): Nutrients {
  const byNumber = new Map<string, number>();
  for (const fn of list ?? []) {
    const n = fn.nutrient?.number;
    if (n !== undefined && typeof fn.amount === "number" && Number.isFinite(fn.amount) && !byNumber.has(String(n))) byNumber.set(String(n), fn.amount);
  }
  const out: Record<string, number> = {};
  for (const def of NUTRIENTS) {
    for (const spec of def.usda) {
      const [num, mul] = spec.split(":");
      const v = byNumber.get(num);
      if (v === undefined) continue;
      out[def.id] = Math.round(v * (mul ? Number(mul) : 1) * 10000) / 10000;
      break;
    }
  }
  return cleanNutrients(out);
}

const num = (n: number) => String(Math.round(n * 100) / 100);

export function usdaServings(portions: UsdaFood["foodPortions"]): Serving[] {
  const out: Serving[] = [];
  for (const p of [...(portions ?? [])].sort((a, b) => (a.sequenceNumber ?? 999) - (b.sequenceNumber ?? 999))) {
    const grams = p.gramWeight;
    if (typeof grams !== "number" || !(grams > 0)) continue;
    let label = (p.portionDescription ?? "").trim();
    if (!label) {
      const unit = (p.measureUnit?.name ?? "").trim();
      const mod = (p.modifier ?? "").trim();
      const amount = p.amount ?? p.value ?? 1;
      const named = unit && unit !== "undetermined" ? unit : "";
      const text = mod && !/^\d+$/.test(mod) ? (named ? `${named}, ${mod}` : mod) : named;
      label = text ? `${num(amount)} ${text}` : "";
    }
    if (!label || /quantity not specified/i.test(label) || /^guideline amount/i.test(label) || /^RACC$/i.test(label) || /\bRACC\b/.test(label)) continue;
    if (out.some((s) => s.label === label)) continue;
    out.push({ label, grams: Math.round(grams * 100) / 100 });
  }
  return parseServings(out);
}

/** One USDA food (SR Legacy, Foundation or FNDDS JSON) as a catalog row, or null when it has no energy and no macros. */
export function usdaFoodToRow(food: UsdaFood): CatalogRow | null {
  if (typeof food.fdcId !== "number" || !food.description) return null;
  const per100 = usdaNutrients(food.foodNutrients);
  if (per100.kcal === undefined && per100.protein === undefined && per100.carbs === undefined && per100.fat === undefined) return null;
  return {
    id: `usda:${food.fdcId}`,
    source: "usda",
    name: cleanName(food.description),
    brand: null,
    barcode: null,
    category: food.foodCategory?.description?.trim() || food.wweiaFoodCategory?.wweiaFoodCategoryDescription?.trim() || null,
    per100,
    servings: usdaServings(food.foodPortions),
    popularity: POPULARITY[food.dataType ?? ""] ?? 1,
  };
}

/** The foods of one USDA bulk file: its single top-level array (SRLegacyFoods, FoundationFoods, SurveyFoods). */
export function foodsOf(json: unknown): UsdaFood[] {
  if (typeof json !== "object" || json === null) return [];
  const arr = Object.values(json as Record<string, unknown>).find(Array.isArray);
  return (arr as UsdaFood[] | undefined) ?? [];
}

export function writeCatalog(out: string, foods: Iterable<UsdaFood>, now = Date.now()): number {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const tmp = `${out}.tmp`;
  rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
  db.exec(CATALOG_SCHEMA);
  const insert = db.prepare("INSERT OR REPLACE INTO foods (id, source, name, brand, barcode, category, per100, servings, popularity, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)");
  let n = 0;
  db.exec("BEGIN");
  for (const f of foods) {
    const r = usdaFoodToRow(f);
    if (!r) continue;
    insert.run(r.id, r.source, r.name, r.category, JSON.stringify(r.per100), JSON.stringify(r.servings), r.popularity, now);
    n++;
  }
  db.exec("COMMIT");
  db.exec("INSERT INTO foods_fts(foods_fts) VALUES ('optimize'); VACUUM;");
  db.close();
  rmSync(out, { force: true });
  renameSync(tmp, out);
  return n;
}

async function download(file: string, cache: string): Promise<string> {
  const dest = join(cache, file);
  if (existsSync(dest)) return dest;
  mkdirSync(cache, { recursive: true });
  console.log(`downloading ${USDA_BASE}${file}`);
  const res = await fetch(USDA_BASE + file);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  writeFileSync(`${dest}.part`, new Uint8Array(await res.arrayBuffer()));
  renameSync(`${dest}.part`, dest);
  return dest;
}

function* foodsFromZips(files: string[]): Generator<UsdaFood> {
  for (const zip of files) {
    const entries = unzipSync(new Uint8Array(readFileSync(zip)), { filter: (f) => f.name.endsWith(".json") });
    for (const bytes of Object.values(entries)) {
      const foods = foodsOf(JSON.parse(new TextDecoder().decode(bytes)));
      console.log(`${zip.split("/").pop()}: ${foods.length} foods`);
      yield* foods;
    }
  }
}

function* foodsFromDir(dir: string): Generator<UsdaFood> {
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) yield* foodsOf(JSON.parse(readFileSync(join(dir, f), "utf8")));
}

export async function main(argv: string[]) {
  const opt = (name: string, def: string | null) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
  };
  const out = opt("--out", "./catalog.db")!;
  const from = opt("--from", null);
  const cache = opt("--cache", "./.data/usda")!;
  const foods = from ? foodsFromDir(from) : foodsFromZips(await Promise.all(USDA_FILES.map((f) => download(f, cache))));
  const n = writeCatalog(out, foods);
  console.log(`${out}: ${n} foods`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
