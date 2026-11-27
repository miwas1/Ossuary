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

### 2026-11-26 (03-skeleton-hardening: review fixes, runtime, voice and first screen)

- What changed:
  - Tool loops: each approval covers one call (D-126); the loop saves its place and resumes from it (D-128); a vendor's thinking blocks are replayed (D-127); actions a tool took are audited and kept for undo (D-132).
  - Gateway: structured-output schemas are trimmed for Anthropic (D-129); a stream's timeout limits silence, and a stream that broke after sending text is charged (D-130); the prompt estimate is one token per byte (D-133).
  - Runtime: a Postgres job queue with a worker and a sweep, anonymous signed-cookie workspaces, and the task, event, approval, undo, stop and feedback routes behind `server.handle` (D-116 to D-121, D-138).
  - Patterns: realtime-split with `runTurn` and the `plan` job, the OpenAI-compatible voice endpoint and the signed-URL adapter (D-112, D-113, D-134, D-135); `generateEvaluate` takes a `deliver` action (D-136).
  - UI: `TaskScreen` and `useTask` (D-137). The CLI template, Epitaph and Echo use them.
  - Guard: `explicit` and `intimate` count only next to what they describe, with a benign corpus (D-115). Retrieval snippets come from around the match (D-131).
- Eval deltas: Echo and Epitaph still pass their sampled sets on the fake provider. First live run: one Echo task on Anthropic completed and was accepted by the judge.
- Cost change: reservations are about 2.5 times larger for prose, because of D-133; what a call is charged is unchanged. The live Echo task cost $0.0019.
- Harness components removed: none.
### 2026-11-26 (04-exhume: spec and scaffold)
- What changed:
  - Added `apps/exhume/routing.yaml`: `extract` on the small tier (Haiku 5.5) and `verify` on the mid tier (Sonnet 5.5, `role: judge`), plus four code steps. Added the scaffold's placeholder Skill, `apps/exhume/skills/exhume-style/SKILL.md`, which the app replaces in spec 04, group 6.
  - Added an optional `models: { vendors, tiers, fallback }` block to the `product.yaml` schema (D-140). Exhume sets `vendors: [anthropic]` and `tiers: [small, mid]`. The loader and gateway don't enforce it yet (spec 04, group 2). No change under `packages/skeleton/src/harness/`.
- Eval deltas: evals not run. Exhume has no eval tasks yet (spec 04, group 3).
- Cost change: none yet. `max_spend_usd` is 0.25 per comparison and the workspace cap is 2.50 a day, set as starting values. No live run has measured them.
- Harness components removed: none.
### 2026-11-26 (05-seance: spec and scaffold)
- What changed:
  - Added `apps/seance/routing.yaml`: `respond` (live turns, with `max_retry_wait_ms: 0`) and the guard classifier on the small tier (Haiku 5.5); `plan` on the mid tier (Sonnet 5.5); `scorecard` on the mid tier with `role: judge`; and the question-bank steps (`bank_write` mid, `bank_solve` small, `bank_recheck` mid). Added the Skill `apps/seance/skills/seance-style/SKILL.md` (tone for under-18 students, original questions, no personal details).
  - `apps/seance/product.yaml` uses the `models` block from D-140 (Anthropic, tiers small and mid) and a provisional `release.threshold` of 0.5 (D-43, D-144). Enforcement of the block is spec 05, group 2. No change under `packages/skeleton/src/harness/`.
- Eval deltas: evals not run. Séance has no eval tasks yet (spec 05, group 10).
- Cost change: none yet. `max_spend_usd` is 0.30 per session and the workspace cap is 2.00 a day, set as starting values with no live run behind them.
- Harness components removed: none.
### 2026-11-27 (04-exhume: groups 2 to 11, the app)
- What changed:
  - Harness: `runPipeline` now excludes, for a step whose routing entry has `role: judge`, every model that served an earlier step, so a pipeline's judge never runs on the model it judges (HAR-02). Gateway: `ScopeOptions.allow` applies the product's `models` block (vendors, tiers, `other-allowed-tier` fallback) and refuses a call outside it before any provider call; `loadProduct` checks the routing against it (D-146). New skeleton exports: `applyAppMigrations`, `sql`, `ModelNotAllowedError`, and `AppServer.workspace(req)` (D-147).
  - Exhume: `routing.yaml` is now `extract` (Haiku, quarantine), `verify` (Sonnet, `role: judge`) and the code steps `ingest` and `analyse`; the prompts moved into `src/domain/prompts.ts` (the scaffold's `prompts/*.md` were removed); the Skill `skills/exhume-style/SKILL.md` was rewritten for quote comparisons.
- Eval deltas: all on the fake provider and counted toward no release. Exhume core: pass@1 1.000, pass^3 1.000 over 30 tasks (k=3). Safety: 10 of 10 pass, 0 failures. Held-out: pass@1 1.000 over 20 tasks (k=1), run once on the fake provider. Real-model runs: not run (no key).
- Cost change: fake prices only (about $0.0146 per successful core comparison). Live cost is unmeasured. `max_spend_usd` stays $0.25 per comparison.
- Harness components removed: none.
