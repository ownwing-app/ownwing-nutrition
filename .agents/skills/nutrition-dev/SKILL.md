---
name: nutrition-dev
description: "Use when a task names Nutrition or touches extensions/nutrition (an OwnWing extension: a private food and calorie tracker): its diary, foods and the USDA/Open Food Facts database, barcodes, recipes, weight, fasting, the coach's targets and check-in, its MCP tools for AI apps, its screens, API, words or listing. Points to its guide, parity table and catalogs."
---

# Nutrition

Read `extensions/nutrition/AGENTS.md` first: Common changes says where each kind of change goes, See it
how to check and run it. Then, as the change needs:

- `extensions/nutrition/.agents/design/features.md`: what it does, the apps it replaces, what is still to come.
- `extensions/nutrition/.agents/parity.md`: its web ↔ iPhone ↔ Android table; update it in the same commit.
- `extensions/nutrition/.agents/i18n.json`: its catalogs (`tools/scripts/i18n/i18n extract` reads it).
- `ownwing-extension-screens`: the blocks, primitives, expressions and actions its screens are made of.
- The repo's skills for the kind of work: `ownwing-extension-signin`, `ownwing-contracts`,
  `ownwing-i18n`, `ownwing-icons`.
- `ownwing-app-listing`: its Community apps presentation (`store/`). Finishing any change to its screens, icon,
  manifest or demo data includes making it again, unasked: `tools/scripts/agent/checks.sh nutrition` fails while it is
  missing or stale.
- Its live data (a person's diary) is read through OwnWing's MCP gateway (`nutrition_*` tools), never by opening a
  person's database.
- Finish with `ownwing-workflow`.

This skill grows with Nutrition: put depth in `references/<topic>.md` here, or a sibling skill
`.agents/skills/nutrition-<topic>/` (its folder starts with `nutrition-`; `tools/scripts/agent/sync-agents.sh`
links it into `.claude/skills/`).
