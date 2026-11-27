# Implementation Plan

Spec `03-skeleton-hardening` (fixes from the code review at `421bf94`).

The order follows the scope list: gateway first, because every later area depends on stop reasons, streaming and tool calls; then media, tools and patterns, the runtime, guard, traces, the product screen, packaging, clarity and Kiro evidence. Each task names the requirements it serves. Property tests are required. Each lives in a `*.property.test.ts` file, carries `// Feature: 03-skeleton-hardening, Property <id>: <text>`, and runs at least 100 cases.

Ground rules for every task:

- Every test uses the Fake provider and PGlite. No task needs an API key, network access at test time, or Docker (D-35).
- After each group, `pnpm verify` must be green, and the group is committed as `03-skeleton-hardening: group <N>`.
- Vendor SDKs stay under `packages/skeleton/src/gateway/providers/`. No model ID or price leaves `models.yaml`. No ElevenLabs SDK is imported anywhere in the skeleton.
- No `thresholds.yaml` is written, and no existing file under `evals/tasks/` is changed (D-32, D-97).

- [x] 1. Spec, decisions and clean-up
  - [x] 1.1 Write `requirements.md`, `design.md` and this file. Record D-100 to D-125 in `docs/decisions.md`, and update D-60's and D-94's notes.
    - _Requirements: all_
  - [x] 1.2 Delete `.kiro/hooks/capture-postfilesave.json`, `.kiro/hooks/capture-pretooluse.json` and `.agents/`, and add `.agents/` to `.gitignore`.
    - _Requirements: 24.1_

- [x] 2. Gateway correctness: fake provider, stop reasons, thinking
  - [x] 2.1 Extend the provider contract (`stop`, `toolCalls`, `refusalCategory`, `thinking`, `purpose`, the new parts) and the fake provider's `truncated`, `refused` and `tool_calls` outcomes and guard default. Unit-test each outcome.
    - _Requirements: 1.1, 1.3, 1.4_
  - [x] 2.2 Map vendor stop reasons in both adapters (`readAnthropicResponse`, `readOpenAiResponse`), including Anthropic `stop_details.category` and OpenAI refusal parts. Unit-test every row of the design table.
    - _Requirements: 2.1_
  - [x] 2.3 Add `Truncated` and `Refused`, the truncation retry and the refusal stop in `gateway.ts`, and map them in `runTask`. Unit-test retry success, a retry refused by the budget, a double truncation, and a refusal that never falls back.
    - _Requirements: 2.2 to 2.5_
  - [x] 2.4 Property test P3-1: no truncated or refused response is returned as success.
    - _Requirements: 2.6_
  - [x] 2.5 Property test P3-2: a refusal never leads to another vendor.
    - _Requirements: 2.7_
  - [x] 2.6 Add `thinking` and `thinking_tokens` to the routing schema and `thinking_off` to the models schema; write `thinkingFor`; send thinking in both adapters; record `ossuary.thinking`; set `thinking_off` in `models.yaml` and the fake register; fix Echo's and Epitaph's routing; add the repo check.
    - _Requirements: 3.1 to 3.7_

- [x] 3. Streaming
  - [x] 3.1 Add `stream()` to the Provider interface, the fake provider and both adapters (SDK streaming, read from fetch stubs in tests).
    - _Requirements: 1.2, 4.1_
  - [x] 3.2 Add `ScopedGateway.stream()` with the delta gate, the stop checks, the schema refusal and task-channel publishing. Unit-test fallback before the first delta, no fallback after it, and truncation and refusal mid-stream.
    - _Requirements: 4.1 to 4.6_
  - [x] 3.3 Property test P3-3: fallback happens only before the first streamed delta.
    - _Requirements: 4.7_

- [x] 4. Images, documents and files
  - [x] 4.1 Write `gateway/media.ts` (`fitWithin`, `prepareImage`, `pdfPart`), resize in the gateway, count documents in the estimate and planner, and send Image and Document parts natively in both adapters. Remove the "until Phase 4" blocks.
    - _Requirements: 5.1 to 5.6_
  - [x] 4.2 Set `image_input_tokens` and `pdf_page_tokens` for every model in `models.yaml` and the fake register, with sources.
    - _Requirements: 5.7_
  - [x] 4.3 Property test P3-8: the Resize step fits the standard resolution and never enlarges.
    - _Requirements: 25.3_
  - [x] 4.4 Write `blob/` (local and S3 stores, `sigv4`) with unit tests: the AWS signing-key example, key escapes, the local round trip, and the S3 store against a local HTTP stub.
    - _Requirements: 6.1 to 6.4_

- [x] 5. Tools and patterns
  - [x] 5.1 Send `tool_call` and `tool_result` parts and read Tool calls in both adapters.
    - _Requirements: 7.1_
  - [x] 5.2 Write `harness/tool-loop.ts` and `ctx.loop`, with `taints` and `action` on `ToolDef`. Unit-test hidden tools after a tainting tool, an approval wait, a refused action and the step limit.
    - _Requirements: 7.2 to 7.7_
  - [x] 5.3 Property test P3-4: no tool call is dropped.
    - _Requirements: 7.8_
  - [x] 5.4 Write `plannerExecutor`, `retrievalIndex`/`retrievalAnswer` (with migration 0003's `bones.documents`), and `monitor`. Let `defineApp` accept all six archetypes and check each pattern's routing.
    - _Requirements: 8.1 to 8.3, 9.1 to 9.4, 10.1, 10.2, 12.1_
  - [x] 5.5 Write the Test apps for generate-evaluate, pipeline, planner-executor, retrieval-answer and monitor, and `src/test-apps.test.ts` to run them end to end.
    - _Requirements: 12.2, 12.3_

- [x] 6. Runtime: jobs, workspaces, task API, approvals, caps
  - [x] 6.1 Add `bones.jobs` and `bones.tasks.stop_requested` to migration 0003; write `runtime/jobs.ts` (`claimJob`, `finishJob`, `nextStatus`, `createWorker`, `sweep`) with unit tests.
    - _Requirements: 15.1 to 15.5_
  - [x] 6.2 Property test P3-5: every claimed job ends done, failed or resumable.
    - _Requirements: 15.6_
  - [x] 6.3 Write `runtime/workspace.ts` (cookie sign and verify) and `runtime/events.ts` (the task channel), and `runtime/web.ts` (every route), wired into `createAppServer.handle`. Add `createTask`, the stop request, `undone` and undo to the harness.
    - _Requirements: 13.1 to 13.5, 14.1 to 14.4, 16.1 to 16.4_
  - [x] 6.4 Property test P3-6: a workspace never sees another workspace's tasks or approvals.
    - _Requirements: 16.5_
  - [x] 6.5 Add `limits.max_tasks_per_workspace_per_day` and `DAILY_SPEND_CAP_USD`; unit-test the 429 and the global refusal.
    - _Requirements: 17.1 to 17.3_
  - [x] 6.6 Property test P3-9: workspace and global spend never exceed their caps.
    - _Requirements: 25.4_

- [x] 7. Realtime-split and voice
  - [x] 7.1 Write `realtimeSplit` and `runTurn`, with the `plan` job handler and `state.move`; require respond on small and plan on mid in `defineApp`.
    - _Requirements: 11.1 to 11.3_
  - [x] 7.2 Write `openAiCompatibleHandler` and `harness/voice/signed-url.ts`; unit-test the 401s, the chunk format and the signed-URL request.
    - _Requirements: 11.4 to 11.6_
  - [x] 7.3 Write the realtime-split Test app and add it to the end-to-end run.
    - _Requirements: 12.2, 12.3_

- [ ] 8. Guard quality
  - [x] 8.1 Fix `filterOutput`'s false positives and write `guard/fixtures/benign.txt`; keep every prohibited case matching.
    - _Requirements: 18.1, 18.2_
  - [x] 8.2 Property test P3-7: the benign corpus is never blocked.
    - _Requirements: 18.3_
  - [ ] 8.3 Write `guard/classifier.ts` and the built-in `guard` routing entry; run it in quarantine and on output for R2 and above. Unit-test a flagged output, an unreadable verdict and R1 skipping it.
    - _Requirements: 18.4, 18.5_

- [x] 9. Trace export
  - [x] 9.1 Write `trace/otlp.ts` and tee it into `withTrace` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; test against a local HTTP stub and a failing endpoint.
    - _Requirements: 19.1, 19.2_

- [ ] 10. The product screen
  - [x] 10.1 Update the CLI templates: the task and approval routes, the worker through the App server, and a first screen built from the UI kit. Update the scaffold tests.
    - _Requirements: 20.1, 20.2, 14.5_
  - [ ] 10.2 Re-raise `examples/epitaph` with the CLI, then add its approval step and streaming in `src/domain/`. Check it in the browser: topic in, streamed draft, verdict, approve, feedback.
    - _Requirements: 21.1 to 21.3_
    - Done: re-raised from the templates; streaming; checked over HTTP on the dev server. Open: the approval step (D-136) and a check in a real browser.

- [x] 11. Reusable outside the monorepo
  - [x] 11.1 Replace `findRepoRoot` with `findModelsFile` in `loadProduct`; add the build (`tsconfig.build.json`, assets) and `publishConfig.exports`.
    - _Requirements: 22.1, 22.2_
  - [x] 11.2 Write the Pack test and add it to `pnpm verify`.
    - _Requirements: 22.3, 25.1_

- [ ] 12. Clarity
  - [ ] 12.1 Rewrite the README's top: Epitaph's app in about 20 lines, what `EXT-A2-R2` means, the bone-count table. Add `pnpm bones --check` to `pnpm verify`.
    - _Requirements: 23.1, 23.2_
  - [ ] 12.2 Write `docs/glossary.md`; remove rule IDs from UI text and add the check.
    - _Requirements: 23.3, 23.4_

- [ ] 13. Kiro evidence
  - [ ] 13.1 Fire each of the five hooks once on purpose and record what fired, with its output, in `docs/kiro-log.md`, including a blocked write to a `thresholds.yaml`.
    - _Requirements: 24.2_
  - [ ] 13.2 Write the MCP settings and the two recommended powers in `docs/open-questions.md`.
    - _Requirements: 24.3_

- [ ] 14. Judge review
  - [ ] 14.1 Run the judge agent on every acceptance criterion of `01-skeleton-core`, `02-skeleton-complete` and this spec. Fix what it finds, list what stays open in `docs/kiro-log.md`, run `pnpm verify` and commit.
    - _Requirements: 24.4, 25.1_

- [x] 15. Fixes from the second review (D-126 to D-132)
  - [x] 15.1 Bind each tool-loop approval to its call, and never propose a hidden or invalid call. Save the loop's place in the task state and resume from it.
    - _Requirements: 7.2, 7.5, 14.2; D-126, D-128_
  - [x] 15.2 Replay a vendor's own content blocks in the tool loop, and drop them when the tool list changes.
    - _Requirements: 7.1; D-127_
  - [x] 15.3 Trim structured-output schemas in the Anthropic adapter.
    - _Requirements: 2.1; D-129_
  - [x] 15.4 Audit and record action tools a loop ran.
    - _Requirements: 14.3; D-132_
  - [x] 15.5 Make a stream's timeout a silence limit, and charge a stream that broke after sending text.
    - _Requirements: 4.1 to 4.3, 17.3; D-130_
  - [x] 15.6 Return retrieval snippets from around the match, with an any-word fallback.
    - _Requirements: 9.1; D-131_
