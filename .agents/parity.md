# Nutrition: web ↔ iPhone ↔ Android parity

Update in the same commit as any feature change (the repo's rule; the legend is the core's `tools/agent/parity.md`):
✅ done there · 🌐 web only (reason) · 📱 phones only · ⏳ planned (date added).

Nutrition is adaptive: every screen is one document (`src/screens/`) that the web, iPhone and Android renderers draw
natively, so a screen is on all three or on none. A row differs only where a platform's renderer or system does.

| Feature | Web | iOS | Android | Notes |
|---|---|---|---|---|
| Sign in with OwnWing (the phones: `/api/auth/phone`) | ✅ | ✅ | ✅ | `src/app.ts` § 1–3 |
| Diary: days, meals, entries with photo, swipe to delete or copy, the day's summary (gauge, macros, fiber) | ✅ | ✅ (2026-12-22) the row's `…` menu, long press or the food's page | ✅ | `src/screens/diary.ts`, `GET /api/day`; a page that mixes blocks and a list is one `scroll`, where the iPhone has no swipe: give each such row a `menu` beside its `swipe` |
| Add food: search (theirs, the USDA database, Open Food Facts on a tap), recent, frequent, favorites, my foods, recipes, saved meals | ✅ | ✅ | ✅ | `addScreen` |
| A food with live nutrition facts as the amount and serving change, %DV | ✅ | ✅ | ✅ | `foodScreen` |
| Meal plan: the week's meals, each one opened (what's in it, how to make it, log it), what to prepare, suggestions, the shopping list with ticks; the day's planned meals in the diary (2026-12-22) | ✅ | ✅ | ✅ | `src/screens/meals.ts`, `GET /api/meal-plan`, `/api/shopping`; AI apps write it (`set_meal_plan`) |
| Recipes: the gallery with pictures, by kind; one opened for any number of portions (what to buy, steps with times, how it keeps), the person's own picture (2026-12-22) | ✅ | ✅ | ✅ | `src/screens/recipes.ts`, `GET /api/gallery`, the built-in ones in `src/ideas.ts` |
| Meal prep: days, dishes and portions; amounts, shopping, the cooking order, fridge and freezer; to and from the week's plan (2026-12-22) | ✅ | ✅ | ✅ | `src/screens/prep.ts`, `src/prep.ts`, `/api/prep`; AI apps set it (`set_meal_prep`) |
| Quick add (numbers), own foods from a label, recipes, saved meals | ✅ | ✅ | ✅ | |
| Barcode: read live by the camera (the core `scanner` block), or the number typed | ✅ | ✅ | ✅ | the web asks for the camera (BarcodeDetector, else zxing-wasm in the renderer); without one, the typed number |
| Water, exercise (added back as set), weigh-ins, measurements, progress photos | ✅ | ✅ | ✅ | |
| Apple Health: energy burned, steps, workouts, weight, body fat; the Activity page; targets from the measured burn | ✅ shows what the iPhone sent | ✅ asks and sends (2026-12-21) | ✅ shows it; ⏳ Android later (2026-12-21): sending from Health Connect | the phone's side is the core's (OwnWing's `tools/agent/parity.md` § Health); rules in `src/health.ts` |
| Fasting: start (backdated), end, history; live activity and its alert at the goal; `fast.done` notification | ✅ | ✅ | ✅ | the web shows the live document in its tab title; the phones' Live Activity / ongoing notification |
| Progress: weight and trend, calories, expenditure, averages, measurements, photos, streak | ✅ | ✅ | ✅ | `progressTab`, `GET /api/history`, `/api/body` |
| Nutrients: 45 tracked, day / 7 / 30 days, the foods that gave each | ✅ | ✅ | ✅ | `nutrientsBody`, `GET /api/nutrients` |
| Plan: first questions, formula / coach / manual targets, macro presets, weekday schedule, micronutrient targets, the weekly check-in | ✅ | ✅ | ✅ | `planTab`, `setupScreen`, `src/targets.ts`, `src/expenditure.ts` |
| Settings: units (kg/lb, cm/in, ml/oz, kcal/kJ), meals, add-back, fast length, check-in day, CSV exports | ✅ | ✅ | ✅ | |
| Logging by AI (a photo or words in the person's AI app) | ✅ | ✅ | ✅ | through OwnWing's MCP gateway (`src/mcp.ts`); no AI inside the app |
| Home search (foods, recipes, what was logged) | ✅ | ✅ | ✅ | `GET /api/search` |
| Wide windows: the diary, progress, nutrients, plan and a food in two columns (`split`, `tiles` in `kit.ts`, `env.width` ≥ 1000), one column on a phone | ✅ | ✅ | ✅ | the same document: an iPad or a wide Android window gets the two columns too |
| Charts: the last 7 days against the target (Diary, wide), calories split at the target and the macro split (Progress), a nutrient day by day (its page), where a food's calories come from | ✅ | ✅ | ✅ | |
