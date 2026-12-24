<p align="center">
  <img src="icon.svg" width="96" alt="">
</p>

<h1 align="center">Nutrition</h1>

<p align="center">Eat well, privately, on every device. A <a href="https://ownwing.app/apps/">community app</a> for <a href="https://github.com/ownwing-app/ownwing">OwnWing</a>.</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="store/feature-dark.webp">
    <img src="store/feature-light.webp" width="820" alt="Nutrition on a phone: meals, a plan for the week and recipes with pictures">
  </picture>
</p>

A private food, calorie and nutrient tracker for OwnWing: a food diary by meal, the USDA food database built in and
Open Food Facts on a tap, barcodes, recipes with pictures, meal prep and shopping lists, saved meals, 45 nutrients against their Daily Values, weigh-ins with a
trend and body measurements, progress photos, water, exercise, intermittent fasting, and a coach that works out your
expenditure from what you eat and weigh and sets your targets every week. Your AI app logs a meal from a photo or a
sentence through OwnWing's MCP gateway; Nutrition itself runs no model and sends nothing anywhere unless you look a
product up.

Add it to your OwnWing, from its folder:

```sh
./ownwing ext add nutrition
./ownwing up
```

It is an adaptive extension: it describes its screens as data and OwnWing's web, iPhone and Android apps draw them
with native controls, so it has no web UI code and no phone package. What it does, measured against the apps it
replaces: `.agents/design/features.md`.

| Part | Where |
|---|---|
| The manifest OwnWing reads (`ui.entry` is its first screen) | `ownwing-extension.json` |
| Its screens, as data (built with `@ownwing/sdk/ui`) | `src/screens/`, answered under `/api/ui/` in `src/app.ts` |
| The web: the prebuilt renderer, served at its root | `src/app.ts` (`webRenderer`), built by `npm run web` |
| Sign-in with OwnWing (OpenID Connect, code + PKCE), the role, events, the phone's sign-in | `src/app.ts` § 1–3, with `@ownwing/sdk` |
| The built-in recipes, their pictures (Unsplash License, each photographer credited) | `src/ideas.ts`, `ideas/` |
| Meal prep: the amounts, the cooking order, fridge and freezer | `src/prep.ts` |
| The JSON API the screens read | `src/app.ts`, shapes in `contract/` |
| The service every route, screen and tool calls; each person's database | `src/service.ts`, `src/db.ts`; sums and reports in `src/reports.ts` |
| Targets and the coach | `src/targets.ts`, `src/expenditure.ts` |
| The food database (USDA FoodData Central, public domain), Open Food Facts (ODbL), barcodes (read live by OwnWing's `scanner` block) | `scripts/build-catalog.ts` (`npm run catalog`), `src/foods.ts`, `src/off.ts`, `barcodeScreen` |
| Fasting's live activity and its notification | `src/live.ts` (`GET /api/live`), `src/notify.ts` |
| Its MCP server for AI apps (`nutrition_*` tools: read, add, change and remove the diary, foods, recipes, the meal plan, the prep and its shopping, weight and exercise; § With a coding agent) | `src/mcp.ts`, mounted at the manifest's `mcp.path` |
| What OwnWing's Home search finds in it | `GET /api/search` in `src/app.ts` |
| Its data: `/users/<username>/Nutrition/` (each person's `nutrition.db` and photos); `/data/products.db` (products Open Food Facts answered) | `src/db.ts`, `src/foods.ts` |
| Its words, in the person's language | `src/i18n.ts`, `src/locales/` (written by `tools/scripts/i18n/i18n`) |
| The launcher icon | `icon.svg` |
| One container, no published ports | `Dockerfile`, `compose.yaml` |

## With a coding agent

Any agent that speaks MCP reaches Nutrition on its own, with no app open and nothing from this repository, through OwnWing's gateway:

```sh
claude mcp add --transport http ownwing https://mcp.<domain>/mcp   # Claude Code; then /mcp to sign in
npx ownwing mcp --login                                            # an agent that only runs local servers: then the command `npx ownwing mcp`
```

Give it **Nutrition: read and write** when it asks (read alone to only pull data). Its tools are named `nutrition_…`. What it can do:

- read: a day, a history, nutrient reports, foods, recipes, saved meals, the plan, the prep, the shopping list, measurements, fasts, the coach;
- add and change: `log_food`, `create_recipe`, `update_recipe`, `keep_recipe`, `save_meal`, `log_weight`, `log_exercise`…; `change_meal_plan` and
  `change_meal_prep` change only what they name, `set_meal_plan` and `set_meal_prep` replace the whole;
- remove: `delete_entries`, `delete_food` (recipes too), `delete_saved_meal`, `delete_record` (a weigh-in, exercise, measurement or fast).

The gateway is the one door for every OwnWing app (one sign-in, one place to revoke it, each call in the audit log): OwnWing's `docs/mcp.md`.

## Roles

| Role | In the token's `scope` | Lets them |
|---|---|---|
| `nutrition.use` | `use` | keep their own food diary, foods, recipes, weight and targets |

## Settings

| Variable | Default | What |
|---|---|---|
| `NUTRITION_PUBLIC_URL` | `https://nutrition.<OWNWING_DOMAIN>` | its own address, as browsers see it |
| `NUTRITION_OPEN_FOOD_FACTS` | `on` | `off`: never ask Open Food Facts (barcodes then only find your own foods and products kept before) |
| `NUTRITION_OPEN_FOOD_FACTS_CONTACT` | none | a contact Open Food Facts can reach about this install's requests, added to its User-Agent |
| `NUTRITION_OPEN_FOOD_FACTS_URL` | `https://world.openfoodfacts.org` | another Open Food Facts server |
| `NUTRITION_CATALOG` | `catalog.db` next to `dist/` | the USDA food database (built into the image) |
| `NUTRITION_CLIENT_ID` | `nutrition` | its client id at OwnWing (the manifest's `id`) |
| `NUTRITION_DATA`, `NUTRITION_USERS` | `/data`, `/users` | its own folder, people's folders |
| `NUTRITION_WEB` | `../web` next to `dist/server.js` | the web renderer's build |
| `OWNWING_ID_ISSUER`, `OWNWING_ID_TOKEN_URL`, `OWNWING_ID_PUBLIC_KEY` | from the stack | OwnWing (no key: sign-in refused) |

## Work on it

```sh
npm ci && npm test && npm run build      # or, from the repo: tools/scripts/agent/checks.sh nutrition
npm run catalog                          # the USDA food database into catalog.db (the image builds its own)
npm run web                              # the web renderer (packages/sdk/react) into ./web
npm run demo -- /tmp/users preview       # demo data for a person (the listing's screenshots)
./ownwing ext check extensions/nutrition
./ownwing ext preview nutrition          # its screens drawn on the web, against its dev server
docker build --build-context sdk=../../packages/sdk -t ownwing-nutrition .
```

New strings: `t("nutrition.<what>", "English")`, then `tools/scripts/i18n/i18n extract` (the ownwing-i18n skill).
Add this checkout to an install with `./ownwing ext add extensions/nutrition`.

## Licence

The code is MIT (`LICENSE`). What isn't the code keeps its own terms: the recipe pictures in `ideas/` are under the
[Unsplash License](https://unsplash.com/license), each photographer credited in `ideas/credits.json`; the USDA food database is
public domain; products looked up in Open Food Facts are under the ODbL.
