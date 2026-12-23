import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../src/expenditure.js";
import { Catalog } from "../src/foods.js";
import { burned, held, HealthInput, usual, type HealthDay } from "../src/health.js";
import { openDb } from "../src/db.js";
import { activity, daySummary, history, targetsOn } from "../src/reports.js";
import { Nutrition } from "../src/service.js";

/** What the phone sends (OwnWing's packages/contracts/health/README.md), and what Nutrition makes of it. */

let n: Nutrition;
const USR = "sam";
const TODAY = "2026-12-20"; // a Sunday
const clock = { now: () => Date.parse(`${TODAY}T18:00:00Z`) };
const send = (days: unknown[]) => n.saveHealth(USR, HealthInput.parse({ source: "apple-health", timeZone: "Europe/Paris", days }));
const lift = { id: "w1", type: "strength", start: "2026-12-20T17:05:00Z", minutes: 52, kcal: 318 };

beforeEach(() => {
  n = new Nutrition(":memory:", new Catalog(null, ":memory:"), {}, clock);
  n.updateSettings(USR, { sex: "male", birthDate: "1990-06-15", heightCm: 180, activity: "moderate", goal: "lose", rateKg: 0.5, mode: "formula" });
  n.logWeight(USR, "2026-12-01", 80);
});

describe("a day's burn", () => {
  const day = (o: Partial<HealthDay>): HealthDay => ({ day: TODAY, activeKcal: null, restingKcal: null, steps: null, workouts: [], source: "apple-health", updatedAt: 0, ...o });
  it("counts nothing twice", () => {
    expect(burned(300, null)).toBe(300);
    expect(burned(300, day({ steps: 9000 }))).toBe(300); // no energy sent: what was typed stands
    expect(burned(300, day({ activeKcal: 500 }))).toBe(800); // the phone saw no workout: the typed one is another
    expect(burned(300, day({ activeKcal: 640, workouts: [{ ...lift, type: "strength" }] }))).toBe(640); // it saw one: the same
  });
  it("needs four full days to say what is usual, and keeps a watch within reason", () => {
    const full = (activeKcal: number) => day({ activeKcal, restingKcal: 1800 });
    expect(usual([full(500), full(600), full(700)])).toBeNull();
    expect(usual([full(500), full(600), full(700), full(600), day({ activeKcal: 900 }), day({ activeKcal: 50, restingKcal: 300 })])).toEqual({ total: 2400, active: 600, days: 4 });
    expect(held(9000, 2500)).toBe(3325);
    expect(held(900, 2500)).toBe(1875);
    expect(held(2600, null)).toBe(2600);
  });
  it("refuses numbers no body makes, and calls an unknown workout other", () => {
    expect(HealthInput.safeParse({ source: "apple-health", days: [{ day: TODAY, activeKcal: -5 }] }).success).toBe(false);
    expect(HealthInput.safeParse({ source: "apple-health", days: [{ day: "yesterday" }] }).success).toBe(false);
    expect(HealthInput.parse({ source: "apple-health", days: [{ day: TODAY, workouts: [{ ...lift, type: "curling" }] }] }).days[0]!.workouts[0]!.type).toBe("other");
  });
});

describe("what the phone sent", () => {
  it("shows on the day, replaced whole when it is sent again", () => {
    n.addExercise(USR, { day: TODAY, name: "Gym", minutes: 50, kcal: 400 }, "app");
    send([{ day: TODAY, activeKcal: 640.4, restingKcal: 1500, steps: 9412, workouts: [lift] }]);
    expect(daySummary(n, USR, TODAY).exercise).toMatchObject({ kcal: 640, addedBack: 0, health: { steps: 9412, workouts: [{ type: "strength", kcal: 318 }] } });
    send([{ day: TODAY, activeKcal: 700 }]);
    const again = daySummary(n, USR, TODAY).exercise;
    expect(again).toMatchObject({ kcal: 1100, health: { activeKcal: 700, restingKcal: null, steps: null, workouts: [] } });
  });

  it("weighs in, but never over a weight they typed", () => {
    send([{ day: "2026-12-18", weightKg: 79.4, bodyFatPct: 21 }, { day: "2026-12-19", weightKg: 5 }]);
    expect(n.weights(USR).map((w) => [w.day, w.kg, w.bodyFat])).toEqual([["2026-12-01", 80, null], ["2026-12-18", 79.4, 21]]);
    n.logWeight(USR, "2026-12-18", 78.9);
    send([{ day: "2026-12-18", weightKg: 79.4 }, { day: "2026-12-01" }]);
    expect(n.weights(USR).map((w) => w.kg)).toEqual([80, 78.9]);
  });

  it("puts back only what a day burned over the usual one", () => {
    n.updateSettings(USR, { exerciseAddBack: "all" });
    // no usual yet: the workouts
    send([{ day: TODAY, activeKcal: 640, restingKcal: 1500, workouts: [lift] }]);
    expect(daySummary(n, USR, TODAY).exercise.addedBack).toBe(318);
    // the week before last week's Monday to Sunday: 500 a day is their usual
    send(Array.from({ length: 7 }, (_, i) => ({ day: addDays("2026-12-07", i), activeKcal: 500, restingKcal: 1900 })));
    expect(daySummary(n, USR, TODAY).exercise.addedBack).toBe(140);
    send([{ day: TODAY, activeKcal: 300, restingKcal: 1500 }]);
    expect(daySummary(n, USR, TODAY).exercise.addedBack).toBe(0);
  });

  it("sets the target from what the watch measured, and moves it on Mondays only", () => {
    const formula = targetsOn(n, USR, TODAY);
    expect(formula).toMatchObject({ tdeeSource: "formula", source: "formula" });
    send(Array.from({ length: 7 }, (_, i) => ({ day: addDays("2026-12-07", i), activeKcal: 500, restingKcal: 1900 })));
    const t = targetsOn(n, USR, TODAY);
    expect(t).toMatchObject({ tdee: 2400, tdeeSource: "health", kcal: 2400 - 550 });
    // this week's days change nothing until next Monday
    send([{ day: "2026-12-16", activeKcal: 1500, restingKcal: 1900 }]);
    expect(targetsOn(n, USR, TODAY).kcal).toBe(t.kcal);
    expect(targetsOn(n, USR, "2026-12-21").tdee).toBeGreaterThan(2400);
  });

  it("gives the activity page its averages without today, and the history its steps", () => {
    send([{ day: "2026-12-18", activeKcal: 500, restingKcal: 1900, steps: 8000 }, { day: "2026-12-19", activeKcal: 700, restingKcal: 1900, steps: 10000, workouts: [{ ...lift, start: "2026-12-19T17:00:00Z" }] }, { day: TODAY, activeKcal: 20, restingKcal: 1200, steps: 100, workouts: [] }]);
    const a = activity(n, USR, "2026-12-14", TODAY);
    expect(a).toMatchObject({ averages: { total: 2500, active: 600, steps: 9000, workouts: 1 }, updatedAt: clock.now(), usual: null });
    expect(a.days).toHaveLength(7);
    expect(history(n, USR, "2026-12-14", TODAY).days.at(-2)).toMatchObject({ exerciseKcal: 700, restingKcal: 1900, steps: 10000 });
  });

  it("goes when they say so, and what they typed stays", () => {
    n.addExercise(USR, { day: TODAY, name: "Gym", kcal: 400 }, "app");
    send([{ day: TODAY, activeKcal: 640, weightKg: 79 }]);
    n.deleteHealth(USR);
    expect(daySummary(n, USR, TODAY).exercise).toMatchObject({ kcal: 400, health: null });
    expect(n.weights(USR)).toHaveLength(1);
    expect(activity(n, USR, TODAY, TODAY).updatedAt).toBeNull();
  });
});

describe("a database from before", () => {
  it("gets the new table and keeps every weight", () => {
    const file = join(mkdtempSync(join(tmpdir(), "nutrition-")), "nutrition.db");
    openDb(file).close();
    // back to version 1, as 0.2.0 left it
    const old = new DatabaseSync(file);
    old.exec("DROP TABLE health; ALTER TABLE weights DROP COLUMN source; ALTER TABLE meals DROP COLUMN notes; ALTER TABLE my_foods DROP COLUMN cooking; ALTER TABLE my_foods DROP COLUMN photo; PRAGMA user_version = 1; INSERT INTO weights (day, kg, created_at) VALUES ('2026-12-01', 81, 0)");
    old.close();
    const db = openDb(file);
    expect(db.prepare("SELECT kg, source FROM weights").all()).toEqual([{ kg: 81, source: null }]);
    expect(db.prepare("SELECT count(*) AS c FROM health").get()).toEqual({ c: 0 });
    db.close();
  });
});
