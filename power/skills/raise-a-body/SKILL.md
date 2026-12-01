---
name: raise-a-body
description: Use when someone asks for a new AI app, a new product or a third app on the Ossuary skeleton. Picks a product code, runs create-ossuary, fills in product.yaml and seeds an eval set.
---

# Raise a body: a new app on Ossuary

Work inside an Ossuary checkout (a folder with `pnpm-workspace.yaml` and `packages/skeleton/`).

## 1. Pick the code

A code is `<archetype>-<autonomy>-<risk>` (framework §3). Ask the person what the app does, who it acts for, and what happens if it is wrong. Then choose:

- Archetype: `GEN` (makes content), `EXT` (pulls fields from documents) or `CNV` (holds a conversation, typed or spoken). Other archetypes have no template yet; say so and stop.
- Autonomy: `A0` suggests only; `A1` drafts for approval; `A2` acts with undo and asks before anything irreversible.
- Risk: `R1` low; `R2` personal or money data (a `THREATS.md` is required); `R3` regulated or high impact. Never `R4`.

State the code and one sentence of reasoning for each part.

## 2. Run the CLI

```bash
pnpm create-ossuary <name> --code <code> --purpose "<what it does, as a clause>" --samples "<a>|<b>|<c>|<d>|<e>"
```

- Add `--example` to put it under `examples/` (demos), otherwise it goes under `apps/`.
- `--purpose` completes the sentence "an app that …", for example `writes a short, funny epitaph for a retired piece of software`.
- `--samples` are five realistic inputs for the seed eval set.

Then run `pnpm install`.

## 3. Check product.yaml

Open `<dir>/product.yaml` and confirm `users`, `north_star`, `pricing` and `limits` fit the product. Keep `max_spend_usd` small until the first eval run. Don't add model names or prices: they live only in `models.yaml`.

## 4. Seed the evals

The CLI writes five tasks in `evals/tasks/core/`. Add more as new files, aiming for 20 to 50 from real examples (EVAL-01). Never edit or delete an existing task file (eval tasks are append-only). Grade outcomes with `exact`, `numeric`, `regex` or `fields` first, and `rubric` only where judgement is needed.

## 5. Prove it

```bash
pnpm verify
pnpm eval --app <name> --set core --k 3
```

Both must pass. Report pass@1, pass^k and cost per success, and say whether the run was `provider=fake`. Ask the person to add `evals/thresholds.yaml`: agents never write it.
