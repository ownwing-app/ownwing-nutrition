# Nutrition contract

What Nutrition's server answers its screens (the web, iPhone and Android renderers read them; `src/screens/`), the
platforms' live activity, the agents' MCP tools' twin routes, and anything else that reads its JSON. The source of
truth is `src/app.ts` (§ The JSON API, then The screens), the schemas and types in `src/service.ts` (`SettingsPatch`,
`ItemInput`, `LogInput`, `EntryPatch`, `FoodInput`, `RecipeInput`, `Entry`, `Settings`, `MyFood`), `src/reports.ts`
(`DaySummary`, `History`, `NutrientRow`), `src/targets.ts` (`Targets`, `Plan`), `src/nutrients.ts` (the nutrient ids and
units), `src/live.ts` and `src/notify.ts`. The fixtures here are real answers: `nutrition.json` is `GET /api/day`,
`live.json` the live document during a fast, `search.json` the Home search, `auth-phone.json` the phone sign-in.
`test/app.test.ts` writes them again from real answers (`NUTRITION_WRITE_FIXTURES=1 npx vitest run test/app.test.ts`)
and checks that the server's answers keep the fixtures' keys, so the server and the fixtures can't drift apart; an
iPhone module would decode them in its own tests (`ios/Tests/`, when the extension has one).

## Units

| What | Unit |
|---|---|
| An instant (`startedAt`, `endsAt`, `createdAt`, an alert's `at`) | epoch milliseconds (a number) |
| A day | `YYYY-MM-DD` in the person's time zone, kept from `?tz=` (an IANA zone) or the renderers' `X-OwnWing-Time-Zone` header whenever a screen or source reads (`seen`); an unknown zone is UTC. A `day` that is absent or malformed in a query means today |
| Energy | kcal, always; the screens convert to kJ (`units.energy`) |
| Nutrient amounts | the unit `src/nutrients.ts` names for each id: `kcal`; `g` (protein, carbs, fat, fiber, sugar, addedSugar, sugarAlcohol, starch, satFat, transFat, monoFat, polyFat, omega3, omega6, alcohol, water); `mg` (cholesterol, sodium, potassium, calcium, iron, magnesium, phosphorus, zinc, copper, manganese, chloride, vitC, vitE, thiamin, riboflavin, niacin, vitB6, pantothenic, choline, caffeine); `µg` (selenium, iodine, vitA, vitD, vitK, folate, vitB12, biotin). A food keeps them per 100 g, an entry for the whole amount eaten; a nutrient nobody gave is absent, not 0 |
| Weights | kg (`weightKg`, `kg`, `rateKg`, `targetKg`) |
| Lengths | cm (`heightCm`, measurements) |
| Water | ml |

The screens convert for the person: `settings.units` says `weight` (`kg`, `lb`), `height` (`cm`, `in`), `water` (`ml`,
`oz`) and `energy` (`kcal`, `kJ`); no route takes or answers anything else.

## Sign-in on the phone

`POST /api/auth/phone {token, deviceName}` (JSON only): `token` is a five-minute OwnWing token from OwnWing
ID's token exchange, audience `nutrition`, `amr ["device"]`, no nonce. It needs the `use` role.

| Answer | Body |
|---|---|
| 200 | `auth-phone.json`: `session` is a bearer for every later request (`Authorization: Bearer <session>`), valid `expiresIn` seconds (a day at most) |
| 401 | `{ok: false, error}`: a bad, expired or replayed token; fetch a new one and try once more |
| 403 | `{ok: false, error}`: no `use` role in Nutrition |
| 415 | not JSON |

A 401 from any later request means the session ended (a day passed, a `revoke` event, a restart):
the app exchanges a new OwnWing token once. `DELETE /api/session` ends it.

## Errors and writes

Errors are `{ok: false, error}` with a sentence in the person's language (the renderers toast `error` as it is):

| Status | When |
|---|---|
| 400 | invalid: a body that fails its schema, a bad day, a rule broken (a fast already going, a photo that isn't a JPEG, PNG or WebP or is over 15 MB, a form that isn't one) |
| 401 | no session (`{ok: false, error: "signed out"}`), also for the phone's expired bearer |
| 403 | no `use` role (`{ok: false, error}`); or a write without `X-OwnWing-UI: 1`, or from another origin (plain text `forbidden`) |
| 404 | missing: no such food, entry, recipe, meal, exercise, fast, photo, or no fast going |
| 415 | `/api/auth/phone` and `/auth/events` want JSON |
| 429 | Open Food Facts is busy |
| 503 | Open Food Facts isn't answering, or is turned off |

Every write (any method but GET) carries `X-OwnWing-UI: 1` (the renderers send it; a form on another site can't) and
comes either from the app's own origin (the `Origin` header, for a browser's cookie) or with a phone bearer
(`Authorization: Bearer <session>`; another site can't send it), else 403. Bodies are JSON unless a route says form.
`{ok: true}` answers carry no other data unless a row says so; a created thing answers 201.

## The day

`GET /api/day?day=&tz=` answers `nutrition.json` (`DaySummary`):

| Field | Is |
|---|---|
| `day`, `today`, `isToday` | the day asked (default today) and today in the person's zone |
| `targets` | `{kcal, protein, carbs, fat, fiber, waterMl, micros, source, bmr, tdee, tdeeSource, scheduled, belowFloor}`: that day's targets. `micros` is `[{id, target, limit}]` for every nutrient with a target (the Daily Value or the person's own; `limit` true: a ceiling to stay under, such as sodium). `source` is `formula`, `coach`, `manual` or `default` (the body isn't known yet); `bmr` and `tdee` kcal or null; `scheduled` the kcal this weekday's schedule moved; `belowFloor` the formula wanted less than the safe floor |
| `totals` | every nutrient eaten that day, `{<id>: amount}`, in `src/nutrients.ts`' units, rounded |
| `eaten` | `{kcal, protein, carbs, fat, fiber}` the same, for the rings |
| `exercise` | `{items: [{id, name, minutes, kcal, steps}], health, kcal, addedBack}`; `items` typed by hand; `health` what the phone sent (`{day, activeKcal, restingKcal, steps, workouts: [{id, type, name, start, minutes, kcal}], source, updatedAt}`) or null; `kcal` burned moving, both told apart (`src/health.ts`); `addedBack` is the share that goes back on the budget (`settings.exerciseAddBack`: none, half, all; with `health`, a share of what is over their usual day) |
| `remaining` | `targets.kcal + exercise.addedBack - eaten.kcal` |
| `meals` | one per meal of the settings, in order: `{id, name, entries, kcal, protein, carbs, fat}`; `name` null for the built-in four (`breakfast`, `lunch`, `dinner`, `snacks`: the screens translate the id), the person's own text otherwise. An entry of a meal that no longer exists shows in the last one |
| `water` | `{ml, goal}` |
| `complete`, `note` | the day marked complete (true, false or null: not said) and its note |
| `weight` | `{kg, day}` that day's weigh-in, or null |
| `fast` | `{startedAt, endsAt, targetHours}` while one is going, else null |
| `units` | `settings.units` |
| `streak` | days in a row with something logged, up to today (today not logged yet doesn't break it) |
| `entryCount` | entries that day |
| `week` | the seven days ending on this one, oldest first: `[{day, kcal, target}]`, `kcal` null for a day with nothing logged |

An `Entry` is `{id, day, meal, time ("HH:MM" or null), name, brand, foodId, amount, unit {label, grams}, grams (the whole
entry's weight, when known), nutrients, kcal, protein, carbs, fat, source, note, photo, createdVia, createdAt}`:
`source` is `food` (from the database), `quick` (numbers typed), `ai` (an agent's estimate), `recipe` or `meal`;
`photo` is a path to `GET /api/photos/<name>` or null; `createdVia` is `app` or `agent`.

## Foods

A food in a list is `{id, name, brand, source, serving {label, grams}, kcalPerServing}` (its first serving, else 100 g). Ids
are `usda:<id>`, `off:<barcode>`, `my:<id>`, `recipe:<id>`; `source` is `usda`, `off`, `my`, `recipe` or `ai`.

| Request | Answers |
|---|---|
| `GET /api/foods/search?q=` | `{items}` (foods in a list), the database plus the person's own, best match first |
| `GET /api/foods/list?tab=` | `{entries, foods, meals}`; `tab` `recent` (default: `entries`, the latest diary entries), `frequent` (`entries` with `times`), `favorites`, `mine`, `recipes` (`foods`), `meals` (`meals`, saved meals) |
| `GET /api/foods/<id>` | the whole food: `{id, source, name, brand, barcode, category, per100, servings [{label, grams}], kind, favorite, perServing (nutrients of its first serving), ingredients (a recipe's, else null)}` and, for the person's own, `yieldGrams`, `makes`, `notes`, `archived`; 404 |
| `POST /api/foods/remote {q}` | `{items}` from Open Food Facts (`q` 2-120 characters; the products found are kept in the shared database); 429 busy, 503 down or turned off (`NUTRITION_OPEN_FOOD_FACTS=off`) |
| `POST /api/foods {name, brand?, barcode?, servingLabel?, servingGrams, nutrients, notes?}` | 201 the new own food (`FoodInput`: `nutrients` per serving, `servingGrams` 0.1-10000; the energy is worked out from the macros when missing) |
| `PUT /api/foods/<id> {…}` | the same body, the food again; 404 |
| `DELETE /api/foods/<id>` | `{ok}`: the food is archived (entries that used it keep their numbers); 404 |
| `POST /api/foods/<id>/favorite {on}` | `{ok, favorite}` |

## The diary

| Request | Does |
|---|---|
| `POST /api/log {day?, meal?, time?, source?, items}` | 201 `{entries}`; `LogInput`: `items` 1-40 of `{foodId?, name?, brand?, amount?, unit?, grams?, nutrients?, note?}`. With `foodId`, the amount is `amount` of `unit` (a serving label of the food, `g` or `ml`; default its first serving) or `grams`; without it, `name` and `nutrients` of the whole amount are the numbers (quick add). `day` defaults to today, `meal` (`[a-z0-9-]{1,24}`) by the time of day, `source` is `food`, `quick` or `ai` |
| `PATCH /api/entries/<id> {day?, meal?, time?, amount?, unit?, name?, note?, nutrients?}` | the `Entry`; 404 |
| `DELETE /api/entries/<id>` | `{ok, deleted}` (a count) |
| `POST /api/entries/delete {ids}` | `{ok, deleted}`; 1-200 ids |
| `POST /api/copy {entryIds, to}` or `{from, to}` | 201 `{entries}`; `to` and `from` are `{day, meal?}` (from a day or a meal, to a day and meal) |
| `PUT /api/days/<day> {complete?, note?}` | `{ok, complete, note}`: marks the day complete (or not) and its note (≤ 2000); 400 for a bad day |

## Recipes and saved meals

| Request | Does |
|---|---|
| `POST /api/recipes {name, servings, yieldGrams?, ingredients, notes?}` | 201 the recipe, a food (`MyFood` with `kind` `recipe`); `servings` 1-200 it makes, `ingredients` up to 100 of `{foodId?, name?, amount?, unit?, grams?, nutrients?}`, none yet for an empty one |
| `PATCH /api/recipes/<id> {name?, servings?, yieldGrams?, notes?}` | the recipe again; `<id>` with or without `recipe:`; 404 |
| `POST /api/recipes/<id>/ingredients {foodId?, name?, amount?, unit?, grams?, nutrients?}` | 201 the recipe with it added |
| `DELETE /api/recipes/<id>/ingredients/<index>` | the recipe without it; 404 for an index that isn't there |
| `GET /api/meals` | `{meals}`, each `{id, name, items, kcal}` |
| `GET /api/meals/:id`, `PATCH /api/meals/:id {name?, notes?}` | a saved meal opened: `parts` (by name, `recipe` true for one), `recipes` with their `notes` (the steps, one a line), its own `notes` |
| `PATCH /api/recipes/<id>` also `{category?, fridgeDays?, freezerDays?, stepsText?}` | `category` `main`, `breakfast`, `soup`, `salad`, `snack`; `stepsText` is one step a line |
| `GET /api/gallery` | the person's recipes, then the built-in ones they haven't made theirs: `{key, id, idea, name, category, image, kcal, protein, minutes, hands, freezerDays}` (`id` null for a built-in one) |
| `GET /api/recipes/<id>/view?portions=`, `GET /api/ideas/<slug>?portions=` | a recipe opened: what to buy (`ingredients`), `steps` (`{text, minutes, hands, uses, temp}`, amounts scaled), times, `fridgeDays`, `freezerDays`, its numbers a serving |
| `POST /api/ideas/<slug>/keep`, `GET /api/ideas/<slug>/picture` | makes a built-in recipe the person's; its picture (`image/webp`) |
| `POST /api/recipes/<id>/photo` (multipart), `DELETE` | the person's own picture; without it the built-in one shows again |
| `GET /api/prep`, `PATCH /api/prep {start?, days?, before?, freeze?}`, `/api/prep/items`, `/from-plan`, `/to-plan`, `/tick` | the meal prep worked out: `items`, `portions`, and `sessions` (each a cooking day: `minutes`, `hands`, `saves`, `together`, `steps` in order with `at`, `dishes` with `fridge`, `freezer`, `eatBy`) |
| `GET /api/meal-plan`, `POST /api/meal-plan/items {savedMealId, meal, weekdays}`, `DELETE /api/meal-plan/items/:id` | the week that repeats: `{weekday (today's), empty, days[7] {weekday, kcal, protein, carbs, fat, items}, prep, tips}`; weekdays are 1 Monday … 7 Sunday. `GET /api/day` has the day's `planned` meals (today and later, not eaten yet) |
| `GET /api/shopping?list=week\|prep`, `POST /api/shopping {key, on}`, `POST /api/shopping/clear` | what the week needs, recipes taken apart, by `aisle`; ticks stay until cleared or the plan is set again |
| `POST /api/meals {name, entryIds}` or `{name, day, meal}` | 201 the saved meal, from those entries or a day's meal; 404 when empty |
| `DELETE /api/meals/<id>` | `{ok}`; 404 |
| `POST /api/meals/<id>/log {day?, meal?}` | 201 `{entries}` |

## Water, exercise, weights, measurements, body, photos

| Request | Does |
|---|---|
| `POST /api/water {day, ml}` | `{ok, ml}` the day's total; `ml` -5000 to 5000 is added (negative takes away) |
| `POST /api/exercise {day?, name, minutes?, kcal, steps?}` | 201 `{id}`; `kcal` 0-19999 |
| `DELETE /api/exercise/<id>` | `{ok}`; 404 |
| `POST /api/health {source, timeZone, days}` | the phone's health data (manifest `health`; the body is OwnWing's `packages/contracts/health/README.md`): `{days}`, how many were kept; each day replaces the one sent before; a weight never replaces a typed one |
| `DELETE /api/health` | `{ok}`: everything the phone sent goes, what was typed stays |
| `GET /api/activity?span=week\|month` | `{from, to, updatedAt, days: [{day, active, resting, steps}], averages: {total, active, steps, workouts}, usual: {total, active, days}\|null, workouts: [{id, type, name, start, minutes, kcal, day}]}`; today isn't in the averages; `updatedAt` null: the phone never sent anything |
| `GET /api/weights` | `{weights: [{day, kg, bodyFat, note}]}` |
| `POST /api/weights {day, kg, bodyFat?, note?}` | 201 `{ok}`; `kg` 20-400, `bodyFat` percent 2-70; one weigh-in per day, a second replaces it |
| `DELETE /api/weights/<day>` | `{ok}` |
| `POST /api/measurements {day, values}` | 201 `{ok}`; `values` maps `waist`, `hips`, `chest`, `neck`, `arm`, `thigh`, `calf` to cm (5-400); at least one |
| `GET /api/body?tz=` | `{latest, bodyFat, photos, streak, fasts}`: `latest` each measurement's `{cm, day}`; `bodyFat` the scale's, else the Navy method's, else null; `photos` `[{id, day, pose, url}]` newest first; `fasts` as `/api/fasts` |
| `POST /api/progress-photos` | 201 `{ok}`; a form (`multipart/form-data`) with `photo` (a JPEG, PNG or WebP, up to 15 MB), `day?`, `pose?` (`front`, `side`, `back`) |
| `DELETE /api/progress-photos/<id>` | `{ok}`; 404 |
| `GET /api/photos/<name>` | the image bytes of a meal's or a progress photo (`<12 characters>.jpeg|png|webp`), only the signed-in person's own, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=31536000, immutable`; 404 `{ok: false, error}` for another's or none |

## Fasting and the live document

| Request | Does |
|---|---|
| `POST /api/fast/start {hours?, startedAt?}` | 201 `{id, startedAt, targetHours, endsAt}`; `hours` 1-168 (default `settings.fastHours`); `startedAt` an earlier instant, as epoch ms, an ISO instant or the person's wall clock (`2026-12-20T07:30:00`, read in their zone), never after now; 400 when one is going |
| `POST /api/fast/end` | `{ok}`; 404 when none is going |
| `GET /api/fasts` | `{fasts}`: the last 100, newest first, `{id, startedAt, endedAt (null while going), targetHours, hours, reached}` |
| `DELETE /api/fasts/<id>` | `{ok}`; 404 |

`GET /api/live` (the manifest's `ui.live`; `packages/contracts/ui/README.md` § 2.2) answers `live.json`: with no fast
going, `{version: 1, activity: null, alerts: []}`; during one, the activity (`id` from its start, `title` Fasting,
`subtitle` "<hours> h goal", `timer {since: startedAt, running: true, total}`, one control, End fast, `POST /api/fast/end`,
and `open` `/api/ui/home`) and, until the goal is reached, the alert at `endsAt` (Fast complete, with a sound) and
`refreshAt` the same instant. It is validated with the SDK's `serveLive` before it leaves, in the person's language.

## Settings, setup, plan and check-in

`GET /api/settings` answers `Settings`: `{plan, meals, units, exerciseAddBack, fastHours, timeZone, sub, checkinDay,
onboarded}`, where `plan` (`Plan`) is `{sex, birthDate, heightCm, activity, goal {kind, rateKg, targetKg}, mode, macros
{preset, proteinPerKg, proteinPct, fatPct, carbsPct}, manual {kcal, protein, carbs, fat}, schedule (kcal moved onto each
weekday, Sunday first), micros (targets that aren't the Daily Value), fiberPer1000, waterMl}`.

| Request | Does |
|---|---|
| `PATCH /api/settings {…}` | the `Settings` again; every key optional, checked (`SettingsPatch`), 400 for a bad value |
| `POST /api/setup {goal, rateKg, targetKg?, sex, birthDate, heightCm, weightKg, activity, preset, coach}` | `{settings, targets}`: the first questions (or the plan's again): writes today's weigh-in when `weightKg` is given, sets the plan (mode `coach` or `formula`) and `onboarded` |
| `GET /api/plan?tz=` | `{targets (today's), goal, mode, checkin}`; `checkin` is this week's, as the coach would make it now: `{week, expenditure, trendKg, weeklyChangeKg, confidence, kcal, previousKcal, reasons, protein, carbs, fat, applied}` (`reasons`: `start`, `noData`, `capped`, `floor`, `onTrack`, `faster`, `slower`) |
| `POST /api/checkin/apply` | the check-in (without `applied`): its target becomes the plan's, mode `coach` |

The `PATCH` keys: `sex` (`male`, `female`, null), `birthDate` (day or null), `heightCm` 50-260, `activity` (`sedentary`,
`light`, `moderate`, `active`, `very`), `goal` (`lose`, `maintain`, `gain`), `rateKg` 0-1.5, `targetKg`, `mode`
(`formula`, `coach`, `manual`), `preset` (`balanced`, `highProtein`, `lowCarb`, `keto`, `lowFat`, `custom`),
`proteinPerKg`, `proteinPct`, `fatPct`, `carbsPct` (a number sets `custom`), `manualKcal`, `manualProtein`, `manualCarbs`,
`manualFat`, `schedule` (7 numbers, -1500 to 1500), `micros` (`{<nutrient id>: target or null}`), `fiberPer1000`,
`waterMl`, `meals` (1-8 of `{id, name}`), `weightUnit`, `heightUnit`, `waterUnit`, `energyUnit`, `exerciseAddBack`,
`fastHours` 1-72, `checkinDay` 0-6 (Sunday 0), `onboarded`.

## History and the nutrients report

`GET /api/history?days=&tz=` (7-730, default 30, ending today) answers `{from, to, days, averages, weight, expenditure,
confidence, weeklyChangeKg}`: `days` is `[{day, kcal, protein, carbs, fat (null for a day with nothing logged), target,
weightKg, trendKg, expenditure, waterMl, exerciseKcal}]`; `averages` `{kcal, protein, carbs, fat, target, loggedDays}`;
`weight` `{start, end, change, trendStart, trendEnd}`; `expenditure` the coach's estimate (kcal a day), `confidence`
0 to 1.

`GET /api/nutrients?day=&span=day|week|month&tz=` (the day or the 7 or 30 days ending on `day`) answers `{from, to, days
(logged), rows}`: one row per nutrient, `{id, unit, group, amount (the daily average over the days logged, null if
none), target, limit, pct, top [{name, amount}]}`, `top` the five foods that gave most. With `id=<nutrient>` it also
answers `daily`: `[{day, amount}]` for every day of the span, that nutrient's amount (null: nothing logged).

## Exports

`GET /api/export/diary.csv` (one row per entry: `day, meal, time, name, brand, amount, unit, grams, source, note`, then
one column per nutrient, `<id>_<unit>`, `ug` for µg) and `GET /api/export/weights.csv` (`day, kg, body_fat_pct, note`):
`text/csv; charset=utf-8`, an attachment `nutrition-diary.csv` / `nutrition-weights.csv`, `no-store`. A cell a spreadsheet
would run as a formula starts with a quote.

## Search

`GET /api/search?q=<text>&limit=<1..50>` (the manifest's `search`; the session like every `/api/*` route, 401 without one) is
OwnWing's Home search asking as the person (`packages/contracts/workspace/README.md` § Search): `search.json` is
`{app: "nutrition", items}`: the person's own foods and recipes (`kind` `food` or `recipe`, `subtitle` the brand, `url`
`/?entry=` the encoded `/api/ui/food?id=` or `/api/ui/recipe?id=` screen), then what they logged, once per food name
(`kind` `entry`, `subtitle` "<kcal> kcal", `url` the entry's screen `/api/ui/entry/<id>`, `date` its day). Never another
person's. An empty `q` answers no items; diary entries need two characters.

## Notifications

Nutrition posts into OwnWing's notifications (`packages/contracts/notifications/README.md`; the manifest's
`notifications.kinds`) from its server, to OwnWing's service address with no key (`@ownwing/sdk/notify`): `fast.done`
when a fast reaches its goal, in the person's language, with the live alert's words (Fast complete, "You reached your
N h goal. Break it when you're ready."), `url` `/` and `key` `fast` (one row that comes back unread). The alarm is set
whenever the fast changes and when the server starts; a fast ended or replaced before its goal never announces. The
person is named by their OwnWing `sub`, kept in their file at sign-in.

Its own Notifications place (the web renderer's; the phones ask OwnWing directly) reads through Nutrition, for the
session's person and Nutrition only (`notificationsRoutes`); the session like every `/api/*` route, writes with
`X-OwnWing-UI: 1`:

| Request | Answers |
|---|---|
| `GET /api/notifications?since=&before=&limit=` | OwnWing's list for this app: `{items, unread, apps, next}` |
| `POST /api/notifications/read {ids?}` | `{unread}`; no `ids`: all of Nutrition's |
| `POST /api/notifications/clear {ids?}` | `{unread}`; removed for good |

502 `{error}` when OwnWing doesn't answer.

## The screens

`GET /api/ui/home` (the manifest's `ui.entry`; `?tab=`: the Diary and the other tabs), `/api/ui/add` (`?meal=&day=&recipe=&tab=`:
recent, frequent, favorites, mine, recipes, meals), `/api/ui/food?id=` (`&amount=&unit=`), `/api/ui/entry/<id>`,
`/api/ui/quick`, `/api/ui/barcode`, `/api/ui/foods/new` (`?barcode=`), `/api/ui/foods/edit?id=`, `/api/ui/recipe?id=`,
`/api/ui/meals/save`, `/api/ui/meals/edit`, `/api/ui/exercise/new`, `/api/ui/weight/new`, `/api/ui/fast/new`,
`/api/ui/fasts`, `/api/ui/day-note`, `/api/ui/nutrients`, `/api/ui/nutrient?id=&span=`, `/api/ui/setup`,
`/api/ui/schedule`, `/api/ui/micros`, `/api/ui/measure/new`, `/api/ui/photo/new`, `/api/ui/ai`: screen documents
(`application/vnd.ownwing.ui+json`, packages/contracts/ui/README.md) in the person's language, built per request
(`day`, `meal` and `tz` as above; 404 for an id that isn't there). One screen answers a POST with the next
screen: `/api/ui/barcode/lookup {code}` (6-20 characters, the digits kept: what the barcode screen's live `scanner`
read, or the number typed): the food ready to log, or the form to make it from its label. `GET /api/ui/events` is their event stream
(`ready`, then `changed` for this person's diary, foods, body, settings or fast changes, and a keep-alive every 25 s).
They read and write the routes above, so nothing here is separate data.
