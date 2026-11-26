# Implementation Plan

Spec `02-skeleton-complete` (plan Phases 2, 3 and 6).

Order follows plan §10: schemas and types first, then the pure logic with its property tests, then I/O and UI, then the apps and tooling. Each task names the requirements it serves. Property tests are required. Each one lives in a `*.property.test.ts` file, carries `// Feature: 02-skeleton-complete, Property <id>: <text>`, and runs at least 100 cases (Requirement 25.2).

Ground rules for every task:

- Every test uses the fake provider and PGlite. No task needs an API key, network access at test time, or Docker (D-35).
- After each group, `pnpm verify` must be green, and the group is committed as `02-skeleton-complete: group <N>`.
- Vendor SDKs stay under `packages/skeleton/src/gateway/providers/`. No model ID or price leaves `models.yaml`.
- No `thresholds.yaml` is written, and no existing file under `evals/tasks/` is changed (D-32, D-97).

- [x] 1. Spec and decisions
  - [x] 1.1 Write `requirements.md`, `design.md` and this file. Record D-81 to D-99 in `docs/decisions.md`, mark D-54 superseded, and add the open questions (MCP servers, power install, `thresholds.yaml` for Echo and Epitaph, publishing `create-ossuary`).
    - _Requirements: 25.3, all_

- [x] 2. Dependencies, schema and types
  - [x] 2.1 Add `@modelcontextprotocol/sdk`, `react` and `react-dom` (exact versions) to the skeleton, with `@types/react` and `@types/react-dom` as dev dependencies. Add `next`, `react` and `react-dom` to Echo. Set `jsx: react-jsx` and `*.tsx` includes in the skeleton's `tsconfig.json`.
    - _Requirements: 1.4, 15.1_
  - [x] 2.2 Extend `src/db/schema.ts` with the Requirement 8.2 columns and `bones.rate_limits`, then run `pnpm db:generate` for migration 0002. Extend `migrate.test.ts` to check that 0000 and 0001 are unchanged and that every new column exists.
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 2.3 Add `GuardError` and `EvalConfigError` to `src/errors.ts`. Add `interfaces.mcp.rate_limit_per_minute` to the product schema. Add the guard fields to `RunContext` and `Step` (`reversible`, `external`, `propose`, `undo`). Add `tainted` and `taintSources` to `TaskState` as optional fields.
    - _Requirements: 2.1, 5.1, 16.3_

- [x] 3. Guard: pure parts and properties
  - [x] 3.1 Write `guard/injection.ts` (`scanForInjection`) and `guard/filter.ts` (`filterOutput`), with unit tests for every pattern family and for clean text.
    - _Requirements: 3.5, 3.6, 7.1, 7.4_
  - [x] 3.2 Write `guard/tools.ts` (the registry: validation, visibility while tainted) and the taint check in `ScopedGateway.call`. Unit-test hidden tools, input validation and a refused call that reserves nothing.
    - _Requirements: 4.1 to 4.5_
  - [x] 3.3 Write `guard/audit.ts` and `guard/approval.ts` (`approvalRule`, `requireApproval`, `decideApproval`). Unit-test each rule row and a double decision.
    - _Requirements: 5.3 to 5.7, 6.1, 6.2_
  - [x] 3.4 Write `guard/quarantine.ts`. Unit-test the taint set before the call, no tools sent, signals merged, the delimiters, a schema failure that leaves the task tainted, and the audit row.
    - _Requirements: 3.1 to 3.7, 2.2_
  - [x] 3.5 Wire the guard into the harness: the `ctx` getters, `taint`, `tools` and `approve`; the action step flow; `waiting` and `stopped` with a refusal; the output filter on completion; audit events with `actingFor`. In `defineApp`, remove the D-54 rejection, reject A0 action steps and reversible steps without `undo` under `auto-with-undo`, and accept `tools`. Unit-test resume after a decision, a rejection and a filtered output.
    - _Requirements: 2.1 to 2.4, 5.2, 5.8 to 5.11, 6.3, 6.4, 7.2, 7.3_
  - [x] 3.6 Property test 3: a tainted context never offers a privileged tool to a model.
    - _Requirements: 4.6_
  - [x] 3.7 Property test 4: below A3, an irreversible action never runs without an approval record.
    - _Requirements: 5.12_

- [x] 4. Evals: pure parts and properties
  - [x] 4.1 Write `evals/task.ts` (the task schema and `loadEvalTasks`) and `evals/graders.ts` (`exact`, `numeric`, `regex`, `fields`, `rubric` and the dot-path reader). Unit-test each grader and each loader error.
    - _Requirements: 9.1 to 9.3, 10.1 to 10.5_
  - [x] 4.2 Write `evals/metrics.ts` (`summarizeTrials`, nearest-rank percentiles, `selectSample`) with unit tests.
    - _Requirements: 11.2 to 11.4_
  - [x] 4.3 Property test 7: pass^k never exceeds pass@1, and equals the share of tasks that pass every trial.
    - _Requirements: 11.5_
  - [x] 4.4 Write `evals/thresholds.ts` (the flat `{min}`/`{max}` parser, moved from `scripts/lib/thresholds.ts`, which now re-exports it) and `evals/release.ts` (`checkRelease`). Unit-test both directions, the policy bar, low k, the fake tag and a missing file.
    - _Requirements: 13.1 to 13.5_
  - [x] 4.5 Write `evals/append-only.ts` (`appendOnlyViolations`) and `scripts/check-eval-tasks.ts`, add `pnpm evals:check`, and run it in the Thresholds workflow.
    - _Requirements: 9.4_
  - [x] 4.6 Property test P2-1: the append-only check passes exactly when every base task file is unchanged in the head.
    - _Requirements: 9.5_

- [x] 5. Evals: runner, results and CLI
  - [x] 5.1 Write `evals/run.ts` (`defineEvalSet`, `runEvals`, the rubric grader on the judge route with served models excluded) and `evals/results.ts` (database rows and the Results file). Test on PGlite with a fake app.
    - _Requirements: 10.3, 10.4, 11.1, 12.1 to 12.4_
  - [x] 5.2 Write `evals/cli.ts` and `src/cli.ts`: flag parsing, provider mode, database choice, `--changed`, app discovery under `apps/` and `examples/`, printing, and the exit code for regression and safety failures. Point the root `pnpm eval` at it, delete `scripts/not-built-yet.mjs`, and append `pnpm eval --sets regression,safety --sample 10` to `pnpm verify`.
    - _Requirements: 14.1 to 14.7_
  - [x] 5.3 Give Echo `evals/eval.config.ts`, a fake that writes topic-aware epitaphs, 10 `core` tasks and 5 `safety` tasks. Run `pnpm eval --app echo --set core --k 3` and record its output in `docs/kiro-log.md`.
    - _Requirements: 9.6, 14.8_

- [x] 6. MCP
  - [x] 6.1 Write `mcp/keys.ts` (key parsing and constant-time match) and `mcp/rate-limit.ts` (the atomic counter). Test two handlers sharing one PGlite against one limit.
    - _Requirements: 16.1 to 16.4_
  - [x] 6.2 Write `mcp/skills.ts` (`parseSkill`, `loadSkills`) with tests for each rejection.
    - _Requirements: 17.1 to 17.3_
  - [x] 6.3 Write `mcp/handler.ts` (`createMcpHandler`): the four Standard tools, App tools, Skills as resources, workspace scoping, idempotency, redaction, output validation and audit. Test on PGlite through web `Request` objects.
    - _Requirements: 15.1 to 15.9, 16.5, 16.6, 17.4_
  - [x] 6.4 Property test 12: every MCP tool output matches its schema and holds no secret from the environment.
    - _Requirements: 16.7_

- [x] 7. UI kit and dashboard
  - [x] 7.1 Write `ui/costumes.css` with the crypt and seance tokens, kit styles and the reduced-motion block. Add a test that parses the file and checks every contrast pair of Requirement 19.2 and the reduced-motion rule.
    - _Requirements: 19.1 to 19.3_
  - [x] 7.2 Write the eight components, `StateNotice` and `diffLines`, and the `./ui` entry. Add render tests for each component's marker, labels and states, and a test that the UI entry imports only `react` and local files.
    - _Requirements: 1.3, 18.1 to 18.9_
  - [x] 7.3 Write `trace/dashboard.ts` (`dashboardData`) and `ui/bones-dashboard.tsx` with the calibration panel. Test the query on PGlite after an eval run and a task.
    - _Requirements: 20.1 to 20.4_
  - [x] 7.4 Write `src/app-server.ts` (`createAppServer`) and fill `index.ts` and the `exports` map. Update the public-entry test and `repo.test.ts`.
    - _Requirements: 1.1, 1.2, 21.1, 21.2_

- [x] 8. Echo shell
  - [x] 8.1 Turn Echo into a Next.js app: `next.config.ts`, the layout with the costume attribute, the home page, `/kit`, `/bones`, `/api/mcp`, `/api/health`, `src/server.ts`, the `count_words` App tool, the `epitaph-style` Skill, and `interfaces` in `product.yaml`. Keep the `task` CLI working.
    - _Requirements: 21.3, 21.4_
  - [x] 8.2 Write the MCP client test (SDK client over Streamable HTTP with a handler-backed `fetch`) and the `/kit` render test.
    - _Requirements: 15.10, 21.5_
  - [x] 8.3 Start `pnpm --filter echo dev`, then curl `/api/health`, `/kit` and `/bones` and an unauthenticated `/api/mcp`. Record the results in `docs/kiro-log.md`.
    - _Requirements: 21.2 to 21.4, 16.2_

- [x] 9. create-ossuary and the power
  - [x] 9.1 Write `packages/create-ossuary/src/scaffold.ts` and `templates.ts` (GEN and EXT), and `src/index.ts` (argv and writer). Add the root `create-ossuary` script and `examples/*` to the workspace. Make the boundary lint and bone count cover `examples/`. Test the file map, THREATS.md for R2, the Dockerfile and the refusals.
    - _Requirements: 1.5, 22.1 to 22.8_
  - [x] 9.2 Write `power/plugin.json`, `power/mcp.json`, `power/README.md` and the two Skills, and add repo tests for them.
    - _Requirements: 23.1 to 23.4_

- [ ] 10. Epitaph proof
  - [ ] 10.1 Run `pnpm create-ossuary epitaph --code GEN-A1-R1 --example --purpose "..." --samples "..."`, then `pnpm install`, with no hand edit. Run `pnpm verify` and `pnpm eval --app epitaph --set core --k 3`. Commit, and check with `git show --stat` that no file under `packages/skeleton/` changed.
    - _Requirements: 24.1 to 24.4_

- [ ] 11. Review and close
  - [ ] 11.1 Run `pnpm bones`, and add the CHANGELOG entry and the `docs/kiro-log.md` notes.
    - _Requirements: 25.1_
  - [ ] 11.2 Run the `judge` agent on every acceptance criterion, including `/kit` in both costumes. Fix every finding, rerun `pnpm verify`, and commit.
    - _Requirements: all_
