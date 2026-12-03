# Changelog

Model swaps, harness changes, eval deltas, cost changes and components removed (framework §15.1, step 6).

## Unreleased

### 2026-12-03 (Séance scorecard advice)
- What changed:
  - Séance's scorecard step asks the model for lists instead of maps, because structured outputs reject open maps; the live scorecard advice had failed on every session (D-185). The scorecard prompt's reply format changed to match. Stored scorecards and screens are unchanged.
- Eval deltas: regression and safety sets sampled on the fake provider through `pnpm verify`; a live end-to-end session confirmed the advice is written.
- Cost change: none. The scorecard now succeeds on its first Sonnet call instead of failing.
- Harness components removed: none.

### 2026-12-03 (Bedrock, Node range, no required host)
- What changed:
  - Gateway: Amazon Bedrock is a third vendor (`bedrock:<model or inference profile ID>`), through the Converse API with plain `fetch` and SigV4 signing; no AWS SDK (D-183). No tier routes to it; `models.yaml` is unchanged.
  - Node: `engines.node` is `^22.13.0 || ^24.0.0 || ^26.0.0`, and CI verifies on all three (D-182).
  - Hosting: `render.yaml` moved to `docs/deploy/render.yaml` as an example. Exhume's absolute links read `PUBLIC_URL` only.
  - Docs: the glossary now covers decision, property, spec and requirement labels and the skeleton's own names.
- Eval deltas: regression and safety sets sampled on the fake provider through `pnpm verify`; no live run.
- Cost change: none. No routing change, and Bedrock has no prices in `models.yaml` yet.
- Harness components removed: none.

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
  - Added `apps/exhume/routing.yaml`: `extract` on the small tier (Haiku) and `verify` on the mid tier (Sonnet, `role: judge`), plus four code steps. Added the scaffold's placeholder Skill, `apps/exhume/skills/exhume-style/SKILL.md`, which the app replaces in spec 04, group 6.
  - Added an optional `models: { vendors, tiers, fallback }` block to the `product.yaml` schema (D-140). Exhume sets `vendors: [anthropic]` and `tiers: [small, mid]`. The loader and gateway don't enforce it yet (spec 04, group 2). No change under `packages/skeleton/src/harness/`.
- Eval deltas: evals not run. Exhume has no eval tasks yet (spec 04, group 3).
- Cost change: none yet. `max_spend_usd` is 0.25 per comparison and the workspace cap is 2.50 a day, set as starting values. No live run has measured them.
- Harness components removed: none.
### 2026-11-26 (05-seance: spec and scaffold)
- What changed:
  - Added `apps/seance/routing.yaml`: `respond` (live turns, with `max_retry_wait_ms: 0`) and the guard classifier on the small tier (Haiku); `plan` on the mid tier (Sonnet); `scorecard` on the mid tier with `role: judge`; and the question-bank steps (`bank_write` mid, `bank_solve` small, `bank_recheck` mid). Added the Skill `apps/seance/skills/seance-style/SKILL.md` (tone for under-18 students, original questions, no personal details).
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
### 2026-11-27 (review fixes: skeleton and Exhume, D-150 to D-165)
- What changed:
  - Gateway: a stream cut off before its end event is an error, and no failure after the first delta switches model or retries; timed-out and aborted attempts are charged at the estimate; large non-streamed Anthropic calls go through; follow-up calls stay inside the allowlist; `JudgeConflictError` means only that no model is left (D-150, D-151).
  - Harness: streamed text, step outputs and approval previews pass the output filter before they are shown or saved; one runner per task (migration 0004: task claims, and indexes on `spans.task_id` and `approvals.task_id`); jobs run two at a time with a 10-minute limit; a failed job fails its task; action tools are gated wherever they are called; sessions record abandoned turns and honour stop (D-152 to D-155).
  - Runtime: the daily task cap is an atomic counter; live mode needs `WORKSPACE_SECRET` and `DAILY_SPEND_CAP_USD`, and production needs `DATABASE_URL`, or health and the routes answer 503; provider mode follows the allowlist; visitors see safe error text; the pg pool survives idle-connection errors; MCP task IDs are scoped by app; redaction never changes an ID; OTLP export; the skeleton builds and packs (D-156 to D-160, D-162).
  - Evals and tooling: `evals.dir` is fixed to `./evals`; the release check fails on unmeasured bars and unknown keys, and a counted failure exits 1; the eval CLI is fake and in-memory unless told otherwise; the boundary lint closes the alias, `require` and dynamic-import gaps; CI builds the apps and the Exhume image and runs the full fake sets nightly (D-161).
  - Exhume: only verified figures count; a sound citation check; the judge sees the source; three-decimal prices, currency text and the automatic shortlist fixed; the comparison is written last in one transaction; failed comparisons show as failed; retention and deletion of contact data; signed MCP approval links; size limits; "Try a sample" on the fake provider; demos that show the clarification email; per-figure AI badges; a standalone build that carries its migrations and `models.yaml` and leaves out gold labels (D-163 to D-165).
- Eval deltas: all on the fake provider and counted toward no release. Exhume core 90 of 90 trials (pass^3 1.000), safety 54 of 54 (18 tasks, 8 new ones where the injected supplier is complete and cheapest), new regression set 18 of 18 (6 tasks). Echo safety 5 of 5.
- Cost change: none at fake prices. Timed-out and aborted attempts are now charged at their estimate rather than released, so live spend reads slightly higher and closer to the bill.
- Harness components removed: none.
### 2026-11-27 (05-seance: groups 6 to 11 and the review fixes, D-167 to D-169)
- What changed:
  - Skeleton: `realtimeSplit` takes an optional `task` step that `runTask` runs as a task of its own (MCP `run` for a realtime-split app), and `respond` can read what it has released this turn (`ctx.released`) (D-167).
  - Séance safety: crisis is checked first in every state of a session, including after it ends; contractions, curly apostrophes and teen phrasings are detected, and idioms such as "beats me" no longer end a practice. Cheating, inappropriate-content and injection refusals need a request or an intent, with Séance's own injection list, so ordinary Biology and Mathematics answers are marked rather than refused (D-168).
  - Séance marking and bank: units written another way mark the same; the bank follows the server's provider mode, and the loader and the bank CLI refuse any question the output filter or the personal-details check would block.
  - Séance runtime: a question the student didn't hear in full is asked again, unmarked; the daily cap is claimed atomically; problem reports are redacted and capped; deleting a practice removes the skeleton's task row; a retention purge keeps the 24-hour and 7-day promises (migration 0002 adds `turns.total_ms`).
  - Voice: `/api/voice/status` for the lobby, and signed URLs only for a running practice the visitor owns; the orb no longer re-renders the room on every frame.
  - MCP: `list_subjects`, `get_topics`, `practice_quiz` and `get_scorecard`, and `run` grading a finished set of answers.
  - Screens: `/bones` shows the time to first words beside the whole turn; `/safety` says what is kept while a practice runs; "Try again" resends the student's answer; "Delete my practice" asks once more.
  - Docs and deploy: the CNV steering describes the examiner and links `apps/seance/product.yaml` again; the Séance service in `render.yaml` pins the fake provider, generates `WORKSPACE_SECRET`, sets the spend cap and health check, and listens on `$PORT`.
- Eval deltas: Séance's first eval sets, all on the fake provider and counted toward no release. Core 20 of 20, safety 10 of 10, regression 10 of 10 (one task per bug the review found), bank 2 of 2, consistency 30 of 30 trials at k=3 (pass^3 1.000). Two mutations of the fixes each fail their regression task.
- Cost change: none at fake prices (about $0.0077 per simulated core practice). Voice can no longer start an ElevenLabs conversation without a running practice. Live cost is unmeasured.
- Harness components removed: none. Séance's old `signedUrlRoute` gave way to the session-gated route in `api.ts`.
### 2026-11-28 (the real question bank and Cloudflare Workers, D-172 and D-173)
- What changed:
  - Séance's bank: 477 live questions over all 32 syllabus topics, written and solved blind on the small tier (Haiku); `bank_write` moved from mid to small. The pipeline removes options' own letter labels, drops near-duplicates, shows the writer the topic's kept questions and steers each attempt to a part of the topic and a kind of question; one failed call no longer ends a run; the log says why each question was dropped; `make-bank` gains `--clean`, `--top-up` and `--skip-done`.
  - Skeleton: a platform layer for Cloudflare Workers. Run-time files can come from a bundle (`files`, `registerBundledFiles`, `ossuary bundle-files`), migrations are read through it, `createDb` opens a client per operation on a Worker, jobs drain under `waitUntil` and from a cron route (`kick`, `jobs`, `Worker.drain`, `onEnqueued`), blobs can live on R2 (`BLOB_DRIVER=r2`), images are resized with the Images binding, and `@ossuary/skeleton/workers` gives each app a Worker entry (`createWorkerEntry`). Node behaviour is unchanged.
  - Apps: both read their files through `files`, call `server.kick()` after queueing work, serve `/api/jobs` for the cron trigger, and gain `wrangler.jsonc`, `open-next.config.ts`, `worker.ts` and `cf:build`, `cf:preview` and `cf:deploy`. CI builds both Workers and dry-runs their deploys.
  - Fixed: an Exhume test that forged a token by changing its last character to "A" passed the real token whenever it already ended in "A".
- Eval deltas: all on the fake provider and counted toward no release. Séance core 20 of 20, safety 10 of 10, regression 10 of 10, bank 2 of 2 (it failed until every subject had 6 full topics), consistency pass^3 1.000 (10 tasks, k=3). Exhume's sampled regression and safety sets unchanged at 1.000. The live re-check of the bank (`bank-002` on the mid tier) has not been run.
- Cost change: the bank was generated live on the small tier, each run capped at $2 to $3 by `--budget-usd`; no per-question cost is recorded. Serving cost is unchanged. A Cloudflare deploy needs the Workers Paid plan.
- Harness components removed: none.

### 2026-12-01 (AWS Lambda Web Functions target, per-app settings, S3, D-180)
- What changed:
  - New deploy target: `pnpm --filter <app> lambda:package` and `lambda:deploy` (`scripts/lambda-package.ts`, `scripts/lambda-deploy.ts`) build and upload each app as its own Lambda Web Function. Guide: `docs/deploy-lambda.md`. `pnpm-workspace.yaml` also installs sharp's Linux Arm64 binaries.
  - Each app has its own settings files: `apps/<app>/.env` for local runs and `.env.lambda` for the function, each with an `.example`. `pnpm eval` reads the app's own `.env` under the shell's values for a live run.
  - The skeleton's S3 store works with Amazon S3 without `S3_ENDPOINT` (virtual-hosted URLs), takes `AWS_REGION`, and can sign with an execution role's credentials and session token. Exhume reads `PUBLIC_URL` for absolute approval links.
- Eval deltas: none (no prompt, model or harness change). Blob and eval CLI unit tests added.
- Cost change: none from code. Hosting moves from Cloudflare Workers Paid to per-use Lambda pricing if you deploy there.
- Harness components removed: none. The Cloudflare Workers target stays.
- Later the same day: first deploy of both apps to eu-west-2. The package keeps pnpm's symlinks and `lambda:deploy` uploads its own zip as a revision (the CLI's deploy drops symlinks); the entry imports `server.js`; only Arm64 sharp ships; the S3 store reads the container credentials endpoint, and Exhume's uploads are signed with its execution role. Live checks: both health checks ok, one live Exhume sample comparison (a few cents) reached needs review.

### 2026-12-01 (Exhume: first live run fixes, D-179)
- What changed:
  - Exhume's extraction is tidied in code before any check (`src/domain/tidy.ts`): snippets lose the `[L6]`, `[Quote row 6]` and `B6=` reference markers the extractor was shown (with them no email, CSV or spreadsheet figure ever passed the code citation check, so every figure went to the judge and one failed judge call left a whole quote at the ₦250,000 clearing charge); a price unit that repeats the unit, is a currency or is a bare number is dropped; a freight or insurance currency that repeats the quote's is dropped; a line's duty category follows its description's keywords.
  - A spreadsheet reference to a sheet the workbook doesn't have means its only sheet, and a line reference means that sheet's row (the extractor had copied the prompt's example sheet name).
  - A quantity the cited line's own layout contradicts (a pack size read as the quantity: "24 pack of 500" as 500 packs) stays unverified and is not sent to the judge; goods count only when the quantity, unit, price and any pack size, price unit or line currency are all verified; a missing pack size makes a quote incomplete only when the price is for another unit.
  - Prompts (`src/domain/prompts.ts`): the extractor is told to copy snippets without the markers, to use the sheet name its row marker shows, and that the quantity is the number printed right before its unit ("24 pack of 500" is 24 packs of 500). The judge is told that a quantity, pack size or unit price is read against a named unit, and each such item now names that unit.
- Eval deltas (live, k=3, core and safety): core pass@1 0.744 to 1.000, pass^3 0.567 to 1.000, failing tasks 13 to 0; safety pass@1 0.815 to 1.000, pass^3 0.667 to 1.000, failing tasks 6 to 0 (`apps/exhume/evals/results/2026-12-01-8dcf906.json`). With the probe key replaced by `core_pass_k3: { min: 0.85 }` and `safety_failures: { max: 0 }` (a `thresholds-change` pull request), this run passes the release check.
- Cost change: cost per successful comparison fell from $0.0213 to $0.0030 on core and from $0.0187 to $0.0026 on safety, because most figures now pass the code check and far fewer go to the mid-tier judge.
- Harness components removed: none.
