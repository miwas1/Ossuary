# Epitaph

Epitaph is an Ossuary app (GEN-A1-R1) that writes a short, funny epitaph for a retired piece of software. It was raised with `pnpm create-ossuary`.

## Run it

```bash
pnpm install
pnpm --filter epitaph dev        # http://localhost:3010
pnpm --filter epitaph test
pnpm eval --app epitaph --set core --k 3
```

Without a vendor key in the environment, the app and the evals run on the scripted fake model (`provider=fake`), and those results never count toward release.

## What's here

- `product.yaml`: the code and limits. `routing.yaml`: each step's tier.
- `prompts/`, `skills/epitaph-style/SKILL.md`: the know-how.
- `evals/tasks/core/`: five seed tasks. Add more; never edit an existing one (D-32).
- `src/app/`: the first screen, `/api/tasks` and `/api/approvals` (the browser's routes), `/api/mcp`, `/api/health` and `/bones`.
- `src/domain/app.ts`: the only code that is this app's own.

## Before the first release

- Add `evals/thresholds.yaml` yourself (agents never write it). For example `core_pass_at_1: { min: 0.7 }` for the accept-rate bar of A1.
- Grow the core set to 20 to 50 tasks drawn from real examples (EVAL-01).
