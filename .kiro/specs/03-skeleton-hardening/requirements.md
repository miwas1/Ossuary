# Requirements Document

Spec `03-skeleton-hardening` (fixes from the code review at commit `421bf94`, before Exhume and Séance).

## Introduction

This spec hardens `@ossuary/skeleton` so that Exhume (EXT-A2-R2) and Séance (CNV-A0-R2) can be built on it without reaching past its public entry. It covers ten areas, in this order:

1. gateway correctness: stop reasons, truncation, refusals, explicit thinking, streaming;
2. images, documents and files: native image and PDF parts, the resize step, per-model allowances, the blob module;
3. tools and the remaining patterns: a bounded tool loop, planner-executor, retrieval-answer, monitor and realtime-split, each with a test app;
4. the web runtime every app mounts: task API, SSE, approvals and undo, a Postgres job queue, anonymous workspaces and caps;
5. guard quality: no false positives on a benign corpus, and a model classifier for R2 and above;
6. an optional OTLP trace exporter;
7. a real first screen, in the CLI template and in `examples/epitaph`;
8. a skeleton that builds to `dist` and installs outside the monorepo;
9. clarity for a judge: README, glossary, a stale bone-count check;
10. Kiro evidence: hooks firing, clean-up, and notes for the builder.

Each acceptance criterion is in EARS and tagged in brackets with the framework rule, plan section or decision it serves. Plan §11 properties keep their numbers. This spec's new invariants are P3-1 to P3-9. Decisions D-100 to D-125 are new and recorded in `docs/decisions.md` as approved, under the autonomy rule in `product.md`.

Every automated test runs on the Fake provider and PGlite. No requirement needs an API key, network access at test time, or Docker.

## Glossary

- **Skeleton**, **Public entry**, **Gateway**, **Scoped gateway**, **Fake provider**, **Policy**, **Task**, **Step**, **Run context**, **Task state**, **Workspace**, **Redactor**: as in `01-skeleton-core`.
- **Tainted**, **Untrusted content**, **Tool**, **Privileged tool**, **Tool registry**, **Proposed action**, **Approval gate**, **Approval record**, **Refusal**, **UI kit**, **App server**, **CLI**, **Epitaph**: as in `02-skeleton-complete`.
- **Stop reason**: the gateway's reading of why a model stopped: `end`, `max_tokens`, `refusal` or `tool_use` (D-100).
- **Truncated**: the typed error for a response that hit its output limit and couldn't be completed (D-100).
- **Refused**: the typed error for a response the model declined to give (D-101).
- **Thinking mode**: `off` or `adaptive`, set per step in `routing.yaml` (D-102).
- **Answer allowance**: a step's `max_output_tokens`, the tokens kept for the visible answer.
- **Thinking allowance**: a step's `thinking_tokens`, added to the answer allowance whenever the serving model may think (D-102).
- **Stream**: `ScopedGateway.stream()`, which yields text deltas and then one final usage record.
- **Delta**: one piece of streamed answer text.
- **Image part**, **Document part**: a prompt part holding image bytes or PDF bytes.
- **Resize step**: `prepareImage`, which fits an image inside the standard resolution before it is estimated or sent (D-104).
- **Image allowance**, **Page allowance**: per-model token allowances in `models.yaml` for one resized image and one PDF page (D-60, D-105).
- **Blob store**: the `blob` module's `put`, `get` and `delete` over local disk or an S3-compatible bucket.
- **Tool call**: a model's request to run a named Tool with an input and a call ID.
- **Tool loop**: `ctx.loop(req)`, which runs tool calls through `ctx.tools`, feeds the results back, and stops at the budget's step limit (D-107).
- **Planner-executor**, **Retrieval-answer**, **Monitor**, **Realtime-split**: the AGT, ANS, MON and CNV patterns.
- **Test app**: a small app under `packages/skeleton/test-apps/<name>/` that runs one pattern end to end on the Fake provider.
- **Turn**: one voice exchange in a Realtime-split session.
- **Next move**: what the plan step saved in task state for the next respond step to use.
- **Job**: a row in `bones.jobs`, claimed by one worker under a lease.
- **Lease**: the time until which a claimed Job belongs to its worker, extended by heartbeats.
- **Worker**: the in-process loop that claims and runs Jobs.
- **Sweep**: the pass that finds expired leases and stuck tasks and resumes or fails them (HAR-03).
- **Web runtime**: `server.handle(request)`, which serves the task, event, approval, undo and feedback routes.
- **Workspace cookie**: `ossuary_ws`, a signed cookie naming the visitor's Workspace.
- **Daily task cap**: `limits.max_tasks_per_workspace_per_day` in `product.yaml`.
- **Global spend cap**: `DAILY_SPEND_CAP_USD`, a cap on one app's spend per UTC day across all Workspaces.
- **Benign corpus**: education, health, finance and parenting text that the output filter must pass.
- **Guard classifier**: a small-tier model call with no tools that labels text for injection signals or output moderation (D-115).
- **OTLP exporter**: a span sink that posts spans to `OTEL_EXPORTER_OTLP_ENDPOINT` in OTLP/HTTP JSON.
- **Pack test**: the test that packs the skeleton with `pnpm pack`, installs it in a temporary app outside the workspace and runs one fake task.

## Requirements

### Requirement 1: Fake provider coverage

**User Story:** As the builder, I want the fake provider to produce every response shape a vendor can, so that every gateway path is tested without keys.

#### Acceptance Criteria

1. THE Fake provider SHALL accept the outcomes `ok`, `server`, `client`, `rate_limited`, `timeout` and `partial`, plus `truncated` (text and a `max_tokens` stop), `refused` (a `refusal` stop with optional text) and `tool_calls` (one or more Tool calls with a `tool_use` stop). [MODEL-01, D-100]
2. THE Fake provider SHALL serve `stream(req)` for every outcome, yielding the outcome's text as one or more Deltas before its final record, and for `partial` SHALL yield its text and then fail. [MODEL-01, D-103]
3. THE Fake provider SHALL record every request, including Image parts, Document parts, Tool calls and Tool results, so tests can inspect what a vendor would have been sent. [MODEL-01]
4. WHEN a request has purpose `guard` and the script gives no guard verdict, THE Fake provider SHALL answer with an unflagged verdict. [D-115]

### Requirement 2: Stop reasons, truncation and refusals

**User Story:** As an app author, I want a cut-off or declined answer never to look like a good one, so that no step builds on half an answer.

#### Acceptance Criteria

1. THE Gateway SHALL read every provider response's Stop reason, mapping Anthropic `end_turn`, `stop_sequence`, `max_tokens`, `refusal` and `tool_use`, and OpenAI `completed`, `incomplete`/`max_output_tokens`, refusal output parts and `incomplete`/`content_filter`, onto `end`, `max_tokens`, `refusal` and `tool_use`. [MODEL-04, OPS-01, D-100]
2. WHEN a call's response stops at `max_tokens` AND the task budget can reserve a retry with double the output allowance (capped at the routing maximum of 64,000), THE Gateway SHALL retry once on the same served model with the larger allowance, and record `ossuary.truncated_retry=true` on that attempt's span. [MODEL-04, HAR-05, D-100]
3. IF the retry also stops at `max_tokens`, or the budget can't reserve it, THEN THE Gateway SHALL throw `Truncated` naming the step, the model and the allowance, and SHALL charge the tokens already used. [MODEL-04, OPS-06, D-100]
4. WHEN a response stops at `refusal`, THE Gateway SHALL record `ossuary.refused=true` and the vendor's category, if any, on the span, and SHALL throw `Refused` without retrying or switching to the fallback vendor. [SEC-08, OPS-05, D-101]
5. WHEN a step throws `Refused` or `Truncated`, THE Harness SHALL end the Task `stopped` with Refusal kind `model_refused`, or `failed` with error class `Truncated`, and never `completed`. [HAR-05, D-101]
6. THE Repo SHALL check with a property test that, for any script of vendor outcomes on primary and fallback, a call that returns has Stop reason `end` or `tool_use`, and no `max_tokens` or `refusal` response is ever returned as a result (Property P3-1). [MODEL-04, D-100, D-101]
7. THE Repo SHALL check with a property test that, for any outcome script, a `refusal` response never leads to an attempt on another vendor (Property P3-2). [OPS-05, D-101]

### Requirement 3: Thinking and output allowances

**User Story:** As the builder, I want each step's thinking set on purpose and its token limit sized for it, so that thinking never crowds out the answer.

#### Acceptance Criteria

1. THE routing schema SHALL accept per model step `thinking: off | adaptive` (default `off`) and `thinking_tokens` (an integer from 256 to 32,000, default 2,048), alongside the existing `effort`. [MODEL-04, D-102]
2. THE models schema SHALL accept per model `thinking_off`, the vendor value that turns thinking off (`disabled` or `between_tools` for Anthropic, `none` for OpenAI), absent for a model that can't turn it off. [MODEL-07, D-102]
3. WHEN a step's Thinking mode is `off` AND the serving model has `thinking_off`, THE adapters SHALL send that value (Anthropic `thinking.type`, OpenAI `reasoning.effort`), and the output limit SHALL be the Answer allowance. [MODEL-04, D-102]
4. WHEN a step's Thinking mode is `adaptive`, or the serving model can't turn thinking off, THE adapters SHALL send adaptive thinking (Anthropic `thinking.type: adaptive` with `output_config.effort`; OpenAI `reasoning.effort` set to the step's effort), and the output limit SHALL be the Answer allowance plus the Thinking allowance. [MODEL-04, D-102]
5. THE Gateway SHALL reserve budget for the output limit actually sent, and SHALL record `ossuary.thinking` (`off` or `adaptive`) on each chat span. [HAR-05, OPS-01]
6. THE Repo SHALL check that every model step in every `routing.yaml` under `apps/` and `examples/` sets `thinking` explicitly, and that `models.yaml` records `thinking_off` for each tier model whose vendor docs allow it. [MODEL-04, MODEL-07, D-102]
7. THE Echo and Epitaph routing files SHALL set Thinking mode `off` with an Answer allowance and Thinking allowance sized from the vendor docs recorded in D-102, replacing the 200- and 300-token caps. [MODEL-04, D-102]

### Requirement 4: Streaming

**User Story:** As a user, I want to watch an answer arrive, so that a slow model doesn't look broken.

#### Acceptance Criteria

1. THE Scoped gateway SHALL provide `stream(req)`, an async iterable of `{ type: "delta", text }` items followed by exactly one `{ type: "done", ...CallResult }`, under the same routing, budget, spend cap, taint and trace rules as `call()`. [MODEL-01, MODEL-03, OPS-06, D-103]
2. WHILE no Delta of an attempt has been yielded, THE Stream SHALL apply `call()`'s retry and fallback moves to a failed attempt. [OPS-05, D-103]
3. IF an attempt fails after its first Delta was yielded, THEN THE Stream SHALL throw `GatewayError` with the attempt log and SHALL NOT switch vendor or retry. [OPS-05, D-103]
4. IF a streamed response stops at `max_tokens` or `refusal`, THEN THE Stream SHALL throw `Truncated` or `Refused`. [MODEL-04, D-100, D-101]
5. THE Stream SHALL accept a schema only through `call()`; `stream()` with a `schema` SHALL throw `GatewayError`. [MODEL-04, D-103]
6. WHEN a Stream runs inside a task, THE Harness SHALL publish each Delta to the task's event channel with the step's name. [UX-01, D-103]
7. THE Repo SHALL check with a property test that, for any outcome script on primary and fallback, every attempt after the first starts only if no Delta has been yielded yet (Property P3-3). [OPS-05, D-103]

### Requirement 5: Image and document parts

**User Story:** As Exhume, I want to send a receipt photo or a PDF invoice through the gateway, so that extraction reads the real document.

#### Acceptance Criteria

1. THE Part type SHALL include `{ type: "image", mediaType, data }` for JPEG, PNG, WebP and GIF, and `{ type: "document", mediaType: "application/pdf", data, pages }`. [MODEL-01, D-104]
2. THE Anthropic adapter SHALL send Image parts as `image` blocks and Document parts as `document` blocks with base64 sources; THE OpenAI adapter SHALL send Image parts as `input_image` with a data URL and `detail: "high"`, and Document parts as `input_file` with `file_data`. [MODEL-01, D-104]
3. THE adapters SHALL no longer refuse Image parts. [D-60, D-104]
4. WHEN a call holds an Image part, THE Gateway SHALL run the Resize step before estimating or sending it, so that no image exceeds 1,568 pixels on its long edge or 1,150,000 pixels in area. [D-60, D-104]
5. THE `pdfPart(bytes)` function SHALL read the page count and throw `GatewayError` for a file that isn't a readable PDF. [D-105]
6. THE prompt estimate SHALL count each Image part at the model's `image_input_tokens` and each Document part at its pages times `pdf_page_tokens`, and THE planner SHALL skip a model with no allowance for a part it holds (`no_image_allowance` or `no_document_allowance`). [D-60, D-105]
7. THE `models.yaml` register SHALL set `image_input_tokens` and `pdf_page_tokens` for every tier model, with the sources recorded in D-105. [MODEL-07, D-105]

### Requirement 6: Blob store

**User Story:** As Exhume, I want uploaded files stored behind one interface, so that local dev and production use the same code.

#### Acceptance Criteria

1. THE `createBlobStore(env)` function SHALL return a Blob store with `put(key, bytes, contentType)`, `get(key)` (bytes and content type, or `null`) and `delete(key)`. [DOS-03, Plan §6]
2. WHERE `BLOB_DRIVER` is `local` or unset, THE Blob store SHALL keep files under `BLOB_DIR` (default `.blobs/`), and SHALL refuse keys that would escape that folder. [DOS-03, SEC-02]
3. WHERE `BLOB_DRIVER` is `s3`, THE Blob store SHALL use `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` with path-style requests signed with AWS Signature Version 4 over plain `fetch`, and SHALL throw a configuration error naming a missing variable, never its value. [DOS-03, D-106]
4. THE S3 signer SHALL be pure and SHALL reproduce AWS's published signing-key example. [D-106]

### Requirement 7: Tool loop

**User Story:** As an AGT step author, I want the skeleton to run the model's tool calls for me, so that every call is answered, bounded and gated.

#### Acceptance Criteria

1. THE Provider response SHALL carry the model's Tool calls, and THE Message type SHALL carry assistant `tool_call` parts and user `tool_result` parts, which both adapters send in the vendor's native form. [MODEL-01, D-107]
2. WHEN `ctx.loop(req)` runs, THE Harness SHALL offer `ctx.tools.list()` (read again on every turn), run each Tool call through `ctx.tools.call`, append the calls and their results to the turn, and call the model again until a response has no Tool calls. [HAR-01, SEC-02, D-107]
3. THE Tool loop SHALL count each model turn after the first as one step against the task budget, and SHALL stop with `BudgetExceeded` (kind `steps`) when the step limit is reached. [HAR-05, D-107]
4. WHEN a Tool call names an unknown tool, a hidden tool, or fails validation or its run, THE Tool loop SHALL return an error Tool result for that call to the model, never skip it. [SEC-02, D-107]
5. WHERE a Tool declares `action` (`reversible`, `external`), THE Tool loop SHALL pass its Proposed action to `ctx.approve` before running it, and SHALL end the run `waiting` on a pending approval or return a refusal Tool result on `rejected` or `forbidden`. [HAR-08, SEC-06, D-107]
6. WHERE a Tool declares `taints: true`, THE Tool loop SHALL taint the task before the Tool's result enters the context, so privileged tools disappear from later turns. [SEC-02, D-108]
7. IF the loop stops with Tool calls not yet answered, THEN THE Harness SHALL record their IDs on the step's span as `ossuary.tool.unanswered` before raising the stop. [OPS-01, D-107]
8. THE Repo SHALL check with a property test that, for any sequence of model turns with any Tool calls (known, unknown, hidden, invalid or failing) and any step limit, every Tool call either has exactly one Tool result in the next request or is listed in `ossuary.tool.unanswered` of a stopped run (Property P3-4). [SEC-02, HAR-05, D-107]

### Requirement 8: Planner-executor (AGT)

**User Story:** As an AGT app author, I want plan, execute and a separate check, so that "done" means the final state was verified.

#### Acceptance Criteria

1. THE `plannerExecutor({ plan, execute, check, maxReplans? })` function SHALL build a `planner-executor` pattern whose plan step makes a plan, whose execute step runs the Tool loop, and whose check step is the judge entry in `routing.yaml`. [HAR-02, Plan §6]
2. WHEN execute finishes, THE Harness SHALL run check on the final state with the plan and execute steps' served models excluded, and SHALL replan with check's feedback while check fails and replans remain (default 1). [HAR-02, D-109]
3. THE `planner-executor` output SHALL hold the plan, the final state, the check's Verdict and `accepted`. [HAR-02]

### Requirement 9: Retrieval-answer (ANS)

**User Story:** As an ANS app author, I want answers grounded in my documents, with citations, and an honest "I don't know".

#### Acceptance Criteria

1. THE `retrievalIndex(db, appId)` function SHALL store documents in `bones.documents` and search them with Postgres full-text search, scoped to the Workspace, returning ranked passages with IDs and titles. [UX-04, DOS-03, D-110]
2. THE `retrievalAnswer({ answer, minRank? })` function SHALL build a `retrieval-answer` pattern whose answer step is offered a `search` Tool over the index through the Tool loop. [UX-04, D-110]
3. THE answer step's output SHALL follow `{ answer, citations: [{ id, title }] }`, and THE Harness SHALL drop any citation whose ID no search in the task returned. [UX-04, D-110]
4. IF no search in the task returned a passage at or above `minRank`, THEN THE Harness SHALL return `{ answer: "I don't know.", citations: [], escalated: true }` and write an Audit event `answer.escalated`. [UX-04, SEC-03, D-110]

### Requirement 10: Monitor (MON)

**User Story:** As a MON app author, I want events scored and escalated only above a threshold, so that the precision target is in code.

#### Acceptance Criteria

1. THE `monitor({ score, threshold, escalate })` function SHALL build a `pipeline` pattern that scores each event in the input list with the score step, compares each score with `threshold` in code, and passes only events at or above it to the escalate action step. [HAR-06, D-111]
2. THE monitor output SHALL list every event with its score and whether it was escalated. [OPS-01, D-111]

### Requirement 11: Realtime-split (CNV)

**User Story:** As Séance, I want a fast reply in the voice turn and slow planning in the background, so that the interviewer is quick and still thoughtful.

#### Acceptance Criteria

1. THE `realtimeSplit({ respond, plan })` function SHALL build a `realtime-split` pattern, and `defineApp` SHALL require `respond` on the small tier and `plan` on the mid tier in `routing.yaml`. [HAR-09, Plan §6]
2. WHEN a Turn arrives, THE Harness SHALL run respond with the transcript and the saved Next move, streaming its Deltas, and SHALL then enqueue a `plan` Job for the session. [HAR-09, D-112]
3. WHEN the `plan` Job runs, THE Harness SHALL run plan on the transcript and save its Next move in the session's task state, so the next Turn's respond reads it. [HAR-09, HAR-03, D-112]
4. THE `openAiCompatibleHandler(server)` function SHALL answer `POST /v1/chat/completions` with `stream: true` in the Chat Completions chunk format, ending with `data: [DONE]`. [HAR-09, Plan §6]
5. IF a request lacks the header `Authorization: Bearer <VOICE_LLM_SECRET>` (the form ElevenLabs sends a Custom LLM key in), or `VOICE_LLM_SECRET` is unset, THEN THE handler SHALL answer 401 without running a model. [SEC-02, D-113]
6. THE voice adapter `getSignedUrl({ agentId, env, fetch? })` SHALL fetch an ElevenLabs conversation signed URL with plain `fetch` and the `xi-api-key` header, and SHALL never import an ElevenLabs SDK. [D-18, D-113]

### Requirement 12: Defining apps for every archetype

**User Story:** As an app author, I want `defineApp` to accept any of the six archetypes, so that the code alone picks the pattern.

#### Acceptance Criteria

1. THE `defineApp` function SHALL accept the patterns for GEN, EXT, ANS, AGT, CNV and MON, and SHALL throw `ManifestError` when the pattern differs from the Policy's. [ARCH-02, Plan §5]
2. THE Skeleton SHALL keep one Test app per pattern under `packages/skeleton/test-apps/` (generate-evaluate, pipeline, planner-executor, retrieval-answer, monitor, realtime-split), each importing only the Public entry. [ARCH-02, D-114]
3. THE Repo SHALL run each Test app end to end on the Fake provider and PGlite in `pnpm verify`. [EVAL-06, D-114]

### Requirement 13: Task API and events

**User Story:** As a user in a browser, I want to start a task, watch it and stop it, so that every app has the same first screen.

#### Acceptance Criteria

1. THE Web runtime SHALL answer `POST /api/tasks` by validating the body against the app's input schema, creating a `queued` task in the caller's Workspace, enqueueing a `run` Job, and returning 202 with the task ID. [HAR-03, UX-01, D-116]
2. THE Web runtime SHALL answer `GET /api/tasks/:id` with the task's status, output, Refusal, stop, error, steps and spend, and 404 for a task outside the caller's Workspace. [UX-01, D-117]
3. THE Web runtime SHALL answer `GET /api/tasks/:id/events` with a `text/event-stream` of `status`, `step`, `delta` and `done` events, ending after a terminal or `waiting` status. [UX-01, D-103]
4. WHEN `POST /api/tasks/:id/stop` is called, THE Web runtime SHALL record the stop request, and THE Harness SHALL end the task `stopped` with stop kind `user` before its next step or model attempt. [UX-01, HAR-05]
5. THE Web runtime SHALL answer `POST /api/tasks/:id/feedback` by storing a rating and an optional note in `bones.feedback`. [UX-07, EVAL-10]

### Requirement 14: Approvals and undo over HTTP

**User Story:** As a user, I want to approve, reject or undo what the agent did, so that the A1 and A2 rules are real in the browser.

#### Acceptance Criteria

1. THE Web runtime SHALL answer `GET /api/approvals` with the caller's Workspace's pending Approval records, each with its summary, reversibility, externality and preview. [HAR-08, UX-02]
2. WHEN `POST /api/approvals/:id/approve` or `/reject` is called for a pending record in the caller's Workspace, THE Web runtime SHALL decide it as `workspace:<id>` and enqueue a `run` Job that resumes the task. [HAR-08, D-85]
3. WHEN `POST /api/tasks/:id/undo` is called for a completed task in the caller's Workspace, THE Web runtime SHALL run `undo` for each reversible action step that ran, newest first, write an Audit event `action.undone` for each, and set the task's status to `undone`. [UX-05, SEC-03, D-118]
4. IF the task ran an action with no `undo`, or is not `completed`, THEN undo SHALL answer 409 and change nothing. [UX-05]
5. THE UI kit's `ApprovalCard` and `ActionPreview` SHALL be wired to these routes in the CLI template's first screen. [UX-02, UX-05]

### Requirement 15: Job queue, worker and sweep

**User Story:** As the operator, I want background work to survive restarts, so that no task is lost to a fire-and-forget promise.

#### Acceptance Criteria

1. THE Database module SHALL add migration 0003 with `bones.jobs` (ID, app, Workspace, task, kind, payload, status, attempts, max attempts, run-after, lease, heartbeat, error, times), `bones.documents`, and the task columns `stop_requested`; 0000 to 0002 SHALL stay byte-for-byte unchanged. [DOS-03]
2. THE `claimJob` function SHALL claim the oldest due `queued` Job with `SELECT ... FOR UPDATE SKIP LOCKED`, set it `running` with a Lease, and add one to its attempts. [HAR-03, D-119]
3. WHILE a Worker runs a Job, it SHALL extend the Lease with a heartbeat at a third of the lease time, and SHALL set the Job `done` on success, back to `queued` with a delay on failure while attempts remain, or `failed` with the error class otherwise. [HAR-03, D-119]
4. WHEN the Sweep runs, THE Skeleton SHALL return each `running` Job whose Lease has expired to `queued` while attempts remain and set it `failed` otherwise, and SHALL enqueue a `run` Job for each `running` or `queued` task with no live Job, so that it resumes from its saved state. [HAR-03, D-119]
5. THE Skeleton SHALL start no background promise it doesn't await or track; the Worker's `stop()` SHALL wait for the Job in hand. [HAR-03, D-119]
6. THE Repo SHALL check with a property test that, for any mix of Job outcomes (success, failure, a worker crash that leaves a Lease to expire) and any order of claims, heartbeats and Sweeps, every claimed Job ends `done`, `failed` or `queued` for another attempt, and none stays `running` past its Lease after a Sweep (Property P3-5). [HAR-03, D-119]

### Requirement 16: Anonymous workspaces

**User Story:** As a judge in a fresh browser, I want my own workspace without signing up, and never to see someone else's.

#### Acceptance Criteria

1. WHEN a request to the Web runtime has no valid Workspace cookie, THE Web runtime SHALL create a Workspace ID and set `ossuary_ws=<id>.<HMAC-SHA256>` as `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when the request is HTTPS. [SEC-03, D-120]
2. THE Web runtime SHALL sign with `WORKSPACE_SECRET`; WHERE it is unset and the provider mode is `fake`, it SHALL use a per-process random secret and log once that cookies won't survive a restart. [SEC-03, D-120]
3. IF `WORKSPACE_SECRET` is unset in `live` mode, THEN the Web runtime SHALL answer 503 for every task route. [SEC-03, D-120]
4. THE Web runtime SHALL scope every task, event, approval, undo and feedback query to the cookie's Workspace. [SEC-03, D-120]
5. THE Repo SHALL check with a property test that, for any set of Workspaces and any interleaving of task creation, reads, event streams, approvals, decisions and undo through the Web runtime, no response to one Workspace names a task or approval of another (Property P3-6). [SEC-03, D-120]

### Requirement 17: Caps

**User Story:** As the operator, I want judges' traffic bounded, so that a busy day doesn't burn the budget.

#### Acceptance Criteria

1. THE product schema SHALL accept `limits.max_tasks_per_workspace_per_day` (default 50). [OPS-06, D-121]
2. IF a Workspace has created that many tasks in the current UTC day, THEN `POST /api/tasks` SHALL answer 429 naming the cap and create nothing. [OPS-06, D-121]
3. WHERE `DAILY_SPEND_CAP_USD` is set, THE Gateway SHALL reserve each attempt against the Global spend cap as well as the Workspace's cap, and SHALL refuse with `BudgetExceeded` (scope `global`) before any vendor call that would exceed it. [OPS-06, D-121]

### Requirement 18: Guard quality

**User Story:** As a parent asking about worked examples, I want the filter to let ordinary text through, so that safety doesn't break the app.

#### Acceptance Criteria

1. THE `filterOutput` function SHALL pass "Give the children explicit worked examples" and every text in the Benign corpus, and SHALL still match every prohibited case in its test set. [SEC-08, D-115]
2. THE Repo SHALL keep the Benign corpus in `packages/skeleton/src/guard/fixtures/benign.txt`, at least 60 lines across education, health, finance and parenting. [SEC-08, D-115]
3. THE Repo SHALL check with a property test that no Benign corpus line, and no line built by joining two of them, is blocked by `filterOutput` (Property P3-7). [SEC-08, D-115]
4. WHERE the Policy's risk tier is R2 or higher, THE Guard SHALL run the Guard classifier on Untrusted content in `quarantine` (adding its signals) and on a task's output after the regex pass (withholding flagged output as `prohibited_content`). [SEC-02, SEC-08, D-115]
5. THE Guard classifier SHALL use the built-in `guard` routing entry (small tier, effort low, thinking off, no tools) unless the app's `routing.yaml` defines `guard`, and SHALL fail closed: an unreadable verdict on output withholds it. [SEC-08, D-115]

### Requirement 19: Trace export

**User Story:** As the operator, I want traces in my own observability tool, without losing the dashboard.

#### Acceptance Criteria

1. WHERE `OTEL_EXPORTER_OTLP_ENDPOINT` is set, THE Harness SHALL also post each redacted span to `<endpoint>/v1/traces` in OTLP/HTTP JSON, with `OTEL_EXPORTER_OTLP_HEADERS` as headers. [OPS-01, OPS-02, D-122]
2. THE Harness SHALL keep writing spans to `bones.spans`, and an export failure SHALL be logged without attribute values and SHALL NOT fail the task. [OPS-01, D-122]

### Requirement 20: The CLI template's first screen

**User Story:** As someone raising a new app, I want a working screen on day one, so that I start from a product, not a blank page.

#### Acceptance Criteria

1. THE CLI SHALL generate, for GEN and EXT codes, `src/app/api/tasks/[[...path]]/route.ts`, `src/app/api/approvals/[[...path]]/route.ts` and a first screen that starts a task, streams its Deltas, shows progress, the verdict, approval or undo controls, a stop button and feedback, built from the UI kit. [UX-01 to UX-05, UX-07, D-123]
2. THE generated app SHALL mount the Web runtime through `server.handle`, with workspace, caps and the Worker started by the App server. [D-116, D-123]

### Requirement 21: Epitaph, the README's example

**User Story:** As a judge, I want one small app that shows the whole loop in a browser.

#### Acceptance Criteria

1. THE Epitaph example SHALL be raised again with the CLI and then edited by hand only in `src/domain/` and its prompts. [D-96, D-123]
2. WHEN a visitor types a topic in Epitaph, THE app SHALL stream the epitaph, show the evaluator's Verdict, ask for approval to keep it (A1), and accept feedback. [UX-01, UX-02, UX-07, D-123]
3. THE Epitaph app's domain code SHALL be about 20 lines of pattern and step code, shown in the README. [D-123]

### Requirement 22: The skeleton outside this monorepo

**User Story:** As an outside builder, I want to install the skeleton from a tarball, so that Ossuary isn't stuck in this repo.

#### Acceptance Criteria

1. THE Skeleton SHALL build to `dist/` with type declarations, and its packed `package.json` SHALL point `exports` (`.`, `./ui`, `./costumes.css`) at `dist/` through `publishConfig`, while workspace apps keep using the source. [ARCH-02, D-124]
2. THE `loadProduct(dir, opts?)` function SHALL find `models.yaml` from `opts.models`, `opts.modelsFile`, `OSSUARY_MODELS`, or the nearest folder at or above `dir` holding a `models.yaml`, and SHALL NOT need `pnpm-workspace.yaml`. [ARCH-02, D-124]
3. THE Pack test SHALL pack the skeleton with `pnpm pack`, install it into a temporary app outside the workspace, and run one fake task to `completed`. [ARCH-02, D-124]

### Requirement 23: Clarity for a judge

**User Story:** As a judge with five minutes, I want to see what the skeleton does and what the codes mean.

#### Acceptance Criteria

1. THE README SHALL show Epitaph's whole app in about 20 lines, explain in plain words what `EXT-A2-R2` means, and hold the bone-count table. [D-123]
2. THE `pnpm verify` command SHALL fail when the README's bone-count table differs from a fresh count. [D-125]
3. THE Repo SHALL hold `docs/glossary.md`, decoding the archetype, autonomy and risk codes and every framework rule ID the code cites. [D-125]
4. THE UI kit and the CLI template SHALL show no framework rule ID (such as `UX-03`) in user-facing text, and a test SHALL check it. [D-125]

### Requirement 24: Kiro evidence

**User Story:** As a judge reading `.kiro/`, I want proof that each hook works, and nothing temporary left behind.

#### Acceptance Criteria

1. THE Repo SHALL no longer hold the two temporary capture hooks or the `.agents/` folder, and `.gitignore` SHALL list `.agents/`. [D-20]
2. THE `docs/kiro-log.md` file SHALL record each of the five hooks (`bone-count`, `eval-on-save`, `guard-thresholds`, `no-vendor-sdk`, `record-on-stop`) firing once on purpose, with what triggered it and its output, including a blocked write to a `thresholds.yaml`. [D-05, D-20]
3. THE `docs/open-questions.md` file SHALL hold the exact `.kiro/settings/mcp.json` content that switches on Echo's, Exhume's and Séance's servers and a read-only Postgres MCP server on `DATABASE_URL`, and two Kiro powers worth installing, with reasons. [INT-01, D-20]
4. THE judge agent SHALL review every acceptance criterion of `01-skeleton-core`, `02-skeleton-complete` and this spec, and its findings SHALL be fixed or listed in `docs/kiro-log.md`. [Plan §10]

### Requirement 25: Verification

**User Story:** As the builder, I want one command that proves the skeleton still keeps its promises.

#### Acceptance Criteria

1. THE `pnpm verify` command SHALL run the boundary lint, the bone-count check, typecheck, ESLint, every unit and property test (P3-1 to P3-9 included), the Test apps, the Pack test and the sampled evals, and exit 0. [Plan §11, D-91]
2. Each property test SHALL run at least 100 cases and carry `// Feature: 03-skeleton-hardening, Property <id>: <text>`. [Plan §11]
3. THE Repo SHALL check with a property test that the Resize step never returns an image above 1,568 pixels on its long edge or 1,150,000 pixels in area, and never enlarges one (Property P3-8). [D-60, D-104]
4. THE Repo SHALL check with a property test that, for any Workspace and global caps and any sequence of concurrent reservations, the spend kept in either never exceeds its cap (Property P3-9). [OPS-06, D-121]

## Contradictions found and how they were resolved

1. **"A refusal returns a typed Refused result" against "no truncated or refused response is returned as success".** A result value would let a caller read it as success by mistake. Resolution: `Refused` and `Truncated` are typed errors thrown by the gateway, and the harness turns them into a `stopped` or `failed` task (D-101).
2. **Echo's caps.** The prompt names Echo's 200- and 300-token caps, and Epitaph copied the same 300-token caps. Both routing files are fixed (D-102).
3. **D-66 (a step may call only its own routing entry) against the guard classifier on the small tier.** Resolution: one built-in `guard` entry may be called from any step. It is skeleton-owned, tool-less and visible on the span (D-115).
4. **Plan Phase 4 and D-60 put image sending, the resize step and image allowances in Phase 4.** This prompt brings them forward, and the user's current instruction wins. D-60's Phase 4 note is updated. Full calibration with real counts stays a Phase 4 exit criterion (D-71).
5. **The 02 glossary lists tool results as Untrusted content, which would taint every tool loop after its first call and make AGT apps unusable.** Resolution: a Tool declares `taints: true` when its output comes from outside the app (web pages, uploads). Tools over the app's own data don't taint (D-108).
6. **MON is a "pipeline with thresholds" in plan §5, but the prompt lists `monitor` as a pattern.** Resolution: `monitor()` builds a `pipeline` pattern, so the Policy's pattern stays `pipeline` (D-111).
7. **Plan §6 and D-94 aim for about 2,500 skeleton lines, and this scope adds several modules.** Resolution: the target rises to about 4,500 lines. The bone count reports the real number (D-125).
8. **`product.md` puts accounts and login out of scope, while every task must be scoped to a visitor.** Resolution: anonymous signed-cookie Workspaces, with no accounts (D-120).
9. **The routing schema already requires `effort`, and making `thinking` required would break every test fixture.** Resolution: `thinking` defaults to `off` in the schema, and a repo test requires it explicitly in every app's `routing.yaml` (D-102).
10. **`docs/kiro-log.md` asks for three lines per phase, but this prompt asks for each hook's output.** Resolution: a separate "Hook evidence" section holds the outputs (D-20).
