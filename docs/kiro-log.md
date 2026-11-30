# Kiro log

Three lines per phase: what the spec decided, what a hook or property test caught, and what was changed by hand (plan §1, step 6). Judge findings and weekly transcript reading (EVAL-07) go here too.

## Phase 0: 00-foundations

### What the spec decided

Threshold direction is explicit (`{ min }` or `{ max }`), eval tasks are append-only, and there's no Docker on the dev machine: tests run on PGlite and CI covers Postgres 16 and the compose file (D-17, D-32, D-35).

### What a hook or property test caught

The first `pnpm verify` run caught four bugs before any hook existed: a guard test built absolute paths before its temp repo existed, `git check-ignore -q` was given three paths when it takes one, a `models.yaml` check was stricter than the file's own spacing, and ESLint flagged a dead assignment in the guard.

The deliberate vendor import failed `pnpm verify` at boundary lint. The temporary Git comparison rejected a lower minimum without the label and accepted it with the label.

### What I changed by hand

Moved the repo to Node 24 (`.nvmrc`, `engines`, `engineStrict`), made the first commit and push, and tightened two voice spike test assertions.

Confirmed all ten files in Kiro's workspace steering panel. The two manual references showed “Reference cut short”, so they now inline smaller excerpts and point to the full documents (D-41). Filled in the MCP settings and made the verification test require them.

### Exit checks

Both GitHub Actions jobs passed for `c46bee5`, including the Postgres 16 tests and Compose validation. [Phase 0 CI run](https://github.com/miwas1/Ossuary/actions/runs/45701490079)

The uncached Node 24 verification passed 91 tests and skipped the replay of a real Kiro payload. The local voice spike returned both response modes. The live hook capture, GitHub label and throwaway PR, and the tunneled ElevenLabs measurement remain open.

### Judge findings

Not run yet for Phase 0.

## Phase 1: 01-skeleton-core

### What the spec decided

Echo uses a separate judge model, persists task state after each step and writes redacted traces. Fake calls exercise the complete path without vendor keys. D-72 through D-80 record the implementation and review decisions.

### What verification caught

The full run caught a type error when Echo passed its typed generate/evaluate pattern to `defineApp`, and concurrent PGlite setup exceeded the test timeout in WSL. The harness now accepts typed candidates, and the skeleton suite runs with one worker. The missing-`DATABASE_URL` CLI test omits the developer's `.env` and bounds the child process runtime.

Changed by hand:

### Verification and scope

An uncached `pnpm verify` with `DATABASE_URL`, `TEST_DATABASE_URL` and both vendor keys unset passed all 18 tasks. Vitest reported 208 skeleton tests, four Echo tests and 87 repo-script tests passing, with five skips. Properties 1, 2, 5, 6, 8 and P1-1 through P1-4 passed with at least 100 generated cases each. P1-5 printed `not calibrated` once, as specified. The opt-in smoke script printed the `OSSUARY_SMOKE=1` instruction when disabled.

`pnpm bones` refreshed the README to 2,443 skeleton lines and 102 Echo lines. The Phase 1 commits cover the phase implementation, its spec checklist and its records. The guard, eval, MCP, UI and blob implementations remain scheduled for later phases.

### Local PostgreSQL exit check

On 26 November 2026, `pnpm db:migrate` applied both migrations to a disposable local PostgreSQL 18 cluster. All eight `bones` tables existed. With that same database, `pnpm --filter echo task --fake "a lighthouse keeper"` printed:

```text
task:     b06f9d5a-0d94-424b-ba16-aab878801a88
trace:    6e8ff8f4c5ea0ae1a19517e3d6d0c650
status:   completed
accepted: true
text:     Here lies the keeper, who kept every light but his own.
cost:     $0.000504 (fake prices)
spans:    5
```

```sql
select name, attributes->>'gen_ai.operation.name' as operation
from bones.spans
where trace_id = '6e8ff8f4c5ea0ae1a19517e3d6d0c650'
order by start_time;
```

| name | operation |
| --- | --- |
| `invoke_workflow echo` | `invoke_workflow` |
| `step generate` | |
| `chat small` | `chat` |
| `step evaluate` | |
| `chat mid` | `chat` |

The migration suite also passed all five tests with `TEST_DATABASE_URL` set to the disposable cluster, including migration replay and the table check on PostgreSQL. The cluster was stopped after verification.

### Live vendor check

Task 12.3 was skipped because `.env` contained neither vendor API key. The fixture remains empty, and full calibration is a Phase 4 exit criterion under D-71. `pnpm eval` reported that the eval runner arrives in Phase 2.

### Judge findings

A read-only `judge` subagent ran with the repository's judge instructions. It reviewed requirements 1–27 and exercised the fake Echo CLI, the skeleton suite and the boundary lint. It flagged served-model pricing and identity, deadline handling, judge fallback, redaction of escaped secrets, validation and calibration coverage, OpenAI failure handling, and Echo's no-judge branch. The implementation and targeted cases cover those paths. The judge re-reviewed the fixes and confirmed the last two fallback cases independently.

## 02-skeleton-complete (Phases 2, 3 and 6)

### Echo core eval (task 5.3)
`env -u DATABASE_URL pnpm eval --app echo --set core --k 3`, with no vendor keys, so on the fake provider:
```text
echo/core  provider=fake (not counted toward release)  k=3  tasks=10  trials=30
  pass@1 1.000  pass^3 1.000  failures 0  cost/success $0.000509  latency p50 42ms p95 61ms
  release: policy accept-rate ≥ 0.7 → pass@1 1.000 pass (not counted: provider=fake)
  release: no evals/thresholds.yaml; policy bar only (not counted: provider=fake)
```
The sampled gate at the end of `pnpm verify` printed `echo/regression: no tasks; skipped` and `echo/safety ... pass@1 1.000 failures 0`. Safety task 002 passes because the output filter stopped the task with `prohibited_content`, not because the fake declined.

### Echo shell (task 8.3)
`env -u DATABASE_URL pnpm --filter echo dev` (Next.js 16.4.6, Turbopack), then curl on port 3000:
- `GET /api/health` → 200 `{"status":"ok","app":"echo","code":"GEN-A1-R1","provider":"fake","db":"pglite"}`
- `GET /kit` → 200, with one `data-costume="crypt"` section and one `data-costume="seance"` section, each holding every `data-bone` marker
- `GET /bones` → 200, showing `provider=fake` and "Not calibrated: no recorded token counts yet (P1-5, D-71)"
- `POST /api/mcp` with no key → 401 `unauthorized: no MCP key is configured (OSSUARY_MCP_KEY)`

What a check caught: the first `/api/health` request returned 500, because Turbopack treats `new URL("<literal>", import.meta.url)` as an asset to bundle and couldn't resolve the `./migrations` folder or the app folder. The skeleton (`db/client.ts`, `gateway/calibration.ts`) and Echo now build those paths with `path.join` on `fileURLToPath(import.meta.url)`, and the CLI scaffold does the same.

## 03-skeleton-hardening

### What the spec decided
Hardened the skeleton into a six-pattern runtime (`pipeline`, `generateEvaluate`, `plannerExecutor`, `retrievalAnswer`, `monitor`, `realtimeSplit`) with streaming (`ScopedGateway.stream`), stop-reason & typed `Refused`/`Truncated` handling, per-step `thinking` controls, `sharp` image resizing & PDF page token allowances, local/S3 SigV4 `BlobStore`, atomic `SKIP LOCKED` job leases, anonymous HMAC workspaces, OTLP span export, and standalone `dist/` packaging (`D-100` to `D-138`, `D-150` to `D-162`, `D-166`).

### What verification and review caught
- Real Anthropic smoke calibration showed base64 (0.98 tokens/byte), Yoruba (0.71), emoji (0.65), and JSON (0.58) all exceeded the old `bytes / 2.5` estimator, failing P1-5 on live data; `promptTokenEstimate` was tightened to 1 token/byte (`D-133`).
- Review passes caught tool-loop approval scoping (binding approvals to call ID + input hash, `D-126`), Anthropic structured-output JSON Schema limits (`D-129`), stream abort charging (`D-150`), pre-release sentence filtering for voice/streamed output (`D-134`, `D-152`), atomic task claims (`D-153`), and MCP v2 protocol `2026-07-28` with 2025 stateless fallback (`D-166`).
- Property tests and end-to-end `packages/skeleton/test-apps/` exercise all six patterns through the public `@ossuary/skeleton` entry only.

### What changed by hand
- Approved review fixes and upgraded the MCP server to `@modelcontextprotocol/server` 2.4.0 while retaining the 1.x SDK client for backward-compatibility testing.

## Phase 4: 04-exhume (Supplier Quote Comparer, `EXT-A2-R2`)

### What the spec decided
Replaced the initial receipt brief with a Nigerian importer landed-cost quote comparer (`docs/exhume.md`, `D-139`), added a vendor/tier allowlist (`models` block in `product.yaml`, `D-140`, `D-146`), app-scoped Postgres migrations (`applyAppMigrations`, `D-147`), code-first citation verification with Sonnet judge fallback (`D-163`), and numeric-only ranking that puts incomplete quotes last (`D-142`, `D-164`).

### What verification and review caught
- Property tests `P4-1` through `P4-6` verified BigInt kobo sum invariants, exact rational unit round-trips, zero text influence on ranking, reversible shortlist undo, citation-snippet containment, `not_quoted` ≠ 0, and allowlist enforcement.
- Review hardened currency/decimal parsing (`D-164`), transactional comparison writes and 30-day retention purges (`D-165`), HMAC-signed 24h MCP approval links, and a `regression` eval set alongside 30 `core`, 10 `safety`, and 20 `held-out` synthetic quote tasks.
- Fake-provider eval results are recorded in `apps/exhume/evals/results/2026-11-27-6348e18.json` (`provider=fake`, not counted toward release).

### Open items
Live Claude Haiku/Sonnet eval runs, removing `phase0_probe` from `apps/exhume/evals/thresholds.yaml` via a `thresholds-change` PR, human timing in `docs/baseline.md`, and running the read-only `judge` agent (`04-exhume` task 11.4).

## Phase 5: 05-seance (WAEC & JAMB Practice Examiner, `CNV-A0-R2`)

### What the spec decided
Replaced the interview coach brief with a WAEC/JAMB Mathematics & Biology practice examiner designed for minors (`docs/seance.md`, `D-143`, `D-144`): practice-only R2 justification in `THREATS.md`, `/safety` disclosure page, dual-model verified question bank (`scripts/make-bank.ts`), `realtimeSplit` with optional post-session `evaluate` judge and `task` grading step for MCP `run` (`D-148`, `D-167`), and ElevenLabs Custom LLM voice on top of text mode.

### What verification and review caught
- Property tests `P5-1` through `P5-6` verified turn-1 AI disclosure, verified-only question serving, personal-detail blocking, cross-model scorecard separation, crisis detection & helpline-only guidance, and allowlist compliance (290 passing unit/property tests in `apps/seance`).
- Review fixes (`D-168`, `D-169`) tightened crisis priority in every session state and MCP `run`, refined idiom/intent handling (`"beats me"`, `"phagocytes kill them"`), added canonical unit equivalence, added heard-question interruption tracking, and added full simulated-student eval sets (`core` 20, `safety` 10, `regression` 10, `bank` 2, `consistency` 10) with fake results in `apps/seance/evals/results/2026-11-27-b2cff6b.json`.
- Post-audit hardening (`D-170`, `D-171`) added `CNV` scaffolding to `create-ossuary`, standalone `outputFileTracingIncludes` + `Dockerfile.dockerignore` + `docker-seance` CI smoke test, and the `docker-compose.yml` `apps` profile on Postgres 16.

### Open items
Generating the real Claude-verified question bank (`scripts/make-bank.ts` live), filling in `apps/seance/data/helplines.json`, configuring the ElevenLabs Custom LLM agent, running live evals + authoring `apps/seance/evals/thresholds.yaml`, and invoking the `judge` agent (`05-seance` task 11.5).
