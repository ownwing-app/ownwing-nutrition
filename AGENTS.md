# Nutrition: agent guide

A private food, calorie and nutrient tracker, an OwnWing extension (made with `./ownwing ext new nutrition`). It is adaptive: it describes its screens as data
(`src/screens/`) and OwnWing's apps draw them natively; it has no web UI code and no iPhone package. What it does and why: `.agents/design/features.md`. The repo's rules are in the root
`AGENTS.md`; the skills for this kind of work are `ownwing-extension-new`, `ownwing-extension-screens` (the blocks, expressions and
actions), `ownwing-extension-signin`, `ownwing-i18n` and `ownwing-icons`. Keep this file current: add a row to Common changes when a
change taught you where something lives.

Its own agent material is in `.agents/` (it travels with the extension; the core names none of it):
`.agents/parity.md` (its web ↔ iPhone ↔ Android table, updated with every feature change),
`.agents/i18n.json` (its catalogs), `.agents/skills/nutrition-dev/` (its skill; add `nutrition-<topic>`
skills beside it). `tools/scripts/agent/sync-agents.sh` links its skills into `.claude/skills/`.

## Common changes

| The change | Where, in order | Watch for |
|---|---|---|
| Its data (a new field, table or kind of item) | `src/db.ts` (`MIGRATIONS`: a new version, never an edit to a shipped one), the service `src/service.ts` (every route, screen and tool calls it; zod schemas there), then `src/reports.ts` if a screen sums it, the API in `src/app.ts`, the screens in `src/screens/`, `src/mcp.ts`, `test/app.test.ts` | one SQLite database per person under `/users/<username>/Nutrition/`; never trust a username from the request; a write calls `changed()` so screens and agents hear it |
| A screen, or what is on it | `src/screens/` (`home.ts` the six places; `diary.ts`; `food.ts` adding and logging; `insights.ts` progress, nutrients, plan, settings; `kit.ts` the shared pieces and units, and the wide layout: `wideColumn`, `split`, `tiles`, `WIDE`; `NARROW` for a phone in portrait), its route under `/api/ui/` in `src/app.ts`, the path list in `test/app.test.ts` § screens (every screen validated: no errors, no warnings, four languages, metric and imperial) | words through `t.t("nutrition.<what>", "English")`; numbers shown in the person's units with `kit.ts` (`energy`, `weightText`); a builder's `undefined` is dropped by `show()` in `src/app.ts`; Home holds all six places in one document, kept under 110 KB by a test: rows of a list come from one `repeat` template over the data, never one block per item; a page mixing a list with other blocks is one `scroll` (else the phones give the list a second margin), and its rows need a `menu` beside `swipe` (the iPhone has no swipe there); number fields through `numberField`; a `picker` option's label isn't an expression; a `stepper` shows its value itself, so its label names only the thing and its unit; a named weekday comes from `startOfWeek(x, 1)`, never the person's own first day |
| An API route | `src/app.ts` (`route()` maps `NutritionError` and zod errors to translated JSON), `contract/README.md`, a test; a fixture changes with `NUTRITION_WRITE_FIXTURES=1 npx vitest run test/app.test.ts` | bearer or cookie session; 401 JSON; every write needs `X-OwnWing-UI: 1` |
| The meal plan, how a meal is made, the shopping list | `mealPlan`, `plannedOn`, `shoppingList`, `savedMeal` in `src/service.ts` (the plan is one JSON value in `meta`; steps are `notes` on `meals` and recipes), `src/screens/meals.ts` (`dayPlan` is the diary's), `set_meal_plan` in `src/mcp.ts` | weekdays are 1 Monday … 7 Sunday here, 0 Sunday in the calorie schedule; a planned meal is eaten when all its foods are in that meal of the diary |
| A recipe, its page, the gallery; the built-in recipes and their pictures | `src/ideas.ts` (food ids are USDA's, raw weights; an amount in a step goes in braces, `{900 g}`, to follow the portions), `ideas/<slug>.webp` (1000 × 750) and `ideas/credits.json`, `recipeView` / `gallery` / `keepIdea` in `src/service.ts`, `src/screens/recipes.ts` | only pictures whose licence allows it, credited; an idea becomes the person's own recipe when they use it, and then replaces the built-in one in the gallery; the Dockerfile copies `ideas/` |
| Meal prep: amounts, the cooking order, fridge and freezer | `src/prep.ts` (pure: `weave` orders the steps of every dish, `store` splits the days), `mealPrep`, `setPrep`, `changePrep` in `src/service.ts` (one JSON value in `meta`), `src/screens/prep.ts`, `test/prep.test.ts` | one cook has two hands: only a step without `hands` runs beside others, and one oven temperature at a time |
| A nutrient | `src/nutrients.ts` (id, unit, group, Daily Value, USDA numbers, Open Food Facts key), `nutrientName` in `src/screens/kit.ts`, then `npm run catalog` for the database | the catalogue's `per100` keeps only known ids |
| The food database (USDA) or Open Food Facts | `scripts/build-catalog.ts` (`npm run catalog` → `catalog.db`, also the Dockerfile's `catalog` stage), `src/foods.ts` (`Catalog`: search, barcode, kept products), `src/off.ts` (limits: 15 product reads and 10 searches a minute; a User-Agent) | `catalog.db` is built, never committed; Open Food Facts is ODbL: say so where its data shows |
| Barcodes | `barcodeScreen` in `src/screens/food.ts` (the core `scanner` block reads them live on every client; its `onScan` posts the code), `/api/ui/barcode/lookup` in `src/app.ts`, `nutrition.barcode()` in the service | a typed number is a text field (leading zeros); nothing is decoded on the server |
| Targets, the coach, expenditure | `src/targets.ts`, `src/expenditure.ts`, `src/reports.ts` (`targetsOn`, `weeklyCheckIn`), `test/coach.test.ts` | kcal per kg 7700; the check-in moves at most 300 kcal a week and never below the floor |
| What the phone's health data brings (energy burned, steps, workouts, weight) | the manifest's `health.read`, `src/health.ts` (what counts as burned, the usual day), `saveHealth` / `usualBurn` in `src/service.ts`, `daySummary` / `activity` in `src/reports.ts`, `activityScreen` in `src/screens/insights.ts`, `test/health.test.ts`; how the phone reads and sends it is the core's (`packages/contracts/health/README.md`) | active energy already has the workouts in it; a typed weight wins; targets use the two weeks before this Monday, so they don't move daily |
| Fasting, the live activity, its notification | `src/service.ts` (fasts), `src/live.ts`, `src/notify.ts` (`fast.done`), `armFast` in `src/app.ts` | one alarm per person, set again when the server starts |
| A role or permission | `ownwing-extension.json` `auth.roles` (one role, `use`), `ROLE` in `src/app.ts`, a test | a changed manifest needs `./ownwing ext remove nutrition` then `ext add` |
| Photos (a meal's, progress) | `savePhoto` / `photo` in `src/service.ts`, `photoBytes` and `GET /api/photos/:name` in `src/app.ts` | 15 MB cap, type by the first bytes, `nosniff`, only to their owner |
| What the Home search finds | `GET /api/search` in `src/app.ts`, `contract/search.json`, a test | only the person's own |
| A tool or resource for AI apps (MCP) | `src/mcp.ts`, `test/mcp.test.ts` | a write tool is `access: "write"`; tools call the service, never SQL; `run` answers exactly its `outputSchema` (a missing field is an error for the agent after the work was done: the tests refuse it); what an agent can add it can also change and remove |
| A setting | `ownwing-extension.json` `settings`, `src/config.ts`, `compose.yaml` | name it `NUTRITION_…`; `./ownwing ext check` |
| Its icon | `icon.svg` (the ownwing-icons skill: an apple, the leaf its accent) | ext remove + ext add to refresh the launcher |
| New or changed words | `t(…)` calls, then `tools/scripts/i18n/i18n extract` and the translate loop (the ownwing-i18n skill) | never hand-edit `src/locales/` |
| Its listing | `store/listing.json`, then `tools/scripts/app-listing/make.sh extensions/nutrition` (from `scripts/demo-data.ts`, `npm run demo`) (the ownwing-app-listing skill) | a change to its screens, icon, manifest or demo data makes it stale: `checks.sh nutrition` fails until it is made again |
| The web renderer it serves, or its look | not this extension's: `packages/sdk/react` (`tools/agent/trees/ui.md`) | a look only Nutrition needs is a screen made from primitives, not a fork |

## See it

```sh
tools/scripts/agent/checks.sh nutrition i18n           # tests, build, its listing, catalogs
./ownwing ext check extensions/nutrition
npm run catalog                         # the USDA food database into catalog.db (once; ~60 MB download, cached in .data/)
npm run web && npm run build            # the renderer into ./web, then dist/server.js
./ownwing ext preview nutrition                # prints the two variables to start it with, then draws its screens
```

In a stack: a throwaway install (`tools/agent/trees/stack.md` § Testing), then `./ownwing ext add extensions/nutrition --yes`.
