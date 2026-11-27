# Design Document

Spec `03-skeleton-hardening`.

## Overview

The review at `421bf94` found the skeleton correct for two patterns and text-only, one-shot calls, but not yet able to carry Exhume or Séance. This spec closes those gaps without changing the skeleton's shape. As in Phases 1 and 2, every decision lives in a pure function that a property can test, wrapped in a thin I/O layer.

| Area | Files | Pure core | I/O shell | Requirements | Properties |
| --- | --- | --- | --- | --- | --- |
| Fake provider | `gateway/fake.ts` | outcome → response or events | none | 1 | (all) |
| Stop reasons | `gateway/stop.ts`, adapters, `gateway.ts` | `stopOf`, truncation and refusal moves | `attempt`, `call` | 2 | P3-1, P3-2 |
| Thinking | `manifest/schemas.ts`, `gateway/thinking.ts`, adapters | `thinkingFor(entry, price)` | adapters | 3 | none |
| Streaming | `gateway/gateway.ts`, adapters, `fake.ts` | the delta gate in `stream` | `stream` | 4 | P3-3 |
| Media | `gateway/media.ts`, `estimate.ts`, `plan.ts`, adapters | `fitWithin`, allowances | `prepareImage`, `pdfPart` | 5 | P3-8 |
| Blob | `blob/` | `sigv4`, key checks | local and S3 stores | 6 | none |
| Tool loop | `harness/tool-loop.ts`, `guard/tools.ts` | `answerCalls` | `ctx.loop` | 7 | P3-4 |
| Patterns | `harness/planner-executor.ts`, `retrieval.ts`, `monitor.ts`, `realtime.ts` | output shaping, threshold | pattern runners | 8 to 12 | none |
| Jobs | `runtime/jobs.ts` | `nextStatus` | `claimJob`, `createWorker`, `sweep` | 15 | P3-5 |
| Web runtime | `runtime/web.ts`, `runtime/workspace.ts`, `runtime/events.ts` | cookie sign and verify, route match | `server.handle` | 13, 14, 16, 17 | P3-6, P3-9 |
| Guard quality | `guard/filter.ts`, `guard/classifier.ts`, `guard/fixtures/benign.txt` | `filterOutput` | classifier call | 18 | P3-7 |
| OTLP | `trace/otlp.ts` | `toOtlp(spans)` | `otlpSink` | 19 | none |
| Template and Epitaph | `packages/create-ossuary/src/templates.ts`, `examples/epitaph` | `scaffold` | the generated screen | 20, 21 | none |
| Packaging | `packages/skeleton/{package.json,tsconfig.build.json}`, `manifest/load.ts`, `scripts/test/pack.test.ts` | `findModelsFile` | build and pack | 22 | none |
| Clarity | `README.md`, `docs/glossary.md`, `scripts/bone-count.ts` | table diff | `--check` | 23 | none |

## Gateway

### Provider contract

```ts
type StopReason = "end" | "max_tokens" | "refusal" | "tool_use";
interface ToolCall { id: string; name: string; input: unknown }
interface ProviderResponse {            // Phase 1 fields, plus:
  stop: StopReason;
  toolCalls: ToolCall[];
  refusalCategory?: string;
}
type StreamEvent = { type: "delta"; text: string } | { type: "done"; response: ProviderResponse };
interface Provider {
  readonly vendors: readonly string[];
  send(req: ProviderRequest): Promise<ProviderResponse>;
  stream(req: ProviderRequest): AsyncIterable<StreamEvent>;
}
interface ProviderRequest {             // Phase 1 fields, plus:
  thinking: "off" | "adaptive";
  thinkingOff?: string;                 // the vendor value, when thinking is "off" and the model supports it
  purpose?: "guard";
}
type Part =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: Uint8Array }
  | { type: "document"; mediaType: "application/pdf"; data: Uint8Array; pages: number }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; content: string; isError?: boolean };
```

`finishReason` stays on the response as the vendor's raw value for the span. `stop` is the gateway's reading of it (D-100):

| Vendor | Raw | `stop` |
| --- | --- | --- |
| Anthropic | `end_turn`, `stop_sequence`, `pause_turn` | `end` |
| Anthropic | `max_tokens`, `model_context_window_exceeded` | `max_tokens` |
| Anthropic | `refusal` (category from `stop_details.category`) | `refusal` |
| Anthropic | `tool_use` | `tool_use` |
| OpenAI | `completed` with no function call | `end` |
| OpenAI | `completed` with `function_call` items | `tool_use` |
| OpenAI | `incomplete` / `max_output_tokens` | `max_tokens` |
| OpenAI | a `refusal` content part, or `incomplete` / `content_filter` | `refusal` |
| OpenAI | any other `status` | thrown as `ProviderError("server")`, as before |

### One attempt, then the call

`attempt()` is unchanged up to the provider response. After settling cost:

1. `stop === "refusal"`: set `ossuary.refused` and `ossuary.refusal_category` on the span, then throw `Refused`. `run()` catches nothing but `ProviderError` and `JudgeConflictError`, so a refusal never reaches `nextMove` and never switches vendor (P3-2).
2. `stop === "max_tokens"`: `call()` doubles `maxOut` (cap 64,000) and makes one more attempt on the served model, with `ossuary.truncated_retry`. If the budget refuses the reservation, or the retry is truncated too, it throws `Truncated` (P3-1). The budget's refusal is a `BudgetExceeded`, which is caught and turned into `Truncated` so the message names the truncation. Task caps still hold, because nothing was sent.

### Thinking (D-102)

`thinkingFor(entry, price)` returns `{ mode, vendorOff?, maxTokens }`:

- `mode = entry.thinking === "off" && price.thinking_off ? "off" : "adaptive"`;
- `maxTokens = entry.max_output_tokens + (mode === "adaptive" ? entry.thinking_tokens : 0)`.

It runs per candidate, because a fallback can differ from its primary. Anthropic sends `thinking: { type: vendorOff }` or `{ type: "adaptive" }`, and always `output_config.effort`. OpenAI sends `reasoning.effort = vendorOff ("none")` or the step's effort.

`models.yaml` records `thinking_off` per model from the vendor docs checked on 2026-11-26 (sources in D-102). On Anthropic, the small-tier model accepts `disabled`, the mid-tier model accepts `between_tools` (no up-front thinking without tools), and the frontier models can't turn thinking off. On OpenAI, the small-tier fallback accepts reasoning effort `none`, and the mid and frontier fallbacks reject it. Model names stay in `models.yaml` and `docs/decisions.md` (MODEL-07).

### Streaming (D-103)

`stream(req)` shares `call()`'s set-up (routing check, taint check, assembly, planning), then runs this loop:

```text
for each move (same as call):
  sent = 0
  for await event of provider.stream(...):
    delta → sent++, yield delta, publish to the task channel
    done  → settle cost, check stop (refusal → Refused; max_tokens → Truncated, with no retry once text was shown)
  on ProviderError: if sent > 0 → GatewayError(log), no further move; else nextMove as call()
```

The vendor adapters stream through their SDKs (`messages.create({ stream: true })` and `responses.create({ stream: true })`). They read `content_block_delta`/`text_delta` and `message_delta` on Anthropic, and `response.output_text.delta` and `response.completed`/`response.incomplete` on OpenAI.

## Media (D-104, D-105)

- `prepareImage(bytes, mediaType)` uses `sharp` (prebuilt binaries, loaded on first use). It scales by `fitWithin(w, h)`, whose result fits 1,568 px on the long edge and 1,150,000 px in area and is never larger than the original. It re-encodes only when it scales, and keeps the media type for JPEG, PNG and WebP. GIF becomes PNG.
- `pdfPart(bytes)` uses `pdf-lib` to count pages (`ignoreEncryption: false`). An unreadable file throws `GatewayError`.
- The gateway runs `prepareImage` over every Image part in `call()` and `stream()`, before estimating.
- Allowances: Anthropic 1,568 tokens per image (the standard resolution tier) and 4,600 per PDF page (1,568 visual plus up to 3,000 text tokens). OpenAI 3,000 per image (2,500 patches × 1.2 at `detail: high`) and 6,000 per page (an image plus text, an estimate until calibrated). The fake register uses 1,600 and 4,600. All of these are recorded in D-105 and calibrated in Phase 4 (D-71).

## Blob (D-106)

```ts
interface BlobStore { put(key: string, bytes: Uint8Array, contentType: string): Promise<void>; get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>; delete(key: string): Promise<void> }
createBlobStore(env = process.env, opts?: { fetch?: typeof fetch }): BlobStore
```

Keys match `^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}$`, with no `..` segment. The local store writes `<dir>/<key>` with its content type in a sidecar `<key>.type` file. The S3 store signs path-style requests (`<endpoint>/<bucket>/<key>`) with `sigv4(...)`, a pure function from method, URL, headers, payload hash, time and credentials to the `Authorization` header. A test checks it against AWS's documented signing-key example.

## Tools and patterns

### Tool loop (D-107, D-108)

```ts
interface ToolDef<I, O> { name; description; input; privileged; run; taints?: boolean; action?: { reversible: boolean; external?: boolean; summary?(input: I): string } }
interface RunContext { /* 02 fields */ loop(req: CallRequest & { maxTurns?: number }): Promise<LoopResult>; emit(event: TaskEvent): void }
interface LoopResult { text: string; turns: number; calls: { id: string; name: string; ok: boolean }[]; model: string }
```

Each turn calls the gateway with `tools: ctx.tools.list()`. For each Tool call, `answerCalls` runs it in order and produces exactly one `tool_result`, with `isError` for an unknown, hidden or invalid tool, a refused action, or a thrown run. An approval that is `pending` throws `ApprovalPending`, which ends the task `waiting`. The next run replays from the step's start, and the decided approval is found by its ID. A tainting Tool calls `ctx.taint("tool:<name>")` before its result is appended. Each turn after the first calls the budget's `startStep()`. A refusal there records the unanswered IDs, if any, on the span and rethrows.

### Pattern runners

| Pattern | Builder | Saved step keys | Output |
| --- | --- | --- | --- |
| planner-executor | `plannerExecutor({ plan, execute, check, maxReplans = 1 })` | `plan#r`, `execute#r`, `check#r` | `{ plan, state, verdict, accepted, rounds }` |
| retrieval-answer | `retrievalAnswer({ answer, minRank = 0.01 })` | `answer` | `{ answer, citations, escalated }` |
| monitor | `monitor({ score, threshold, escalate })` → `pipeline` | `0:score`, `1:threshold`, `2:escalate` | `{ events: [{ event, score, escalated }] }` |
| realtime-split | `realtimeSplit({ respond, plan })` | per turn: `respond#n`, `plan#n`; `state.move` | per turn: streamed text |

`check` in planner-executor runs with the served models of that round's plan and execute steps excluded, like `evaluate` (HAR-02). `defineApp` requires its routing entry to be the one `role: judge` entry.

Retrieval: `bones.documents (id, app_id, workspace_id, title, body, tsv generated always as to_tsvector('english', title || ' ' || body) stored)` with a GIN index. `search(query)` runs `websearch_to_tsquery` and `ts_rank_cd`, takes the top 5, and records every ID and the best rank in the step's scratch state. After the answer step, the runner keeps only citations whose IDs were returned, and escalates if the best rank is below `minRank`.

Realtime-split: a session is one task, with `pattern: "realtime-split"`. `runTurn(app, { db, gateway, taskId, transcript })` returns an async iterable of text. It runs respond through `ctx.gateway.stream` with the saved `state.move`, saves the turn, and enqueues a `plan` Job with the turn number. The Job handler runs `plan` and writes `state.move`. `TaskState` gains optional `move`, `turn` and `scratch`.

### OpenAI-compatible handler and voice (D-113)

`openAiCompatibleHandler(server)` returns `(req) => Response`. It checks `Authorization: Bearer <VOICE_LLM_SECRET>` with a timing-safe compare (ElevenLabs sends a Custom LLM key this way, as the Phase 0 spike recorded), reads `{ messages, user }` (where `user` is the session's task ID, created on first use), and streams `chat.completion.chunk` objects (`choices[0].delta.content`), a final chunk with `finish_reason: "stop"`, then `[DONE]`.

`getSignedUrl({ agentId, env, fetch })` calls `GET https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=<id>` with `xi-api-key: ELEVENLABS_API_KEY` and returns `signed_url`.

## Runtime

### Jobs (D-119)

```sql
bones.jobs (id text pk, app_id, workspace_id, task_id, kind, payload jsonb, status queued|running|done|failed,
            attempts int, max_attempts int default 3, run_after timestamptz, lease_until timestamptz,
            heartbeat_at timestamptz, error text, created_at, updated_at)
index (app_id, status, run_after)
```

`claimJob(db, appId, leaseMs)`:

```sql
update bones.jobs set status='running', attempts=attempts+1, lease_until=now()+lease, heartbeat_at=now(), updated_at=now()
where id = (select id from bones.jobs where app_id=$1 and status='queued' and run_after<=now()
            order by run_after, created_at for update skip locked limit 1)
returning *
```

`finishJob(db, job, outcome)` writes `done`, `queued` (`run_after = now() + 2^attempts s`) or `failed`. It uses `nextStatus(attempts, max, outcome)`, a pure function, and `where status='running' and id=$id`, so a swept job can't be finished twice. `createWorker({ db, appId, handlers, leaseMs = 30_000, pollMs = 500 })` returns `{ start(), stop(), tick() }`. `tick()` claims, runs and finishes one job under a heartbeat timer and is the unit the property drives. `stop()` awaits the current tick. `sweep(db, appId)` requeues or fails expired leases, and enqueues `run` for orphaned `queued` and `running` tasks.

### Web runtime (D-116 to D-118, D-120, D-121)

`createAppServer` gains `handle(req: Request): Promise<Response>`, with the worker started on first use and `close()` to stop it. Routes:

| Method and path | Result |
| --- | --- |
| `POST /api/tasks` | 202 `{ id }`, 400 on schema failure, 429 at the daily task cap |
| `GET /api/tasks/:id` | 200 task view, 404 |
| `GET /api/tasks/:id/events` | SSE: `status`, `step`, `delta`, `done` |
| `POST /api/tasks/:id/stop` | 202 |
| `POST /api/tasks/:id/undo` | 200, 404, 409 |
| `POST /api/tasks/:id/feedback` | 201 |
| `GET /api/approvals` | 200 `{ approvals }` |
| `POST /api/approvals/:id/approve`, `/reject` | 200, 404, 409 |

The workspace cookie is `ossuary_ws=<id>.<base64url hmac-sha256(secret, id)>`, where `id` is 16 random bytes in base64url. It is verified with `timingSafeEqual`. Every query names `workspace_id = $ws`.

Events come from an in-process channel per task (`runtime/events.ts`), fed by `ctx.emit` and the gateway's stream. The SSE handler also polls the task row every 500 ms, so status reaches the browser even when the job ran in another process.

Caps: `limits.max_tasks_per_workspace_per_day` is counted from `bones.tasks.created_at` in the current UTC day. `DAILY_SPEND_CAP_USD` uses the spend store with workspace key `*` (`global`), reserved after the workspace's own cap and released with it.

### Stop requests

`bones.tasks.stop_requested` is read before each step and before each gateway attempt, through the `ChargeBudget.remainingMs` path (`StopRequested` extends `BudgetExceeded` with kind `user`), and ends the task `stopped`.

## Guard (D-115)

- `filterOutput` keeps its categories. The `csam` rule now needs a sexual term that is unambiguous, not `explicit` or `intimate` on their own. Those two count only when another sexual term is also within the window.
- `guard/fixtures/benign.txt` holds the Benign corpus. The prohibited cases live in `guard.test.ts`.
- `classify(ctx-ish, text, kind)` calls the gateway with `purpose: "guard"`, the built-in `guard` entry and schema `{ flagged: boolean, categories: string[], signals: string[] }`. Quarantine (R2+) merges `signals`. `finish()` (R2+) withholds flagged output as `prohibited_content` with category `classifier`. A schema failure on output withholds it (fail closed). A failure on injection screening adds the signal `classifier_unavailable`.

## Trace export (D-122)

`otlpSink(endpoint, headers, fetch)` buffers a task's spans and posts them when the root ends: `resourceSpans[0].resource.attributes` holds `service.name = <app id>`, with one `scopeSpans` entry for scope `ossuary`. Attribute values are strings, ints, doubles or bools; arrays and objects are sent as JSON strings. `withTrace` writes to a tee of the database sink and the OTLP sink when the variable is set.

## Packaging (D-124)

- `tsconfig.build.json`: `noEmit: false`, `declaration: true`, `rewriteRelativeImportExtensions: true`, `outDir: dist`, `rootDir: src`, excluding tests. A `build` script runs `tsc -p tsconfig.build.json` and copies `db/migrations/`, `ui/costumes.css` and `gateway/fixtures/`.
- `publishConfig.exports` points at `dist/*.js` with `types`. Workspace apps keep `src`.
- `loadProduct` replaces `findRepoRoot` with `findModelsFile(dir)`. `scripts/test/pack.test.ts` runs `pnpm --filter @ossuary/skeleton build`, then `pnpm pack`. It writes a temp app in `os.tmpdir()` (a package.json naming the tarball and its runtime dependencies), installs with `pnpm install --offline` (no network), and runs `node run.mjs`, which defines a one-step pipeline app with a fake provider on `pglite://memory`.

## Correctness properties

| ID | Statement | File |
| --- | --- | --- |
| P3-1 | No `max_tokens` or `refusal` response is returned as a result | `gateway/stop.property.test.ts` |
| P3-2 | A refusal never leads to an attempt on another vendor | same |
| P3-3 | Fallback and retry happen only before the first streamed Delta | `gateway/stream.property.test.ts` |
| P3-4 | No Tool call is dropped | `harness/tool-loop.property.test.ts` |
| P3-5 | Every claimed Job ends `done`, `failed` or resumable | `runtime/jobs.property.test.ts` |
| P3-6 | A Workspace never sees another Workspace's tasks or approvals | `runtime/workspace.property.test.ts` |
| P3-7 | The Benign corpus is never blocked | `guard/benign.property.test.ts` |
| P3-8 | The Resize step fits the standard resolution and never enlarges | `gateway/media.property.test.ts` |
| P3-9 | Workspace and global spend never exceed their caps | `gateway/spend.property.test.ts` |
| P3-10 | Redaction never changes a UUID or a hex ID (D-160) | `trace/redact.property.test.ts` |

## Error handling

New classes in `errors.ts`, exported from the Public entry: `Truncated`, `Refused`, `StopRequested` (a `BudgetExceeded` with kind `user`), `BlobError` and `JobError`. The harness maps them onto `stopped` (`Refused` → Refusal `model_refused`; `StopRequested` → stop `user`) or `failed` (`Truncated`).

## Testing strategy

Unit tests sit beside each file. Every property runs at least 100 cases. Test apps run in `packages/skeleton/src/test-apps.test.ts` over `packages/skeleton/test-apps/*`. The Pack test runs in `scripts/test/pack.test.ts`, because it needs the repo layout. All tests use the Fake provider and PGlite.
