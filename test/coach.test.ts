import { describe, expect, it } from "vitest";
import { MAX_STEP, addDays, checkIn, daysBetween, estimate, fillDays, trend, weekOf, type DayIn, type Estimate } from "../src/expenditure.js";
import { DEFAULT_PLAN, PRESET_SPLITS, ageOn, balanceSchedule, bmr, floorKcal, goalDelta, navyBodyFat, splitMacros, targetsFor, type Plan, type TargetsContext } from "../src/targets.js";

// A 30-year-old man on 2026-12-20: born 1996-06-15, 180 cm.
const DAY = "2026-12-20"; // a Sunday
const man: Plan = { ...DEFAULT_PLAN, sex: "male", birthDate: "1996-06-15", heightCm: 180 };
const woman: Plan = { ...DEFAULT_PLAN, sex: "female", birthDate: "1996-06-15", heightCm: 165 };
const ctx = (weightKg: number | null, bodyFatPct: number | null = null): TargetsContext => ({ weightKg, bodyFatPct, coach: null });

describe("ageOn", () => {
  it("counts whole years, before and after the birthday", () => {
    expect(ageOn("1996-12-21", "2026-12-20")).toBe(29); // birthday is tomorrow
    expect(ageOn("1996-12-20", "2026-12-20")).toBe(30); // birthday today
    expect(ageOn("1996-06-15", DAY)).toBe(30);
  });
  it("is null for no, malformed or future birth dates", () => {
    expect(ageOn(null, DAY)).toBeNull();
    expect(ageOn("15/06/1996", DAY)).toBeNull();
    expect(ageOn("2030-01-01", DAY)).toBeNull();
  });
});

describe("bmr", () => {
  it("Mifflin-St Jeor for a man: 10*80 + 6.25*180 - 5*30 + 5 = 1780", () => {
    expect(bmr(man, DAY, 80)).toEqual({ kcal: 1780, formula: "mifflin" });
  });
  it("Mifflin for a woman: 10*65 + 6.25*165 - 5*30 - 161 = 1370.25", () => {
    const r = bmr(woman, DAY, 65)!;
    expect(r.formula).toBe("mifflin");
    expect(r.kcal).toBeCloseTo(1370.25, 6);
  });
  it("Katch-McArdle with 20 % body fat: 370 + 21.6 * 64 = 1752.4", () => {
    const r = bmr(man, DAY, 80, 20)!;
    expect(r.formula).toBe("katch");
    expect(r.kcal).toBeCloseTo(1752.4, 6);
  });
  it("Katch needs no sex, age or height", () => {
    expect(bmr(DEFAULT_PLAN, DAY, 80, 20)?.formula).toBe("katch");
  });
  it("ignores an implausible body fat (<= 3 or >= 60) and falls back to Mifflin", () => {
    expect(bmr(man, DAY, 80, 3)?.formula).toBe("mifflin");
    expect(bmr(man, DAY, 80, 60)?.formula).toBe("mifflin");
  });
  it("is null without a weight, or without the body for Mifflin", () => {
    expect(bmr(man, DAY, null)).toBeNull();
    expect(bmr(DEFAULT_PLAN, DAY, 80)).toBeNull();
    expect(bmr({ ...man, heightCm: null }, DAY, 80)).toBeNull();
  });
});

describe("goal", () => {
  it("a lose goal of 0.5 kg/week is -0.5*7700/7 = -550 kcal a day; gain is +550; maintain 0", () => {
    expect(goalDelta({ kind: "lose", rateKg: 0.5, targetKg: null })).toBeCloseTo(-550, 9);
    expect(goalDelta({ kind: "gain", rateKg: 0.5, targetKg: null })).toBeCloseTo(550, 9);
    expect(goalDelta({ kind: "maintain", rateKg: 0.5, targetKg: null })).toBe(0);
  });
  it("floors: 1200 female, 1500 male, 1350 unknown", () => {
    expect(floorKcal("female")).toBe(1200);
    expect(floorKcal("male")).toBe(1500);
    expect(floorKcal(null)).toBe(1350);
  });
});

describe("splitMacros (2000 kcal, 80 kg)", () => {
  const split = (p: keyof typeof PRESET_SPLITS) => splitMacros(2000, { preset: p, ...PRESET_SPLITS[p] }, 80);
  it("balanced: protein 25 % = 125 g, fat 30 % = 66.7 -> 67 g, carbs the rest (2000-500-600)/4 = 225 g", () => {
    expect(split("balanced")).toEqual({ protein: 125, carbs: 225, fat: 67 });
  });
  it("highProtein: 2 g/kg = 160 g, fat 67 g, carbs (2000-640-600)/4 = 190 g", () => {
    expect(split("highProtein")).toEqual({ protein: 160, carbs: 190, fat: 67 });
  });
  it("lowCarb: protein 150 g, fat 45 % = 100 g, carbs 25 % = 125 g", () => {
    expect(split("lowCarb")).toEqual({ protein: 150, carbs: 125, fat: 100 });
  });
  it("keto: protein 125 g, fat 70 % = 155.6 -> 156 g, carbs min(rest 25 g, 5 % = 25 g) = 25 g", () => {
    expect(split("keto")).toEqual({ protein: 125, carbs: 25, fat: 156 });
  });
  it("without a weight, a per-kg protein falls back to its share of energy", () => {
    expect(splitMacros(2000, { preset: "highProtein", ...PRESET_SPLITS.highProtein }, null).protein).toBe(150); // 30 % / 4
  });
});

describe("targetsFor: formula mode", () => {
  it("before a weight is known the goal still never goes below the floor: 2000 - 1100 = 900 -> 1500 for a man", () => {
    const t = targetsFor({ ...man, goal: { kind: "lose", rateKg: 1, targetKg: null } }, DAY, ctx(null));
    expect(t).toMatchObject({ kcal: 1500, source: "default" });
  });
  it("maintain: 1780 * 1.375 = 2447.5 -> 2448 kcal; reports bmr and tdee", () => {
    const t = targetsFor(man, DAY, ctx(80));
    expect(t).toMatchObject({ kcal: 2448, bmr: 1780, tdee: 2448, source: "formula", scheduled: 0, belowFloor: false });
  });
  it("lose 0.5 kg/week lowers it by 550: 2447.5 - 550 = 1897.5 -> 1898", () => {
    const t = targetsFor({ ...man, goal: { kind: "lose", rateKg: 0.5, targetKg: null } }, DAY, ctx(80));
    expect(t.kcal).toBe(1898);
    expect(t.tdee).toBe(2448); // the tdee itself is not moved by the goal
  });
  it("gain 0.5 kg/week adds 550: 2447.5 + 550 = 2997.5 -> 2998", () => {
    expect(targetsFor({ ...man, goal: { kind: "gain", rateKg: 0.5, targetKg: null } }, DAY, ctx(80)).kcal).toBe(2998);
  });
  it("body fat switches to Katch: 1752.4 * 1.375 = 2409.55 -> 2410", () => {
    const t = targetsFor(man, DAY, ctx(80, 20));
    expect(t.bmr).toBe(1752);
    expect(t.kcal).toBe(2410);
  });
  it("never goes under the floor on its own: a woman (1370.25 * 1.2 = 1644.3) losing 1 kg/week (-1100) gets 1200", () => {
    const t = targetsFor({ ...woman, activity: "sedentary", goal: { kind: "lose", rateKg: 1, targetKg: null } }, DAY, ctx(65));
    expect(t.kcal).toBe(1200);
    expect(t.belowFloor).toBe(false); // belowFloor is only for a manual number
  });
  it("without a known body it starts from 2000 plus the goal's delta, source default", () => {
    const t = targetsFor({ ...DEFAULT_PLAN, goal: { kind: "lose", rateKg: 0.5, targetKg: null } }, DAY, ctx(null));
    expect(t).toMatchObject({ kcal: 1450, source: "default", bmr: null, tdee: null });
  });
  it("macros follow the preset: balanced at 2447.5 kcal -> protein 153, carbs 275, fat 82", () => {
    // protein 2447.5*.25/4 = 153.0; fat 2447.5*.3/9 = 81.6 -> 82; carbs (2447.5-612-734.25)/4 = 275.3 -> 275
    const t = targetsFor(man, DAY, ctx(80));
    expect([t.protein, t.carbs, t.fat]).toEqual([153, 275, 82]);
  });
});

describe("targetsFor: manual and coach modes", () => {
  it("manual returns the manual numbers", () => {
    const plan: Plan = { ...man, mode: "manual", manual: { kcal: 2100, protein: 140, carbs: 200, fat: 70 } };
    expect(targetsFor(plan, DAY, ctx(80))).toMatchObject({ kcal: 2100, protein: 140, carbs: 200, fat: 70, source: "manual", belowFloor: false });
  });
  it("manual below the sex's floor is flagged but honoured", () => {
    const plan: Plan = { ...woman, mode: "manual", manual: { kcal: 1000, protein: 80, carbs: 100, fat: 40 } };
    const t = targetsFor(plan, DAY, ctx(65));
    expect(t.kcal).toBe(1000);
    expect(t.belowFloor).toBe(true);
  });
  it("coach uses the last check-in's kcal and splits it by the preset", () => {
    const t = targetsFor({ ...man, mode: "coach" }, DAY, { weightKg: 80, bodyFatPct: null, coach: { kcal: 2000, protein: null, carbs: null, fat: null } });
    expect(t).toMatchObject({ kcal: 2000, protein: 125, carbs: 225, fat: 67, source: "coach" });
  });
  it("coach with the custom preset takes the check-in's macros", () => {
    const plan: Plan = { ...man, mode: "coach", macros: { preset: "custom", ...PRESET_SPLITS.balanced } };
    const t = targetsFor(plan, DAY, { weightKg: 80, bodyFatPct: null, coach: { kcal: 2000, protein: 180, carbs: 150, fat: 80 } });
    expect([t.protein, t.carbs, t.fat]).toEqual([180, 150, 80]);
  });
  it("coach mode with no check-in yet falls back to the formula", () => {
    expect(targetsFor({ ...man, mode: "coach" }, DAY, ctx(80))).toMatchObject({ source: "formula", kcal: 2448 });
  });
});

describe("weekday schedule", () => {
  const base: Plan = { ...man, mode: "manual", manual: { kcal: 2000, protein: 125, carbs: 225, fat: 67 }, schedule: [300, 0, 0, 0, 0, 0, 0] };
  it("Sunday (index 0) gets +300 kcal, spread over carbs and fat, protein unchanged", () => {
    // carbs 225*4 = 900 kcal, fat 67*9 = 603 kcal, share base 1503: carbs +300*900/1503/4 = +44.9 -> 270; fat +300*603/1503/9 = +13.4 -> 80
    expect(targetsFor(base, DAY, ctx(80))).toMatchObject({ kcal: 2300, protein: 125, carbs: 270, fat: 80, scheduled: 300 });
  });
  it("another weekday (Monday 2026-12-21) is untouched", () => {
    expect(targetsFor(base, "2026-12-21", ctx(80))).toMatchObject({ kcal: 2000, carbs: 225, fat: 67, scheduled: 0 });
  });
  it("balanceSchedule makes the week add up to zero: +300 on Sunday, -50 on each of the six other days", () => {
    expect(balanceSchedule([300, 0, 0, 0, 0, 0, 0])).toEqual([300, -50, -50, -50, -50, -50, -50]);
  });
  it("balanceSchedule pads a short list and spreads over the free days: +200 Sat and Sun, -80 on five days", () => {
    expect(balanceSchedule([200, 0, 0, 0, 0, 0, 200])).toEqual([200, -80, -80, -80, -80, -80, 200]);
    expect(balanceSchedule([300])).toEqual([300, -50, -50, -50, -50, -50, -50]);
  });
  it("balanceSchedule leaves an all-zero or full schedule alone", () => {
    expect(balanceSchedule([0, 0, 0, 0, 0, 0, 0])).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(balanceSchedule([1, 2, 3, 4, 5, 6, 7])).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe("micronutrient and fibre targets", () => {
  const manual2000: Plan = { ...man, mode: "manual", manual: { kcal: 2000, protein: 125, carbs: 225, fat: 67 } };
  const target = (t: ReturnType<typeof targetsFor>, id: string) => t.micros.find((m) => m.id === id);
  it("fiber is 14 g per 1000 kcal: 2000 kcal -> 28 g, also in the micros list", () => {
    const t = targetsFor(manual2000, DAY, ctx(80));
    expect(t.fiber).toBe(28);
    expect(target(t, "fiber")).toEqual({ id: "fiber", target: 28, limit: false });
  });
  it("fiberPer1000 scales it: 20 per 1000 at 2000 kcal -> 40 g", () => {
    expect(targetsFor({ ...manual2000, fiberPer1000: 20 }, DAY, ctx(80)).fiber).toBe(40);
  });
  it("others default to the Daily Value; sodium is a limit", () => {
    const t = targetsFor(manual2000, DAY, ctx(80));
    expect(target(t, "calcium")).toEqual({ id: "calcium", target: 1300, limit: false });
    expect(target(t, "sodium")).toEqual({ id: "sodium", target: 2300, limit: true });
  });
  it("a person's override wins over the Daily Value, including for fiber", () => {
    const t = targetsFor({ ...manual2000, micros: { calcium: 1000, sodium: 1500, fiber: 35 } }, DAY, ctx(80));
    expect(target(t, "calcium")?.target).toBe(1000);
    expect(target(t, "sodium")?.target).toBe(1500);
    expect(target(t, "fiber")?.target).toBe(35);
  });
  it("energy and macros are not in the micros list", () => {
    const ids = targetsFor(manual2000, DAY, ctx(80)).micros.map((m) => m.id);
    expect(ids).not.toContain("kcal");
    expect(ids).not.toContain("protein");
  });
});

describe("navyBodyFat", () => {
  it("man 180 cm, waist 85, neck 38 -> 16.1 %", () => {
    expect(navyBodyFat("male", 180, 85, 38, null)).toBe(16.1);
  });
  it("woman 165 cm, waist 75, neck 33, hip 95 -> 26.9 %", () => {
    expect(navyBodyFat("female", 165, 75, 33, 95)).toBe(26.9);
  });
  it("is null when a measure is missing or nonsense", () => {
    expect(navyBodyFat(null, 180, 85, 38, null)).toBeNull();
    expect(navyBodyFat("male", 180, 38, 38, null)).toBeNull(); // waist not above neck
    expect(navyBodyFat("female", 165, 75, 33, null)).toBeNull(); // a woman needs hips
  });
});

describe("dates", () => {
  it("addDays crosses months, years and leap days", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-12-20", -6)).toBe("2026-12-14");
  });
  it("daysBetween counts whole days, signed", () => {
    expect(daysBetween("2026-12-14", "2026-12-20")).toBe(6);
    expect(daysBetween("2026-12-20", "2026-12-14")).toBe(-6);
    expect(daysBetween("2026-12-20", "2026-12-20")).toBe(0);
  });
  it("weekOf is the Monday: Sunday 2026-12-20 -> 2026-12-14", () => {
    expect(weekOf("2026-12-20")).toBe("2026-12-14");
    expect(weekOf("2026-12-14")).toBe("2026-12-14"); // a Monday is its own week
    expect(weekOf("2026-12-15")).toBe("2026-12-14"); // Tuesday
    expect(weekOf("2026-12-19")).toBe("2026-12-14"); // Saturday
    expect(weekOf("2027-01-01")).toBe("2026-12-28"); // Friday, across the new year
  });
});

describe("fillDays and trend", () => {
  it("fillDays fills gaps with nulls, sorts, and can extend to a later day", () => {
    const out = fillDays([{ day: "2026-12-03", intake: 1, weightKg: 70 }, { day: "2026-12-01", intake: 2, weightKg: null }], "2026-12-04");
    expect(out.map((d) => d.day)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(out[1]).toEqual({ day: "2026-12-02", intake: null, weightKg: null });
    expect(fillDays([])).toEqual([]);
  });
  it("trend starts at the first weigh-in and moves 10 % per day; a day without one is on the line between its neighbours", () => {
    const days: DayIn[] = [
      { day: "2026-12-01", intake: null, weightKg: 80 },
      { day: "2026-12-02", intake: null, weightKg: null },
      { day: "2026-12-03", intake: null, weightKg: 79 }, // the 2nd counts as 79.5: 79.95, then 79.855
      { day: "2026-12-04", intake: null, weightKg: 80 }, // 79.855 + 0.1 * (80 - 79.855) = 79.87
    ];
    expect(trend(days)).toEqual([80, 79.95, 79.86, 79.87]);
  });
  it("a month without weighing in is a slope, not a jump on the day they do again", () => {
    const days: DayIn[] = Array.from({ length: 31 }, (_, i) => ({ day: `2026-10-${String(i + 1).padStart(2, "0")}`, intake: null, weightKg: i === 0 ? 91 : i === 30 ? 97 : null }));
    const t = trend(days) as number[];
    const steps = t.slice(1).map((v, i) => v - t[i]!);
    expect(Math.max(...steps)).toBeLessThan(0.25);
    expect(t[30]! - t[23]!).toBeGreaterThan(1); // the last week's change is a week's, about 1.4 kg
    expect(t[30]! - t[23]!).toBeLessThan(1.6);
  });
  it("trend is null before the first weigh-in", () => {
    expect(trend([{ day: "2026-12-01", intake: null, weightKg: null }, { day: "2026-12-02", intake: null, weightKg: 75 }])).toEqual([null, 75]);
  });
});

describe("estimate", () => {
  const series = (n: number, intake: number | null, weight: (i: number) => number | null): DayIn[] =>
    Array.from({ length: n }, (_, i) => ({ day: addDays("2026-10-01", i), intake, weightKg: weight(i) }));

  it("a steady 2000 kcal with flat weight over 60 days gives expenditure 2000 with full confidence", () => {
    // trend change is 0, so every window's raw estimate is the mean intake, 2000; with no prior it is used as is
    const e = estimate(series(60, 2000, () => 80), null);
    expect(e.expenditure).toBe(2000);
    expect(e.confidence).toBe(1);
    expect(e.loggedDays).toBe(60);
    expect(e.weeklyChangeKg).toBe(0);
  });
  it("a prior of 2400 is blended away by the data: ends within a kcal of 2000", () => {
    // blend weight = logged/28 reaches 1 on day 28; the 0.25 smoothing closes the rest of the gap geometrically
    const e = estimate(series(90, 2000, () => 80), 2400);
    expect(e.expenditure).toBeGreaterThanOrEqual(2000);
    expect(e.expenditure).toBeLessThanOrEqual(2001);
  });
  it("2500 kcal with weight rising 0.25 kg/week gives about 2500 - 275 = 2225", () => {
    // once the EMA has caught the slope, the 21-day window (20 intervals) holds 20 * 0.25/7 = 0.714 kg: 0.714 * 7700 / 20 = 275
    const e = estimate(series(120, 2500, (i) => 80 + (0.25 / 7) * i), null);
    expect(Math.abs(e.expenditure! - 2225)).toBeLessThan(5);
    expect(e.weeklyChangeKg).toBeCloseTo(0.25, 1);
    expect(e.confidence).toBe(1);
  });
  it("without a prior or data there is no expenditure; with a prior and too little data it stays the prior", () => {
    expect(estimate([], null).expenditure).toBeNull();
    const weightOnly = series(30, null, () => 80); // nothing eaten logged: fewer than half the days
    const e = estimate(weightOnly, 2300);
    expect(e.expenditure).toBe(2300);
    expect(e.confidence).toBe(0);
  });
  it("fewer than two weigh-ins does not update", () => {
    const e = estimate(series(30, 2000, (i) => (i === 0 ? 80 : null)), 2300);
    expect(e.expenditure).toBe(2300);
  });
  it("`until` extends the series with empty days (logged days unchanged)", () => {
    const e = estimate(series(10, 2000, () => 80), null, addDays("2026-10-01", 14));
    expect(e.days).toHaveLength(15);
    expect(e.loggedDays).toBe(10);
  });
});

describe("checkIn", () => {
  const est = (over: Partial<Estimate>): Estimate => ({ days: [], expenditure: 2500, confidence: 1, trendKg: 80, weeklyChangeKg: null, loggedDays: 28, ...over });
  const lose = { kind: "lose", rateKg: 0.5, targetKg: null } as const;
  const maintain = { kind: "maintain", rateKg: 0.5, targetKg: null } as const;
  const WEEK = "2026-12-14";

  it("weekly target = expenditure + goal rate: 2500 - 550 = 1950, on track", () => {
    const c = checkIn(WEEK, est({ weeklyChangeKg: -0.5 }), lose, "male", null, 2000);
    expect(c).toMatchObject({ week: WEEK, kcal: 1950, previousKcal: null, reasons: ["onTrack"] });
  });
  it("no data: keeps the previous target, else the fallback; reason noData", () => {
    expect(checkIn(WEEK, est({ expenditure: null }), lose, "male", 2100, 2000)).toMatchObject({ kcal: 2100, reasons: ["noData"] });
    expect(checkIn(WEEK, est({ expenditure: null }), lose, "male", null, 2000)).toMatchObject({ kcal: 2000, reasons: ["noData"] });
  });
  it("start: under a quarter confidence", () => {
    expect(checkIn(WEEK, est({ confidence: 0.1 }), maintain, "male", null, 2000).reasons).toEqual(["start"]);
  });
  it("caps a big jump up to the previous target + 300: 3000 vs previous 2000 -> 2300", () => {
    const c = checkIn(WEEK, est({ expenditure: 3000 }), maintain, "male", 2000, 2000);
    expect(c.kcal).toBe(2000 + MAX_STEP);
    expect(c.reasons).toEqual(["capped"]);
  });
  it("caps a big drop too: 1600 vs previous 2200 -> 1900", () => {
    const c = checkIn(WEEK, est({ expenditure: 1600 }), maintain, "male", 2200, 2000);
    expect(c.kcal).toBe(1900);
    expect(c.reasons).toEqual(["capped"]);
  });
  it("does not cap a step of exactly 300", () => {
    const c = checkIn(WEEK, est({ expenditure: 2300 }), maintain, "male", 2000, 2000);
    expect(c.kcal).toBe(2300);
    expect(c.reasons).toEqual([]);
  });
  it("floor: a woman's 1300 - 550 = 750 becomes 1200; a man's becomes 1500; unknown sex 1350", () => {
    const low = est({ expenditure: 1300 });
    expect(checkIn(WEEK, low, lose, "female", null, 2000)).toMatchObject({ kcal: 1200, reasons: ["floor"] });
    expect(checkIn(WEEK, low, lose, "male", null, 2000).kcal).toBe(1500);
    expect(checkIn(WEEK, low, lose, null, null, 2000).kcal).toBe(1350);
  });
  it("floor applies after the cap", () => {
    const c = checkIn(WEEK, est({ expenditure: 1300 }), lose, "female", 1400, 2000); // 750 capped to 1100, then floored to 1200
    expect(c.kcal).toBe(1200);
    expect(c.reasons).toEqual(["capped", "floor"]);
  });
  it("faster / slower than the goal's rate (needs more than 0.15 kg/week off)", () => {
    expect(checkIn(WEEK, est({ weeklyChangeKg: -0.8 }), lose, "male", null, 2000).reasons).toEqual(["faster"]); // -0.8 vs -0.5
    expect(checkIn(WEEK, est({ weeklyChangeKg: -0.1 }), lose, "male", null, 2000).reasons).toEqual(["slower"]); // -0.1 vs -0.5
    expect(checkIn(WEEK, est({ weeklyChangeKg: -0.4 }), lose, "male", null, 2000).reasons).toEqual(["onTrack"]);
    expect(checkIn(WEEK, est({ weeklyChangeKg: 0.1 }), maintain, "male", null, 2000).reasons).toEqual(["onTrack"]);
  });
  it("rounds the target to the nearest 10 and the confidence to 2 decimals", () => {
    const c = checkIn(WEEK, est({ expenditure: 2234, confidence: 0.6667 }), maintain, "male", null, 2000);
    expect(c.kcal).toBe(2230);
    expect(c.confidence).toBe(0.67);
  });
});
