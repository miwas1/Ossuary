---
name: ossuary-rules
description: Use whenever you change code in an Ossuary repo (packages/skeleton, apps/*, examples/*). The house rules every change must follow.
---

# Ossuary house rules

1. **Skeleton first.** Apps import only `@ossuary/skeleton` (and its listed subpaths `./ui` and `./costumes.css`), never its internals by path. `pnpm lint:boundaries` enforces this.
2. **Deterministic work is code, not prompt** (HAR-06): arithmetic, formatting, routing and limits.
3. **Model names and prices live only in `models.yaml`** (MODEL-07). Vendor SDKs are imported only in `packages/skeleton/src/gateway/providers/`.
4. **No eval, no merge.** `pnpm verify` runs the regression and safety sets; a failure blocks the change.
5. **`docs/decisions.md` wins** over the implementation plan where they differ.

## Guardrails you must keep

- Untrusted content goes through `quarantine(ctx, { input, schema })`: no tools, schema-valid output only, and the task is tainted, which hides privileged tools (SEC-02).
- Actions are action steps with `reversible` declared; the approval gate decides by autonomy level (HAR-08). Reversible actions need `undo`.
- Secrets come from the environment and never reach prompts, traces, logs or MCP output (SEC-03).
- Never write an `evals/thresholds.yaml`, and never change, move or delete an existing file under `evals/tasks/`. Add new task files instead.

## UI

Use the kit from `@ossuary/skeleton/ui` (AI badge, approval card, action preview with undo, diff view, citations, progress, one-click feedback, stop button) and style through the costume tokens in `costumes.css`. Keep WCAG AA contrast and respect reduced motion.

## Before you finish

Run `pnpm verify`. Report what changed, the eval results (with `provider=fake` when no vendor key was set), and anything still open.
