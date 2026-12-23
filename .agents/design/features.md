# Nutrition: what it does, and what it replaces

A private food, calorie and nutrient tracker: everything a person logs stays on their own server, in their own folder
(`/users/<username>/Nutrition/nutrition.db`), and nothing leaves it unless they tap "Search Open Food Facts" or look a
barcode up (`NUTRITION_OPEN_FOOD_FACTS=off` stops even that). Decided 2026-12-20 with the owner: adaptive screens on the
web, iPhone and Android; **no AI inside the app**: photos and words go through the person's own AI app, which logs
through OwnWing's MCP gateway (`src/mcp.ts`, tools `nutrition_*`); its own repository, private at first, public under MIT
since 2026-12-23 (`ownwing-app/ownwing-nutrition`).

## The apps it was measured against

MyFitnessPal, Cronometer, MacroFactor, Lose It!, Yazio, Lifesum, Cal AI, Carbon, Foodvisor, SnapCalorie, FatSecret,
Noom (their public feature pages, 2026-12).

| Their feature | Here |
|---|---|
| Food diary by meal, copy a meal or a day, saved meals, recipes, quick add, notes, day complete | ✅ diary, `/api/copy`, saved meals, recipes, quick add, day note and complete flag |
| A large food database; barcode scanning | ✅ USDA FoodData Central (SR Legacy, Foundation, FNDDS: ~13,600 foods, built into the image by `npm run catalog`); Open Food Facts on a tap, kept once asked; barcodes read live by the camera (the `scanner` block) or typed |
| Photo / voice / text logging with AI (Cal AI, SnapCalorie, MFP Meal Scan, Lose It! Snap It) | ✅ through the person's AI app and the MCP tools (`log_food` with an estimate, `attach_meal_photo`, `search_foods`, `lookup_barcode`); the app itself has no model |
| Recipe galleries, meal plans, batch cooking and shopping lists (Yazio, Lifesum, and meal-prep apps) | ✅ sixteen built-in recipes with pictures (Unsplash License, credited) and the person's own, scaled to any portions; a weekly plan; a meal prep of 1 to 14 days with its shopping, one woven cooking order and what to freeze |
| Micronutrients and targets (Cronometer) | ✅ 45 nutrients, FDA Daily Values (21 CFR 101.9) or their own, day / 7 / 30-day reports with the foods that gave them |
| Adaptive expenditure and weekly check-ins (MacroFactor, Carbon) | ✅ trend weight (EMA), expenditure from intake and trend, a weekly check-in capped at ±300 kcal, floors by sex (`src/expenditure.ts`) |
| Goal-based targets, macro presets, weekday calorie schedule (Lifesum, Yazio, MacroFactor) | ✅ Mifflin-St Jeor or Katch-McArdle × activity, presets (balanced, high protein, low carb, keto, low fat, custom), a weekly schedule |
| Weight, body measurements, body fat, progress photos | ✅ weigh-ins with body fat, seven measurements, the U.S. Navy estimate, photos by pose |
| Water, exercise with calories added back | ✅ water by step, exercise added back none / half / all |
| Intermittent fasting (Yazio, Lifesum) | ✅ fasts with a goal, backdated start, live activity, a notification at the goal |
| Streaks, history, CSV export | ✅ |
| Units | ✅ kg / lb, cm / in, ml / oz, kcal / kJ |

## Still to come

- ⏳ A live barcode scanner (the camera reading the code as it's aimed): a core adaptive-UI block, then the barcode
  screen uses it; the photo stays as the fallback. Also a barcode and a scale icon in the core's icon set.
- ✅ (0.3.0) Energy burned, steps, workouts, weight and body fat from Apple Health (the core's `health` manifest block); ⏳ Health Connect on Android.
- ⏳ Reminders to log (OwnWing's notifications on a schedule).
- ⏳ Sharing a recipe or a day with someone else in the home.
