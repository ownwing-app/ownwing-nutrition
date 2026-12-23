import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Where Nutrition keeps a person's things: one SQLite database in their own folder (manifest `storage.perPerson`,
 * `managed: true`: Files shows it read-only), next to their meal and progress photos:
 *   <usersDir>/<username>/Nutrition/nutrition.db
 *   <usersDir>/<username>/Nutrition/Photos/<id>.jpg
 * Node's own SQLite (`node:sqlite`), WAL, one process: a write is a transaction, never half done. The shared food
 * database (USDA's, the barcodes Open Food Facts answered) is src/foods.ts's.
 */

/** OwnWing usernames: a lowercase letter, then letters, digits or dashes (2–24 in all). */
const USERNAME = /^[a-z][a-z0-9-]{1,23}$/;
export const FOLDER = "Nutrition";
export const DB_FILE = "nutrition.db";

export function personDir(usersDir: string, usr: string): string {
  // the username comes from a verified token, but a path is a path: check it anyway
  if (!USERNAME.test(usr)) throw new Error("not an OwnWing username");
  return join(usersDir, usr, FOLDER);
}

/** The schema, one step per version; a database is moved up step by step when it opens (`user_version`). */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- the diary: one row per thing eaten. nutrients are the whole entry's (JSON, src/nutrients.ts); per100 and base keep
  -- what it was computed from, so a changed amount is computed again: per100 (a food, by grams) or base (one unit's)
  CREATE TABLE entries (
    id TEXT PRIMARY KEY, day TEXT NOT NULL, meal TEXT NOT NULL, time TEXT, pos REAL NOT NULL DEFAULT 0,
    name TEXT NOT NULL, brand TEXT, food_id TEXT, amount REAL NOT NULL, unit TEXT NOT NULL, unit_grams REAL,
    per100 TEXT, base TEXT, nutrients TEXT NOT NULL, source TEXT NOT NULL, note TEXT, photo TEXT,
    created_via TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX entries_day ON entries(day, meal, pos);
  CREATE INDEX entries_food ON entries(food_id, created_at);
  -- foods of their own (made by hand, from a label, by an agent) and recipes (kind 'recipe', with ingredients)
  CREATE TABLE my_foods (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, brand TEXT, barcode TEXT, per100 TEXT NOT NULL,
    servings TEXT NOT NULL, ingredients TEXT, yield_grams REAL, recipe_servings REAL, notes TEXT, archived INTEGER NOT NULL DEFAULT 0,
    created_via TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX my_foods_barcode ON my_foods(barcode);
  CREATE TABLE favorites (food_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
  -- a saved meal: a group of entries to log again in one go
  CREATE TABLE meals (id TEXT PRIMARY KEY, name TEXT NOT NULL, items TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  -- the body
  CREATE TABLE weights (day TEXT PRIMARY KEY, kg REAL NOT NULL, body_fat REAL, note TEXT, created_at INTEGER NOT NULL);
  CREATE TABLE measurements (id TEXT PRIMARY KEY, day TEXT NOT NULL, kind TEXT NOT NULL, cm REAL NOT NULL, created_at INTEGER NOT NULL);
  CREATE INDEX measurements_day ON measurements(kind, day);
  CREATE TABLE progress_photos (id TEXT PRIMARY KEY, day TEXT NOT NULL, pose TEXT, note TEXT, created_at INTEGER NOT NULL);
  -- water, exercise, fasting, the days themselves
  CREATE TABLE water (id TEXT PRIMARY KEY, day TEXT NOT NULL, ml REAL NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX water_day ON water(day);
  CREATE TABLE exercise (id TEXT PRIMARY KEY, day TEXT NOT NULL, name TEXT NOT NULL, minutes REAL, kcal REAL NOT NULL, steps INTEGER, created_via TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE INDEX exercise_day ON exercise(day);
  CREATE TABLE fasts (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER, target_hours REAL NOT NULL);
  CREATE TABLE days (day TEXT PRIMARY KEY, complete INTEGER, note TEXT);
  -- the weekly check-ins of the coach (src/expenditure.ts): what it saw and what it set
  CREATE TABLE checkins (week TEXT PRIMARY KEY, at INTEGER NOT NULL, expenditure REAL, trend_kg REAL, kcal REAL NOT NULL, protein REAL, carbs REAL, fat REAL, applied INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
  `,
  `
  -- what the phone's health data says of each day (src/health.ts); a weight that came from it says so, so a typed one wins
  CREATE TABLE health (day TEXT PRIMARY KEY, active REAL, resting REAL, steps INTEGER, workouts TEXT NOT NULL, source TEXT NOT NULL, updated_at INTEGER NOT NULL);
  ALTER TABLE weights ADD COLUMN source TEXT;
  `,
  `
  -- how a saved meal is made (its own steps; a recipe in it has its own too)
  ALTER TABLE meals ADD COLUMN notes TEXT;
  `,
  `
  -- how a recipe is cooked and kept (JSON: src/service.ts Cooking), and its own picture's file
  ALTER TABLE my_foods ADD COLUMN cooking TEXT;
  ALTER TABLE my_foods ADD COLUMN photo TEXT;
  `,
];

export type Db = DatabaseSync;

/** Open (and bring up to date) a database file. */
export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: Db) {
  const v = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

/** Run `fn` in one transaction (nested calls join the outer one). */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Each person's database, opened when first needed and kept open (at most `max`; the least recently used closes).
 * `:memory:` as the users folder keeps everything in memory (the tests).
 */
export class People {
  private open = new Map<string, Db>();
  constructor(private usersDir: string, private max = 64) {}

  db(usr: string): Db {
    const hit = this.open.get(usr);
    if (hit) {
      this.open.delete(usr);
      this.open.set(usr, hit);
      return hit;
    }
    let db: Db;
    if (this.usersDir === ":memory:") {
      if (!USERNAME.test(usr)) throw new Error("not an OwnWing username");
      db = openDb(":memory:");
    } else {
      const dir = personDir(this.usersDir, usr);
      mkdirSync(join(dir, "Photos"), { recursive: true });
      db = openDb(join(dir, DB_FILE));
    }
    this.open.set(usr, db);
    while (this.open.size > this.max) {
      const [oldest, odb] = this.open.entries().next().value as [string, Db];
      this.open.delete(oldest);
      odb.close();
    }
    return db;
  }

  /** Where a person's photos go (none in memory). */
  photosDir(usr: string): string | null {
    return this.usersDir === ":memory:" ? null : join(personDir(this.usersDir, usr), "Photos");
  }

  closeAll() {
    for (const db of this.open.values()) db.close();
    this.open.clear();
  }
}
