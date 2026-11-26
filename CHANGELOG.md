# Changelog

Model swaps, harness changes, eval deltas, cost changes and components removed (framework §15.1, step 6).

## Unreleased

### 2026-11-26

- What changed: `models.yaml` now names an OpenAI fallback for all three tiers, replacing the two Google placeholders and the OpenAI placeholder (D-48). It has standard-tier prices for the seven listed models, each with its vendor pricing URL and the check date, plus `max_prompt_tokens` where the vendor charges long-context rates above a size (D-49, D-60).
- Eval deltas: evals not run (the eval runner arrives in Phase 2).
- Cost change: none yet. No code reads the prices until the Phase 1 gateway is built.
- Later the same day: `models.yaml` added the 30-minute cache-write price for the three OpenAI models, and its comments now explain the cache lifetimes and the Phase 4 image allowance field (D-60). Evals not run. No cost change yet; once the gateway is built, OpenAI cache writes are priced at the listed write rate rather than the input rate. No harness components removed.
- Harness components removed: none.

### 2026-11-26 (Phase 1 implementation)

- What changed:
  - Added the Phase 1 harness in `packages/skeleton/src/harness/`: the `Budget` (step, token, active-time and spend caps), the JSON task state with resume, `defineApp`, `runTask`, `pipeline` and `generateEvaluate`. The judge step runs with the generator's served models excluded.
  - Added `apps/echo` with `routing.yaml` (`generate` on small, `evaluate` on mid with `role: judge`) and two prompts: `prompts/generate.md` (the epitaph writer) and `prompts/rubric.md` (the judge rubric). The word limit is checked in code.
  - The Gateway uses the served model for cost, repair and judge separation. The harness stops at the deadline and redacts message data before serializing it into spans.
- Eval deltas: the eval runner arrives in Phase 2. Echo was exercised with a fake provider against PGlite and PostgreSQL.
- Cost change: the PostgreSQL Echo run reported $0.000504 at fake prices. Live vendor cost is unmeasured because `.env` has no vendor keys. Echo's per-task cap is $0.02 and its workspace cap is $0.50 per day.
- Harness components removed: none.

### 2026-11-27 (02-skeleton-complete: Phases 2, 3 and 6)
- What changed:
  - Harness: action steps now go through the approval gate (`waiting` until a person decides, `stopped` with a refusal when rejected or forbidden). Tasks carry a one-way taint, `ctx.tools` hides privileged tools while tainted, every completed output passes the prohibited-content filter, and actions, approvals and quarantine write audit events with the actor and the person acted for. D-54 is superseded by D-85.
  - Gateway: a tainted task's call that offers a privileged tool is refused before any reservation (D-84).
  - New skeleton modules: `guard`, `evals` (runner, graders, release check, `pnpm eval`), `mcp` (stateless Streamable HTTP, four standard tools, keys, database rate limit, Skills), `ui` (the kit, the Bones dashboard, `costumes.css`) and `createAppServer`. Migration 0002 adds the new columns and `bones.rate_limits`.
  - Echo: now a Next.js shell (`/api/mcp`, `/api/health`, `/bones`, `/kit`), with 10 core and 5 safety eval tasks, the `count_words` MCP tool and the `epitaph-style` Skill. Its fake writes epitaphs that name their subject.
  - `packages/create-ossuary`, `power/`, and `examples/epitaph` raised with the CLI.
- Eval deltas: first eval runs. On `provider=fake` (not counted toward release), Echo core at k=3 scored pass@1 1.000, pass^3 1.000 and cost per success $0.000509 at fake prices, and Echo safety had 0 failures out of 5. No live run, because `.env` has no vendor key.
- Cost change: none at runtime for existing calls. Rubric grading adds one judge call per graded trial, reported separately as grader cost.
- Harness components removed: the D-54 "no action steps" rejection.
