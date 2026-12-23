import type { RecipeInput } from "./service.js";

/**
 * The recipes Nutrition comes with (the gallery's ideas): lean, high in protein, made to cook once and eat for days.
 * Ingredients are the food database's (USDA, by id, raw weights) under the names a shop uses, so their nutrients are
 * worked out, never typed. An amount in a step is in braces, to follow the portions. Pictures: `ideas/<slug>.webp`,
 * credited in `ideas/credits.json`.
 */
export type Idea = Omit<RecipeInput, "category" | "fridgeDays" | "freezerDays" | "steps"> & Required<Pick<RecipeInput, "category" | "fridgeDays" | "freezerDays" | "steps">> & { slug: string };

const F = {
  chicken: ["usda:171077", "Chicken breast"],
  turkey: ["usda:172850", "Ground turkey, 93% lean"],
  beef: ["usda:171790", "Ground beef, 95% lean"],
  salmon: ["usda:175167", "Salmon fillet"],
  shrimp: ["usda:175179", "Shrimp, peeled"],
  tuna: ["usda:171986", "Canned tuna in water, drained"],
  egg: ["usda:171287", "Eggs"],
  whites: ["usda:172183", "Egg whites"],
  yogurt: ["usda:170894", "Greek yogurt, 0%"],
  mozzarella: ["usda:170847", "Mozzarella, part skim"],
  feta: ["usda:173420", "Feta"],
  milk: ["usda:173441", "Milk, 1%"],
  potato: ["usda:170026", "Potatoes"],
  zucchini: ["usda:169291", "Zucchini"],
  pepper: ["usda:170108", "Red peppers"],
  onion: ["usda:170000", "Onions"],
  carrot: ["usda:170393", "Carrots"],
  garlic: ["usda:169230", "Garlic"],
  ginger: ["usda:169231", "Fresh ginger"],
  parsley: ["usda:170416", "Fresh parsley"],
  coriander: ["usda:169997", "Fresh coriander"],
  spinach: ["usda:168462", "Spinach"],
  broccoli: ["usda:170379", "Broccoli"],
  beans: ["usda:169961", "Green beans"],
  cucumber: ["usda:168409", "Cucumber"],
  tomato: ["usda:170457", "Tomatoes"],
  crushed: ["usda:170501", "Crushed tomatoes, canned"],
  lemon: ["usda:167747", "Lemon juice"],
  corn: ["usda:168544", "Corn, frozen"],
  peas: ["usda:170016", "Peas, frozen"],
  olives: ["usda:2710089", "Green olives"],
  chickpeas: ["usda:173801", "Chickpeas, canned, drained"],
  kidney: ["usda:174285", "Kidney beans, canned, drained"],
  black: ["usda:2644285", "Black beans, canned, drained"],
  lentils: ["usda:172420", "Lentils, dry"],
  couscous: ["usda:169699", "Couscous, dry"],
  rice: ["usda:168877", "White rice, dry"],
  oats: ["usda:173904", "Rolled oats"],
  tortilla: ["usda:175037", "Wheat tortillas"],
  oil: ["usda:171413", "Olive oil"],
  soy: ["usda:2707443", "Soy sauce, reduced salt"],
  honey: ["usda:169640", "Honey"],
  chia: ["usda:170554", "Chia seeds"],
  strawberries: ["usda:167762", "Strawberries"],
  blackberries: ["usda:173946", "Blackberries"],
  mint: ["usda:173474", "Fresh mint"],
} as const;

const g = (...items: [keyof typeof F, number][]) => items.map(([f, grams]) => ({ foodId: F[f][0] as string, name: F[f][1] as string, grams }));
const hands = (minutes: number, text: string) => ({ text, minutes, hands: true, uses: null, temp: null });
const pan = (minutes: number, text: string) => ({ text, minutes, hands: true, uses: "stove" as const, temp: null });
const oven = (minutes: number, temp: number, text: string) => ({ text, minutes, hands: false, uses: "oven" as const, temp });
const simmer = (minutes: number, text: string) => ({ text, minutes, hands: false, uses: "stove" as const, temp: null });
const wait = (minutes: number, text: string) => ({ text, minutes, hands: false, uses: null, temp: null });

export const IDEAS: Idea[] = [
  {
    slug: "kefta-potatoes", name: "Kefta meatballs with roast potatoes", category: "main", servings: 5, fridgeDays: 4, freezerDays: 90,
    ingredients: g(["beef", 900], ["egg", 50], ["oats", 50], ["onion", 150], ["garlic", 12], ["parsley", 40], ["potato", 1250], ["zucchini", 500], ["crushed", 400], ["oil", 25]),
    steps: [
      hands(10, "Cut {1250 g} of potatoes into 2.5 cm cubes, skin on. Toss with {15 g} of oil, paprika, cumin and salt."),
      oven(20, 210, "Roast the potatoes on a wide tray."),
      hands(15, "Mix {900 g} of beef, {50 g} of egg, {50 g} of ground oats, grated onion, garlic and parsley with cumin, paprika, cinnamon and salt. Roll into {25} balls."),
      hands(3, "Add {500 g} of sliced zucchini and {10 g} of oil to the potatoes. Put the meatballs on a second tray."),
      oven(17, 210, "Roast both trays, until the meatballs are 71 °C inside."),
      simmer(8, "Simmer {400 g} of crushed tomatoes with garlic, cumin and a pinch of chili."),
      hands(5, "Coat the meatballs in the sauce and fill {5} boxes."),
    ],
    notes: "Oats instead of bread keep the meatballs soft. Finish with lemon and fresh coriander after reheating.",
  },
  {
    slug: "chermoula-chicken", name: "Chermoula chicken, couscous and peppers", category: "main", servings: 5, fridgeDays: 4, freezerDays: 60,
    ingredients: g(["chicken", 1000], ["couscous", 300], ["chickpeas", 240], ["pepper", 400], ["zucchini", 400], ["garlic", 15], ["parsley", 40], ["coriander", 20], ["lemon", 60], ["oil", 25]),
    yieldGrams: 2600,
    steps: [
      hands(8, "Chermoula: chop parsley, coriander and {15 g} of garlic. Mix with {60 g} of lemon juice, {25 g} of oil, cumin, paprika and salt. Keep a third for serving."),
      hands(8, "Coat {1000 g} of chicken in the rest. Slice {400 g} of peppers and {400 g} of zucchini."),
      oven(22, 220, "Roast the chicken on one tray, the vegetables and {240 g} of chickpeas on another, until the chicken is 74 °C inside."),
      wait(5, "Let the chicken rest. Pour {360 ml} of boiling water on {300 g} of couscous and cover."),
      hands(6, "Fluff the couscous, slice the chicken and fill {5} boxes."),
    ],
    notes: "The chermoula you kept goes on cold, after reheating: the chicken stays juicy.",
  },
  {
    slug: "harira", name: "Harira with chicken and lentils", category: "soup", servings: 4, fridgeDays: 4, freezerDays: 90,
    ingredients: g(["chicken", 600], ["lentils", 200], ["crushed", 800], ["onion", 200], ["carrot", 250], ["garlic", 10], ["parsley", 25], ["coriander", 15], ["oil", 15]),
    yieldGrams: 2800,
    steps: [
      hands(8, "Dice {200 g} of onions and {250 g} of carrots, chop {10 g} of garlic."),
      pan(6, "Soften them in {15 g} of oil with ginger, turmeric, cumin and cinnamon."),
      simmer(20, "Add {800 g} of crushed tomatoes, {200 g} of lentils and {1400 ml} of water. Simmer."),
      simmer(15, "Add {600 g} of chicken, whole, and simmer until it is 74 °C inside."),
      hands(5, "Shred the chicken, put it back with parsley, coriander and lemon."),
    ],
    notes: "One pot and no flour: the lentils thicken it. It freezes very well.",
  },
  {
    slug: "salmon-tray", name: "Oven salmon, potatoes and green beans", category: "main", servings: 2, fridgeDays: 2, freezerDays: 0,
    ingredients: g(["salmon", 300], ["potato", 500], ["beans", 300], ["oil", 5], ["lemon", 20], ["garlic", 5]),
    steps: [
      hands(6, "Cut {500 g} of potatoes into wedges. Toss with {5 g} of oil, paprika and salt."),
      oven(20, 200, "Roast the potatoes."),
      hands(3, "Add {300 g} of salmon with lemon, garlic and cumin, and {300 g} of green beans."),
      oven(13, 200, "Roast until the salmon flakes."),
    ],
    notes: "Best the same day. Don't freeze it: cook it again instead, one tray is little work.",
  },
  {
    slug: "egg-wraps", name: "Egg and spinach wraps", category: "breakfast", servings: 1, fridgeDays: 1, freezerDays: 0,
    ingredients: g(["tortilla", 60], ["egg", 100], ["whites", 150], ["mozzarella", 30], ["spinach", 50], ["oil", 3], ["mint", 5]),
    steps: [
      pan(5, "Wilt {50 g} of spinach in {3 g} of oil. Pour in {100 g} of egg whisked with {150 g} of egg whites, salt and cumin. Stir on low heat until just set."),
      pan(3, "Warm {2} tortillas in a dry pan. Fill with the eggs and {30 g} of mozzarella, roll, and toast seam down for a minute."),
    ],
    notes: "With mint tea: green tea and fresh mint, no sugar or one teaspoon at most.",
  },
  {
    slug: "yogurt-berries", name: "Greek yogurt with berries and honey", category: "snack", servings: 1, fridgeDays: 2, freezerDays: 0,
    ingredients: g(["yogurt", 300], ["strawberries", 120], ["blackberries", 60], ["honey", 10]),
    steps: [hands(3, "Weigh {300 g} of yogurt into a bowl or a jar. Add {120 g} of strawberries and {60 g} of blackberries, then {10 g} of honey.")],
    notes: "Frozen berries work. Weigh the honey: a poured spoon is easily twice as much.",
  },
  {
    slug: "chicken-tagine", name: "Chicken tagine with olives and lemon", category: "main", servings: 4, fridgeDays: 4, freezerDays: 90,
    ingredients: g(["chicken", 800], ["onion", 300], ["carrot", 300], ["potato", 600], ["olives", 60], ["garlic", 12], ["coriander", 20], ["lemon", 40], ["oil", 15]),
    yieldGrams: 2100,
    steps: [
      hands(10, "Slice {300 g} of onions, {300 g} of carrots and {600 g} of potatoes."),
      pan(8, "Brown {800 g} of chicken in {15 g} of oil with the onions, garlic, ginger, turmeric and cumin."),
      simmer(30, "Add the carrots, the potatoes and {300 ml} of water. Cover and simmer until the chicken is 74 °C inside."),
      hands(3, "Stir in {60 g} of olives, {40 g} of lemon juice and coriander."),
    ],
    notes: "Olives are salty: taste before you add salt.",
  },
  {
    slug: "turkey-chili", name: "Turkey and bean chili", category: "main", servings: 5, fridgeDays: 4, freezerDays: 120,
    ingredients: g(["turkey", 800], ["kidney", 480], ["crushed", 800], ["pepper", 300], ["onion", 200], ["corn", 200], ["garlic", 12], ["oil", 10]),
    yieldGrams: 2600,
    steps: [
      hands(8, "Dice {200 g} of onions and {300 g} of peppers, chop {12 g} of garlic."),
      pan(8, "Brown {800 g} of turkey in {10 g} of oil with chili powder, cumin and paprika. Add the vegetables."),
      simmer(25, "Add {800 g} of crushed tomatoes, {480 g} of beans and {200 g} of corn. Simmer."),
      hands(3, "Taste, salt and fill {5} boxes."),
    ],
    notes: "Better the next day, and the best of these to freeze.",
  },
  {
    slug: "burrito-bowl", name: "Chicken burrito bowl", category: "main", servings: 5, fridgeDays: 3, freezerDays: 60,
    ingredients: g(["chicken", 900], ["rice", 300], ["black", 480], ["corn", 250], ["pepper", 300], ["tomato", 300], ["coriander", 15], ["lemon", 40], ["oil", 15]),
    yieldGrams: 2950,
    steps: [
      hands(8, "Coat {900 g} of chicken in {15 g} of oil, paprika, cumin, chili and salt. Slice {300 g} of peppers."),
      oven(20, 210, "Roast the chicken and the peppers until the chicken is 74 °C inside."),
      simmer(15, "Cook {300 g} of rice in {600 ml} of water, covered."),
      hands(8, "Dice {300 g} of tomatoes, mix with lemon and coriander. Warm {480 g} of beans and {250 g} of corn. Slice the chicken and fill {5} boxes, the tomatoes apart."),
    ],
    notes: "Cool the rice quickly and keep it 3 days at most.",
  },
  {
    slug: "lentil-soup", name: "Lentil and carrot soup", category: "soup", servings: 5, fridgeDays: 4, freezerDays: 120,
    ingredients: g(["lentils", 400], ["carrot", 400], ["onion", 200], ["crushed", 400], ["spinach", 150], ["garlic", 12], ["lemon", 30], ["oil", 15]),
    yieldGrams: 2900,
    steps: [
      hands(8, "Dice {200 g} of onions and {400 g} of carrots, chop {12 g} of garlic."),
      pan(5, "Soften them in {15 g} of oil with cumin and turmeric."),
      simmer(30, "Add {400 g} of lentils, {400 g} of crushed tomatoes and {1700 ml} of water. Simmer."),
      hands(2, "Stir in {150 g} of spinach and {30 g} of lemon juice."),
    ],
    notes: "With Greek yogurt on top for more protein.",
  },
  {
    slug: "shakshuka", name: "Shakshuka with feta", category: "breakfast", servings: 2, fridgeDays: 1, freezerDays: 0,
    ingredients: g(["egg", 250], ["crushed", 400], ["pepper", 200], ["onion", 100], ["feta", 40], ["garlic", 6], ["parsley", 10], ["oil", 10]),
    steps: [
      hands(5, "Slice {200 g} of peppers and {100 g} of onions."),
      pan(7, "Soften them in {10 g} of oil with garlic, cumin and paprika."),
      simmer(10, "Add {400 g} of crushed tomatoes and simmer until thick."),
      simmer(6, "Make hollows, break in {5} eggs, cover until the whites set."),
      hands(1, "Finish with {40 g} of feta and parsley."),
    ],
    notes: "Make the sauce ahead: it keeps 4 days. Break the eggs in on the day.",
  },
  {
    slug: "tuna-chickpea", name: "Tuna and chickpea salad", category: "salad", servings: 3, fridgeDays: 3, freezerDays: 0,
    ingredients: g(["tuna", 360], ["chickpeas", 360], ["cucumber", 300], ["tomato", 250], ["pepper", 150], ["onion", 50], ["parsley", 25], ["lemon", 45], ["oil", 20]),
    steps: [
      hands(10, "Dice {300 g} of cucumber, {250 g} of tomatoes, {150 g} of peppers and {50 g} of onion. Chop the parsley."),
      hands(4, "Mix with {360 g} of tuna, {360 g} of chickpeas, {45 g} of lemon juice, {20 g} of oil, cumin and salt. Fill {3} boxes."),
    ],
    notes: "No cooking at all: a good second dish for a prep day.",
  },
  {
    slug: "beef-broccoli", name: "Beef and broccoli with rice", category: "main", servings: 4, fridgeDays: 3, freezerDays: 60,
    ingredients: g(["beef", 700], ["broccoli", 700], ["rice", 260], ["soy", 60], ["garlic", 12], ["ginger", 15], ["honey", 12], ["oil", 10]),
    yieldGrams: 2000,
    steps: [
      simmer(15, "Cook {260 g} of rice in {520 ml} of water, covered."),
      hands(6, "Cut {700 g} of broccoli into florets. Chop {12 g} of garlic and {15 g} of ginger."),
      pan(8, "Brown {700 g} of beef in {10 g} of oil with the garlic and the ginger."),
      pan(5, "Add the broccoli and a little water, cover until just tender. Stir in {60 g} of soy sauce and {12 g} of honey."),
      hands(3, "Fill {4} boxes with the rice."),
    ],
    notes: "Undercook the broccoli a little: it finishes when you reheat.",
  },
  {
    slug: "overnight-oats", name: "Overnight oats with yogurt and berries", category: "breakfast", servings: 3, fridgeDays: 4, freezerDays: 0,
    ingredients: g(["oats", 150], ["yogurt", 450], ["milk", 360], ["chia", 30], ["strawberries", 240], ["honey", 20]),
    steps: [
      hands(6, "Stir {150 g} of oats, {450 g} of yogurt, {360 g} of milk, {30 g} of chia and {20 g} of honey. Fill {3} jars."),
      hands(2, "Top with {240 g} of strawberries and put the jars in the fridge overnight."),
    ],
    notes: "Breakfast for days, with no cooking.",
  },
  {
    slug: "shrimp-rice", name: "Garlic shrimp with rice and peas", category: "main", servings: 3, fridgeDays: 2, freezerDays: 0,
    ingredients: g(["shrimp", 600], ["rice", 200], ["peas", 300], ["garlic", 15], ["parsley", 20], ["lemon", 40], ["oil", 15]),
    yieldGrams: 1550,
    steps: [
      simmer(15, "Cook {200 g} of rice in {400 ml} of water, covered. Add {300 g} of peas for the last 3 minutes."),
      hands(4, "Chop {15 g} of garlic and the parsley. Pat {600 g} of shrimp dry."),
      pan(5, "Cook the shrimp in {15 g} of oil with garlic, paprika and chili until pink."),
      hands(2, "Finish with {40 g} of lemon juice and parsley over the rice."),
    ],
    notes: "Reheat gently: shrimp toughen fast.",
  },
  {
    slug: "brochettes", name: "Chicken brochettes with salad and couscous", category: "main", servings: 4, fridgeDays: 3, freezerDays: 60,
    ingredients: g(["chicken", 800], ["yogurt", 150], ["pepper", 300], ["onion", 150], ["couscous", 220], ["cucumber", 300], ["tomato", 300], ["lemon", 40], ["garlic", 8], ["oil", 15]),
    yieldGrams: 2350,
    steps: [
      hands(10, "Cube {800 g} of chicken. Mix with {150 g} of yogurt, garlic, cumin, paprika, salt and half of {40 g} of lemon juice."),
      hands(8, "Thread the chicken with {300 g} of peppers and {150 g} of onions."),
      oven(18, 220, "Roast on a rack, turning once, until the chicken is 74 °C inside."),
      wait(5, "Pour {270 ml} of boiling water on {220 g} of couscous and cover."),
      hands(6, "Dice {300 g} of cucumber and {300 g} of tomatoes with {15 g} of oil and the rest of the lemon. Fill {4} boxes, the salad apart."),
    ],
    notes: "Marinated the night before, the chicken is softer.",
  },
];

const BY_SLUG = new Map(IDEAS.map((i) => [i.slug, i]));
export const ideaOf = (slug: string): Idea | null => BY_SLUG.get(slug) ?? null;

const SHOP = new Map<string, string>(Object.values(F).map(([id, name]) => [id, name]));
/** What a shop calls one of the food database's foods ("Chicken, broiler or fryers, breast…" is chicken breast). */
export const shopName = (foodId: string | null): string | null => (foodId ? (SHOP.get(foodId) ?? null) : null);
