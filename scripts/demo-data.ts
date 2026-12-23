/**
 * Demo data for the store screenshots: a person's whole Nutrition, filled through the service layer only, so every
 * screen has something to show: five weeks of diary, weights, water, exercise, measurements, two progress photos,
 * a fast going, two applied check-ins, recipes, saved meals, a week's plan and a meal prep. Fictional and fixed (a seeded generator), every
 * instant relative to now, so a screen taken right after shows the same thing.
 *
 *   npm run --silent demo -- <users dir> [username…]      (default: alice)
 *
 * It deletes and recreates <users dir>/<username>/Nutrition for each name (`./ownwing ext preview` and the listing
 * tool sign in as `preview`, so seed that name). The built-in recipes need the food database: `npm run catalog` first. TypeScript with `.js` import specifiers: `npm run demo` bundles
 * it with esbuild to `.data/demo-data.mjs` (dependencies external) and runs that, like `npm run catalog`.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Catalog } from "../src/foods.js";
import { addDays, weekOf } from "../src/expenditure.js";
import type { HealthInput, WorkoutType } from "../src/health.js";
import { applyCheckIn } from "../src/reports.js";
import { Nutrition, type ItemInput } from "../src/service.js";

const [users, ...rest] = process.argv.slice(2);
if (!users) {
  console.error("usage: npm run --silent demo -- <users dir> [username…]");
  process.exit(2);
}
const names = rest.length ? rest : ["alice"];

const TZ = "Europe/Paris";
const DAYS = 35; // today and the 34 days before
const realNow = Date.now();
let T = realNow;
const clock = { now: () => T };

// ───── Time and chance

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20260412);
const pick = <X>(xs: X[]): X => xs[Math.floor(rng() * xs.length)];
const between = (lo: number, hi: number) => lo + rng() * (hi - lo);
const r1 = (v: number) => Math.round(v * 10) / 10;

const fmt = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const offsetAt = (ms: number) => {
  const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
};
/** The instant a wall-clock time on a day was, in the person's zone. */
const at = (day: string, hm: string) => {
  const guess = Date.parse(`${day}T${hm}:00Z`);
  return guess - offsetAt(guess);
};
const hm = (minutes: number) => {
  const m = Math.min(Math.round(minutes), 23 * 60 + 59);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 Sunday

// ───── The foods: per 100 g, the serving, as a person would have entered them

type Per100 = { kcal: number; protein: number; carbs: number; fat: number; fiber: number; sugar: number; satFat: number; sodium: number; potassium: number; calcium: number; iron: number; vitC: number };
type FoodDef = { name: string; brand?: string; label: string; grams: number; per100: Per100 };
const P = (kcal: number, protein: number, carbs: number, fat: number, fiber: number, sugar: number, satFat: number, sodium: number, potassium: number, calcium: number, iron: number, vitC: number): Per100 => ({ kcal, protein, carbs, fat, fiber, sugar, satFat, sodium, potassium, calcium, iron, vitC });

const FOODS = {
  oats: { name: "Rolled oats", label: "1 serving (50 g)", grams: 50, per100: P(379, 13.2, 67.7, 6.5, 10.1, 1.0, 1.2, 6, 362, 52, 4.3, 0) },
  yogurt: { name: "Greek yogurt, 2%", label: "1 pot (150 g)", grams: 150, per100: P(73, 10, 3.9, 1.9, 0, 3.6, 1.2, 36, 141, 111, 0.04, 0) },
  berries: { name: "Mixed berries", label: "1 handful (80 g)", grams: 80, per100: P(50, 0.7, 12, 0.3, 3.5, 7, 0, 1, 90, 8, 0.3, 12) },
  egg: { name: "Egg", label: "1 large egg", grams: 50, per100: P(143, 12.6, 0.7, 9.5, 0, 0.4, 3.1, 142, 138, 56, 1.75, 0) },
  toast: { name: "Wholegrain toast", label: "1 slice", grams: 35, per100: P(252, 12.5, 43, 3.5, 7, 4.5, 0.7, 450, 250, 90, 2.8, 0) },
  chicken: { name: "Chicken breast, cooked", label: "1 fillet (130 g)", grams: 130, per100: P(165, 31, 0, 3.6, 0, 0, 1, 74, 256, 15, 1.0, 0) },
  rice: { name: "Basmati rice, cooked", label: "1 cup (160 g)", grams: 160, per100: P(130, 2.7, 28, 0.3, 0.4, 0.1, 0.1, 1, 35, 10, 0.2, 0) },
  salmon: { name: "Salmon, baked", label: "1 fillet (140 g)", grams: 140, per100: P(206, 22, 0, 12, 0, 0, 2.5, 61, 384, 15, 0.3, 0) },
  broccoli: { name: "Broccoli, steamed", label: "1 cup (150 g)", grams: 150, per100: P(35, 2.4, 7.2, 0.4, 3.3, 1.4, 0.1, 41, 293, 40, 0.7, 64.9) },
  lentilSoup: { name: "Lentil soup", label: "1 bowl (300 g)", grams: 300, per100: P(60, 4, 9, 1, 3.5, 1.5, 0.2, 280, 230, 20, 1.6, 2) },
  pasta: { name: "Whole-wheat pasta, cooked", label: "1 plate (220 g)", grams: 220, per100: P(124, 5.3, 25, 0.5, 3.9, 0.8, 0.1, 4, 62, 21, 1.5, 0) },
  tomatoes: { name: "Cherry tomatoes", label: "1 bowl (150 g)", grams: 150, per100: P(18, 0.9, 3.9, 0.2, 1.2, 2.6, 0, 5, 237, 10, 0.3, 14) },
  apple: { name: "Apple", label: "1 medium (180 g)", grams: 180, per100: P(52, 0.3, 13.8, 0.2, 2.4, 10.4, 0, 1, 107, 6, 0.1, 4.6) },
  banana: { name: "Banana", label: "1 medium (118 g)", grams: 118, per100: P(89, 1.1, 22.8, 0.3, 2.6, 12.2, 0.1, 1, 358, 5, 0.3, 8.7) },
  almonds: { name: "Almonds", label: "1 handful (28 g)", grams: 28, per100: P(579, 21, 22, 50, 12.5, 4.4, 3.8, 1, 733, 269, 3.7, 0) },
  bar: { name: "Protein bar, cookies and cream", brand: "Peak Bar", label: "1 bar (55 g)", grams: 55, per100: P(370, 33, 35, 10, 8, 5, 4, 300, 200, 150, 2.5, 0) },
  coffee: { name: "Coffee with milk", label: "1 cup (200 ml)", grams: 200, per100: P(20, 1.0, 1.6, 1.0, 0, 1.6, 0.6, 15, 70, 38, 0.02, 0) },
  oil: { name: "Olive oil", label: "1 tbsp (10 g)", grams: 10, per100: P(884, 0, 0, 100, 0, 0, 14, 2, 1, 1, 0.6, 0) },
} satisfies Record<string, FoodDef>;
/** a plate is a little bigger than the household serving the foods are weighed in */
const PORTION = 1.3;
type Key = keyof typeof FOODS | "oatsRecipe";

// ───── A day's meals: what each is made of (a number is grams; `n` servings of the food's own serving)

type Item = { f: Key; g?: number; n?: number };
const BREAKFAST: Item[][] = [
  [{ f: "oatsRecipe", n: 1 }, { f: "banana", n: 1 }],
  [{ f: "oatsRecipe", n: 1.5 }],
  [{ f: "oats", g: 70 }, { f: "yogurt", g: 150 }],
  [{ f: "egg", n: 3 }, { f: "toast", n: 3 }],
  [{ f: "yogurt", g: 250 }, { f: "almonds", g: 28 }],
  [{ f: "yogurt", g: 200 }, { f: "berries", g: 120 }],
];
const LUNCH: Item[][] = [
  [{ f: "chicken", g: 170 }, { f: "rice", g: 220 }],
  [{ f: "lentilSoup", g: 400 }, { f: "toast", n: 3 }],
  [{ f: "salmon", g: 150 }, { f: "rice", g: 200 }],
  [{ f: "chicken", g: 150 }, { f: "pasta", g: 250 }],
  [{ f: "chicken", g: 160 }, { f: "tomatoes", n: 2 }, { f: "toast", n: 2 }],
];
const DINNER: Item[][] = [
  [{ f: "salmon", g: 170 }, { f: "rice", g: 200 }, { f: "broccoli", g: 200 }],
  [{ f: "pasta", g: 280 }, { f: "chicken", g: 140 }],
  [{ f: "lentilSoup", g: 450 }, { f: "toast", n: 3 }],
  [{ f: "egg", n: 3 }, { f: "toast", n: 3 }, { f: "broccoli", g: 150 }],
  [{ f: "chicken", g: 170 }, { f: "rice", g: 150 }, { f: "broccoli", g: 180 }],
];
const SNACKS: Item[] = [{ f: "apple", n: 1 }, { f: "almonds", n: 1 }, { f: "bar", n: 1 }, { f: "yogurt", g: 125 }, { f: "banana", n: 1 }, { f: "coffee", n: 1 }];

// ───── A small valid PNG: a soft gradient with a lighter figure, for the progress photos

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function gradientPng(top: [number, number, number], bottom: [number, number, number], figure: [number, number, number]): Uint8Array {
  const w = 120;
  const h = 160;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const k = y / (h - 1);
      // a head and a torso, as two soft ellipses
      const head = ((x - 60) / 14) ** 2 + ((y - 38) / 17) ** 2;
      const torso = ((x - 60) / 30) ** 2 + ((y - 105) / 52) ** 2;
      const inside = Math.min(head, torso) <= 1;
      for (let c = 0; c < 3; c++) raw[row + 1 + x * 3 + c] = Math.round(inside ? figure[c] : top[c] + (bottom[c] - top[c]) * k);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}

// ───── One person

function seed(usr: string) {
  rmSync(join(users, usr, "Nutrition"), { recursive: true, force: true });
  T = realNow;
  const n = new Nutrition(users, new Catalog(process.env.NUTRITION_CATALOG ?? "catalog.db", ":memory:"), {}, clock);

  n.updateSettings(usr, { sex: "female", birthDate: "1991-04-12", heightCm: 168, activity: "light", goal: "lose", rateKg: 0.4, targetKg: 62, mode: "coach", preset: "highProtein", onboarded: true });
  n.seen(usr, TZ);
  const today = n.today(usr);
  const dayAt = (i: number) => addDays(today, i - (DAYS - 1)); // i = 0 the oldest, DAYS - 1 today

  // their own foods, entered per serving like the app's form does
  const ids = {} as Record<Key, string>;
  for (const [key, d] of Object.entries(FOODS) as [keyof typeof FOODS, FoodDef][]) {
    const nutrients: Record<string, number> = {};
    for (const [k, v] of Object.entries(d.per100)) nutrients[k] = Math.round(v * d.grams) / 100;
    ids[key] = n.createFood(usr, { name: d.name, brand: d.brand ?? null, servingLabel: d.label, servingGrams: d.grams, nutrients }, "app").id;
  }
  const recipe = n.saveRecipe(
    usr,
    {
      name: "Overnight oats",
      servings: 2,
      category: "breakfast",
      idea: "overnight-oats",
      notes: "Stir everything in a jar, leave it in the fridge overnight, top with the berries in the morning.",
      ingredients: [
        { foodId: ids.oats, grams: 80 },
        { foodId: ids.yogurt, grams: 200 },
        { foodId: ids.berries, grams: 100 },
        { foodId: ids.almonds, grams: 15 },
      ],
    },
    "app",
  );
  ids.oatsRecipe = recipe.id;

  const toItem = (it: Item): ItemInput => (it.g !== undefined ? { foodId: ids[it.f], grams: Math.round((it.g * PORTION) / 5) * 5 } : { foodId: ids[it.f], amount: it.n ?? 1 });
  const log = (day: string, meal: string, time: string, items: ItemInput[], via: "app" | "agent" = "app", source?: "food" | "quick" | "ai") => {
    T = Math.min(at(day, time), realNow);
    return n.log(usr, { day, meal, time, items, source }, via);
  };

  const saved: Record<string, string[]> = {};
  for (let i = 0; i < DAYS; i++) {
    const day = dayAt(i);
    const isToday = i === DAYS - 1;
    const weekend = weekday(day) === 0 || weekday(day) === 6;
    const b = [...pick(BREAKFAST)];
    const l = [...pick(LUNCH)];
    const d = [...pick(DINNER)];
    // some meals are lighter: one thing less
    if (b.length > 1 && rng() < 0.3) b.pop();
    if (l.length > 1 && rng() < 0.25) l.pop();
    if (d.length > 2 && rng() < 0.4) d.pop();
    const snack: Item[] = rng() < 0.8 ? [pick(SNACKS)] : [];
    if (snack.length && rng() < 0.3) snack.push(pick(SNACKS.slice(0, 5)));
    const parts = { breakfast: b, lunch: l, dinner: d, snacks: snack };
    // 3 to 6 entries: the snacks go first, then the last item of the fullest meal
    const count = () => Object.values(parts).reduce((a, x) => a + x.length, 0);
    // a treat typed as numbers takes the snack's place
    const treat = (weekend && i % 7 === 5 && !isToday) || i === 9;
    if (treat) parts.snacks = [];
    while (count() > 6 - (treat ? 1 : 0)) {
      if (parts.snacks.length) parts.snacks.pop();
      else [parts.dinner, parts.lunch, parts.breakfast].sort((x, y) => y.length - x.length)[0].pop();
    }
    // and a busy day logs less
    for (let k = 0; k < 2; k++) if (rng() < 0.3 && count() > 3) (parts.snacks.length ? parts.snacks : [parts.dinner, parts.lunch, parts.breakfast].sort((x, y) => y.length - x.length)[0]).pop();
    if (i === DAYS - 3) parts.dinner = [];
    if (isToday) {
      parts.dinner = [];
      parts.snacks = [];
    }
    const entryIds = {
      breakfast: log(day, "breakfast", hm(between(7 * 60 + 20, 8 * 60 + 40)), parts.breakfast.map(toItem)).map((e) => e.id),
      lunch: log(day, "lunch", hm(between(12 * 60 + 10, 13 * 60 + 15)), parts.lunch.map(toItem)).map((e) => e.id),
    };
    if (!isToday) {
      if (parts.dinner.length) log(day, "dinner", hm(between(19 * 60, 20 * 60 + 15)), parts.dinner.map(toItem));
      if (parts.snacks.length) log(day, "snacks", hm(between(16 * 60, 16 * 60 + 45)), parts.snacks.map(toItem));
    }
    // a lunch and a breakfast worth saving: the first of their kind this week
    if (i === 20) saved["Chicken and rice"] = entryIds.lunch;
    if (i === 24) saved["Yogurt bowl"] = entryIds.breakfast;

    // days with a treat: numbers only, as a person types them
    if (weekend && i % 7 === 5 && !isToday) log(day, "snacks", "17:30", [{ name: "Almond croissant (bakery)", nutrients: { kcal: 310, protein: 6, carbs: 31, fat: 18, sugar: 12, sodium: 190 } }], "app", "quick");
    if (i === 9) log(day, "snacks", "10:40", [{ name: "Oat latte at the café", nutrients: { kcal: 140, protein: 3, carbs: 20, fat: 5, sugar: 7, sodium: 100 } }], "app", "quick");

    if (!isToday) n.setDay(usr, day, { complete: true });
  }

  // an agent logged a dinner from a photo of it
  const padThaiDay = dayAt(DAYS - 3);
  T = at(padThaiDay, "20:30");
  n.log(usr, { day: padThaiDay, meal: "dinner", time: "20:30", source: "ai", items: [{ name: "Pad thai (from a photo)", amount: 1, unit: "plate", note: "Estimated from the photo: about 350 g, with prawns and peanuts.", nutrients: { kcal: 640, protein: 27, carbs: 78, fat: 24, fiber: 5, sugar: 14, sodium: 1450, potassium: 520, calcium: 110, iron: 3.2, vitC: 14 } }] }, "agent");
  n.setDay(usr, dayAt(DAYS - 8), { note: "Dinner out with friends" });

  const meal: Record<string, string> = {};
  for (const [name, entryIds] of Object.entries(saved)) meal[name] = n.saveMeal(usr, name, { entryIds }).id;
  n.updateSavedMeal(usr, meal["Chicken and rice"], { notes: "1. Cook the rice.\n2. Season the chicken and grill it 6 minutes a side.\n3. Let it rest 5 minutes, slice it over the rice." });
  meal.oats = n.createMeal(usr, "Overnight oats and a banana", [{ foodId: ids.oatsRecipe, amount: 1 }, { foodId: ids.banana, amount: 1 }]).id;
  meal.salmon = n.createMeal(usr, "Salmon, rice and broccoli", [{ foodId: ids.salmon, grams: 150 }, { foodId: ids.rice, grams: 180 }, { foodId: ids.broccoli, grams: 150 }], "1. Heat the oven to 200 °C and put the rice on.\n2. Bake the salmon and the broccoli for 12 minutes.\n3. Finish with lemon.").id;
  n.setMealPlan(usr, {
    items: [
      { weekdays: [1, 2, 3, 4, 5], meal: "breakfast", savedMealId: meal.oats },
      { weekdays: [6, 7], meal: "breakfast", savedMealId: meal["Yogurt bowl"] },
      { weekdays: [1, 2, 3, 4, 5, 6, 7], meal: "lunch", savedMealId: meal["Chicken and rice"] },
      { weekdays: [1, 2, 3, 4, 5, 6, 7], meal: "dinner", savedMealId: meal.salmon },
    ],
    prep: [
      { weekday: 7, text: "Make two jars of overnight oats and cook the rice for three days." },
      { weekday: 3, text: "Grill the chicken for the rest of the week." },
    ],
    tips: [
      { title: "Measure the oil", text: "One tablespoon is about 120 kcal: a spoon, not a pour." },
      { title: "Protein at breakfast", text: "The yogurt in the oats keeps you full until lunch." },
    ],
  });

  // two of the built-in recipes made theirs, and a meal prep for the five days from tomorrow
  const chili = n.keepIdea(usr, "turkey-chili", "app");
  n.keepIdea(usr, "shakshuka", "app");
  n.setPrep(usr, {
    start: addDays(today, 1),
    days: 5,
    items: [{ recipe: chili.id, meal: "dinner" }, { recipe: "burrito-bowl", meal: "lunch" }],
  }, "app");

  // weight: nearly every morning, 68.4 down to 66.9, with the ups and downs of a real week
  const skipped = new Set([4, 12, 20, 27]);
  for (let i = 0; i < DAYS; i++) {
    if (skipped.has(i)) continue;
    const k = i / (DAYS - 1);
    const edge = i === 0 || i === DAYS - 1;
    const noise = edge ? 0 : (rng() + rng() - 1) * 0.42 + (weekday(dayAt(i)) === 1 ? 0.18 : 0);
    const kg = i === 0 ? 68.4 : i === DAYS - 1 ? 66.9 : 68.4 - 1.5 * k + noise;
    T = at(dayAt(i), hm(between(6 * 60 + 50, 7 * 60 + 25)));
    n.logWeight(usr, dayAt(i), r1(kg));
  }

  // water most days, in glasses and bottles
  for (let i = 0; i < DAYS; i++) {
    if ([6, 15, 23].includes(i)) continue;
    const day = dayAt(i);
    const isToday = i === DAYS - 1;
    const pours = isToday ? [250, 500] : Array.from({ length: 4 + Math.floor(rng() * 3) }, () => pick([250, 330, 500]));
    let h = 8 * 60;
    for (const ml of pours) {
      T = Math.min(at(day, hm(h)), realNow);
      n.addWater(usr, day, ml);
      h += Math.round(between(90, 160));
    }
  }

  // exercise two or three times a week
  const plan: Record<number, { name: string; minutes: number; kcal: number; steps: number | null }[]> = {
    1: [{ name: "Walk", minutes: 45, kcal: 170, steps: 6100 }],
    3: [{ name: "Run", minutes: 32, kcal: 310, steps: 4900 }],
    5: [{ name: "Strength training", minutes: 40, kcal: 190, steps: null }],
    6: [{ name: "Long walk", minutes: 70, kcal: 270, steps: 9300 }],
    0: [{ name: "Walk", minutes: 35, kcal: 140, steps: 4700 }],
  };
  // her watch sees them: they come with the phone's health data, the days' whole burn around them
  const KIND: Record<string, WorkoutType> = { Walk: "walking", "Long walk": "walking", Run: "running", "Strength training": "strength" };
  const health: HealthInput["days"] = [];
  const luck = mulberry32(20261221);
  for (let i = 0; i < DAYS; i++) {
    const day = dayAt(i);
    const options = plan[weekday(day)];
    const isToday = i === DAYS - 1;
    const part = isToday ? 0.55 : 1; // today isn't over
    const d: HealthInput["days"][number] = { day, activeKcal: Math.round((270 + luck() * 90) * part), restingKcal: Math.round((1395 + luck() * 30) * part), steps: Math.round((4200 + luck() * 2600) * part), workouts: [] };
    health.push(d);
    if (!options || (!isToday && rng() < 0.4 + (weekday(day) === 5 ? 0.2 : 0))) continue;
    for (const e of options) {
      const jitter = 0.9 + rng() * 0.2;
      const kcal = Math.round(e.kcal * jitter);
      d.workouts.push({ id: `${day}-${e.name}`, type: KIND[e.name] ?? "other", start: new Date(Math.min(at(day, "07:20"), realNow)).toISOString(), minutes: Math.round(e.minutes * jitter), kcal });
      d.activeKcal! += kcal;
      d.steps! += e.steps ? Math.round(e.steps * jitter) : 0;
    }
  }
  T = realNow;
  n.saveHealth(usr, { source: "apple-health", timeZone: TZ, days: health });

  // measurements and two progress photos
  const measure = (i: number, kind: "waist" | "hips" | "neck", cm: number) => {
    T = at(dayAt(i), "07:40");
    n.logMeasurement(usr, dayAt(i), kind, cm);
  };
  measure(0, "waist", 78.5);
  measure(0, "hips", 95.2);
  measure(0, "neck", 31.5);
  measure(14, "waist", 77.6);
  measure(29, "waist", 76.9);
  measure(29, "hips", 94.6);
  measure(29, "neck", 31.2);
  T = at(dayAt(1), "07:45");
  n.addProgressPhoto(usr, dayAt(1), gradientPng([201, 214, 232], [233, 238, 246], [120, 140, 168]), "front");
  T = at(dayAt(DAYS - 4), "07:45");
  n.addProgressPhoto(usr, dayAt(DAYS - 4), gradientPng([207, 224, 214], [238, 244, 238], [108, 150, 128]), "front");

  // fasts: some finished (14 to 17 hours), and one going, 13 hours in of 16
  for (const ago of [30, 26, 21, 16, 11, 6, 3]) {
    const start = at(addDays(today, -ago), "20:00");
    const hours = r1(between(14, 17.5));
    T = start + 60_000;
    n.startFast(usr, 16, start);
    T = start + hours * 3_600_000;
    n.endFast(usr);
  }
  T = realNow;
  n.startFast(usr, 16, realNow - 13 * 3_600_000);

  // the coach's last two check-ins, as it made them on those Mondays from what was logged by then
  for (const back of [14, 7]) {
    const monday = addDays(weekOf(today), -back);
    T = at(monday, "08:00");
    applyCheckIn(n, usr);
  }
  T = realNow;

  return { n, today, dayAt };
}

for (const usr of names) {
  const { n, today } = seed(usr);
  const e = n.entries(usr, today);
  console.log(`${usr}: ${n.loggedDays(usr).length} days logged, ${n.weights(usr).length} weights, ${n.checkins(usr).length} check-ins, today ${today} with ${e.length} entries`);
}
