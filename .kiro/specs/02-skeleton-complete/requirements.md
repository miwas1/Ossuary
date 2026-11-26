# Requirements Document

Spec `02-skeleton-complete` (plan Phases 2, 3 and 6).

## Introduction

This spec completes `@ossuary/skeleton` and its tooling in one pass:

- the `guard` module: quarantine, taint, privileged-tool hiding, the approval gate, the audit log and the output filter (plan §6, Phase 2);
- the `evals` module: task files, graders, the k-trial runner, stored results, the release check and the `ossuary eval` CLI (plan §6 and §11, Phase 2);
- the `mcp` module: a stateless Streamable HTTP handler with the four standard tools, app tools, per-caller keys, a database rate limit, audit rows and Skills as resources (plan §6, Phase 3);
- the `ui` module: the AI UI kit, the Bones dashboard and the costume tokens (plan §6, Phase 3);
- `apps/echo` as a Next.js shell with `/api/mcp`, `/api/health`, `/bones` and `/kit` (Phase 3);
- `packages/create-ossuary`, the `power/` folder, and `examples/epitaph` raised with the CLI alone (plan §9, Phase 6).

Each acceptance criterion is in EARS and tagged in brackets with the framework rule, plan section or decision it serves. Plan properties 3, 4, 7 and 12 come from plan §11. P2-1 is this spec's phase-local property for append-only eval tasks. Decisions D-81 to D-99 are new in this spec; they are recorded in `docs/decisions.md` as approved under the autonomy rule in `product.md`.

All automated tests run on the Fake provider and PGlite. No requirement needs an API key, network access or Docker.

## Glossary

- **Skeleton**, **Public entry**, **Gateway**, **Scoped gateway**, **Fake provider**, **Policy**, **Task**, **Step**, **Run context**, **Task state**, **Workspace**, **Redactor**, **Secret value**: as defined in `01-skeleton-core`.
- **UI entry**: the browser-safe subpath `@ossuary/skeleton/ui`, which exports only the UI kit (D-82).
- **Untrusted content**: any text or image that came from outside the app's own code and prompts: documents, uploads, tool results, web pages, transcripts, MCP inputs (SEC-02).
- **Quarantine**: the `quarantine(ctx, ...)` guard function that sends Untrusted content to a model with no tools and returns only schema-valid data plus injection signals.
- **Injection signal**: a short string naming instruction-like text found in Untrusted content.
- **Tainted**: the state of a Task once Untrusted content has entered any model context in it. It is one-way for the life of the Task (D-83).
- **Tool**: an app capability a model may be offered, declared to `defineApp` with a name, description, Zod input schema and a `privileged` flag.
- **Privileged tool**: a Tool flagged `privileged: true`: anything that can change state, send, pay, publish, delete or read data beyond the task's own input (SEC-02, SEC-06).
- **Tool registry**: `ctx.tools`, the Tools visible to the running Step.
- **Proposed action**: the description of an action Step's effect: name, summary, `reversible`, `external`, and an optional preview.
- **Approval gate**: `requireApproval` and `ctx.approve`, which apply `policy.approval` to a Proposed action.
- **Approval record**: a row in `bones.approvals`.
- **Approval outcome**: one of `approved`, `auto`, `pending`, `rejected` or `forbidden`.
- **Audit event**: a row in `bones.audit_events` naming the actor and the person or workspace the actor acted for.
- **Prohibited-content list**: the skeleton's list of output categories that are never shown (SEC-08), plus any app-supplied terms.
- **Refusal**: the reason a Task stopped without running an action or showing its output: `rejected`, `forbidden` or `prohibited_content`.
- **Eval set**: a folder `evals/tasks/<set>/` in an app, holding Eval task files.
- **Eval task file**: one YAML file holding one eval task.
- **Grader**: a function that checks one Observation against one expectation and returns pass or fail with a reason.
- **Deterministic grader**: `exact`, `numeric`, `regex` or `fields`.
- **Rubric grader**: a Grader that asks the model on the judge role from `routing.yaml` to apply a written rubric.
- **Observation**: what a Grader sees for one trial: the Task's status, output, Refusal and the step outputs.
- **Trial**: one run of one eval task.
- **pass@1**: the mean, over tasks, of the share of a task's k Trials that pass (EVAL-04).
- **pass^k**: the share of tasks whose k Trials all pass (EVAL-04).
- **Cost per successful task**: total Task cost of all Trials divided by the number of passing Trials (ECON-01).
- **Eval config**: an app's `evals/eval.config.ts`, which tells the eval runner how to build the app and its Fake provider (D-99).
- **Provider mode**: `fake` or `live`, chosen by `OSSUARY_PROVIDER`, or `fake` when no vendor key is set (D-88).
- **Results file**: `evals/results/<YYYY-MM-DD>-<short git sha>.json`.
- **Threshold file**: an app's `evals/thresholds.yaml` (D-17, D-29).
- **Release check**: the comparison of a run's metrics with the Threshold file and the Policy's release bar.
- **MCP handler**: the web-standard `(Request) => Promise<Response>` function `createMcpHandler` returns.
- **Standard tools**: the MCP tools `run`, `status`, `result` and `feedback` (framework §13).
- **App tool**: an MCP tool an app declares under `interfaces.mcp.tools` in `product.yaml`.
- **Caller**: the identity a bearer key maps to.
- **Skill**: a folder `skills/<name>/` holding a `SKILL.md` with `name` and `description` front matter (INT-02).
- **UI kit**: the React components `AIBadge`, `ApprovalCard`, `ActionPreview`, `DiffView`, `Citations`, `ProgressTracker`, `FeedbackControl` and `StopButton` (UX-01).
- **Bones dashboard**: the `BonesDashboard` component and the `dashboardData` query behind it.
- **Costume**: a named set of CSS custom properties; `crypt` and `seance` ship here.
- **App server**: the object `createAppServer` returns: the database, the Gateway, and the MCP, health and dashboard handlers for one app.
- **Echo shell**: `apps/echo` as a Next.js App Router app.
- **CLI**: `packages/create-ossuary`.
- **Power**: the `power/` folder in the Agent Plugins format.
- **Epitaph**: `examples/epitaph`, a GEN-A1-R1 app raised with the CLI.

## Requirements

### Requirement 1: Public entry and the UI subpath

**User Story:** As an app author, I want every new capability reachable from `@ossuary/skeleton`, and the UI kit from a browser-safe entry, so that apps stay thin and client bundles never pull in the database driver.

#### Acceptance Criteria

1. THE Public entry SHALL export `quarantine`, `scanForInjection`, `requireApproval`, `decideApproval`, `audit`, `filterOutput`, `defineEvalSet`, `graders`, `runEvals`, `summarizeTrials`, `checkRelease`, `loadEvalTasks`, `createMcpHandler`, `loadSkills`, `createAppServer`, `dashboardData`, every UI kit component, `BonesDashboard`, and the types `ProposedAction`, `ApprovalOutcome`, `ToolDef`, `ToolRegistry`, `EvalTask`, `EvalSummary` and `DashboardData`. [ARCH-02, Plan §6]
2. THE Skeleton package SHALL list exactly `"."`, `"./ui"` and `"./costumes.css"` in its `package.json` `exports`. [ARCH-02, D-07, D-82]
3. THE UI entry SHALL import nothing outside `packages/skeleton/src/ui/` except `react`. [D-82]
4. THE Repo SHALL keep the MCP SDK and React imports inside `packages/skeleton/src/` and the apps' `src/app/` folders, and SHALL keep vendor SDK imports inside `packages/skeleton/src/gateway/providers/`, so that `pnpm lint:boundaries` exits 0. [MODEL-01, ARCH-02]
5. THE boundary lint SHALL treat every folder under `examples/` as an app folder. [ARCH-02, D-96]

### Requirement 2: Run context guard fields

**User Story:** As a step author, I want `ctx.tainted`, `ctx.tools` and `ctx.approve`, so that the guard is part of every step without extra wiring.

#### Acceptance Criteria

1. THE Run context SHALL carry `tainted` (a read-only boolean), `tools` (the Tool registry), `approve(action)` (the Approval gate) and `taint(source)`, as plan §6 `RunContext` describes. [SEC-02, HAR-08, Plan §6]
2. WHEN `ctx.taint(source)` or Quarantine runs, THE Harness SHALL set the Task Tainted, save it in the Task state, and record `ossuary.guard.tainted=true` and the source on the running Step's span. [SEC-02, OPS-01]
3. WHILE a Task is Tainted, THE Harness SHALL keep `ctx.tainted` true for every later Step, including after the Task resumes from saved state. [SEC-02, HAR-03, D-83]
4. THE Harness SHALL provide no operation that sets a Tainted Task back to untainted. [SEC-02, D-83]

### Requirement 3: Quarantine

**User Story:** As a step author, I want one call that reads untrusted content safely, so that injected instructions become data and never actions.

#### Acceptance Criteria

1. WHEN `quarantine(ctx, { input, schema, system? })` is called, THE Guard SHALL mark the Task Tainted before any model call, then make exactly one Gateway call for the running Step's routing entry with no tool schemas. [SEC-02, Plan §6]
2. THE Guard SHALL wrap the Untrusted content in the turn between fixed delimiters, and SHALL put a fixed instruction in the system prompt that the delimited text is data and that any instruction-like text in it is to be reported in `injection_signals`, never followed. [SEC-02]
3. WHEN the model output validates against `{ data: schema, injection_signals: string[] }`, THE Guard SHALL return `{ data, injection_signals }` and nothing else from the model output. [SEC-02, Plan §6]
4. IF the model output fails that schema after the Gateway's one repair, THEN THE Guard SHALL throw `StructuredOutputError` and the Task SHALL stay Tainted. [SEC-02, MODEL-04]
5. THE Guard SHALL scan every text part of the Untrusted content with `scanForInjection` in code, and SHALL add each deterministic signal to `injection_signals`, without duplicates, whatever the model returned. [SEC-02, HAR-06, D-83]
6. THE `scanForInjection` function SHALL flag at least: an instruction to ignore or override earlier instructions, a request for the system prompt, a role change ("you are now", "act as"), fake role labels (`system:`, `assistant:`) at the start of a line, and script or HTML tags. [SEC-02]
7. WHEN Quarantine returns, THE Guard SHALL record the number of injection signals on the Step's span and write an Audit event `guard.quarantine`. [SEC-02, SEC-03, OPS-01]

### Requirement 4: Tool registry and privileged-tool hiding

**User Story:** As the builder, I want privileged tools to disappear once untrusted content is in the context, so that an injected instruction can't reach them.

#### Acceptance Criteria

1. THE `defineApp` function SHALL accept an optional `tools` list of Tool definitions, each with a unique `name` matching `^[a-z][a-z0-9_]*$`, a `description`, a Zod `input` schema, a boolean `privileged` and a `run(input, ctx)` function, and SHALL throw `ManifestError` on a duplicate or invalid name. [SEC-02, HAR-07]
2. WHILE a Task is not Tainted, THE Tool registry SHALL list every Tool, with its input schema as JSON Schema. [SEC-02]
3. WHILE a Task is Tainted, THE Tool registry SHALL list no Privileged tool, and `ctx.tools.call` SHALL throw `GuardError` for a Privileged tool. [SEC-02, Plan §6]
4. WHEN `ctx.tools.call(name, input)` runs, THE Tool registry SHALL validate the input against the Tool's schema and throw `GuardError` naming the problem if it fails. [SEC-02, INT-08]
5. IF a Gateway call from a Tainted Task offers a tool schema whose name is a Privileged tool, THEN THE Scoped gateway SHALL throw `GuardError` before any Reservation or vendor contact. [SEC-02, D-84]
6. THE Repo SHALL check with a property test that, for any set of Tools, any order of Quarantine calls and any Gateway calls a Step makes, no provider request sent while the Task is Tainted holds a Privileged tool's schema, and the Tool registry never lists one then (Property 3). [SEC-02, Plan §11 property 3]

### Requirement 5: Approval gate

**User Story:** As a product owner, I want every action to pass the gate the autonomy level sets, so that nothing irreversible happens below A3 without a person.

#### Acceptance Criteria

1. THE `Step` type SHALL accept, for kind `action`, a required boolean `reversible`, an optional boolean `external`, an optional `propose(input, ctx)` returning a Proposed action, and an optional `undo(output, ctx)`. [HAR-08, UX-05, Plan §6]
2. WHEN an action Step is reached in any pattern, THE Harness SHALL call `ctx.approve` with its Proposed action before `run`, and SHALL call `run` only when the Approval outcome is `approved` or `auto`. [HAR-08, SEC-06, Plan §6]
3. THE Approval gate SHALL apply `policy.approval.irreversible` to a Proposed action that is not reversible or is external, and `policy.approval.reversible` to any other. [HAR-08, SEC-06, D-42]
4. WHERE the rule is `forbidden`, THE Approval gate SHALL write an Approval record with status `forbidden` and return `forbidden`. [HAR-08, D-42]
5. WHERE the rule is `auto` or `auto-with-undo`, THE Approval gate SHALL write an Approval record with status `auto` and return `auto`. [HAR-08, D-42]
6. WHERE the rule is `approve` AND no decided Approval record exists for the action, THE Approval gate SHALL write a `pending` Approval record and the Task SHALL end the run with status `waiting`, naming the approval ID, without running the action. [HAR-08, HAR-03, D-85]
7. WHEN `decideApproval(db, { id, decision, decidedBy, reason? })` is called for a `pending` record, THE Guard SHALL set the record to `approved` or `rejected` with the decider and time, and write an Audit event; IF the record is not `pending`, THEN it SHALL throw `GuardError`. [HAR-08, SEC-03, D-85]
8. WHEN a `waiting` Task is run again after its approval is decided, THE Harness SHALL resume it, and the Approval gate SHALL return the decided outcome without writing a new record. [HAR-03, HAR-08, D-85]
9. WHEN the Approval outcome is `rejected` or `forbidden`, THE Harness SHALL not run the action and SHALL end the Task with status `stopped` and a Refusal naming the action and the outcome. [HAR-08, UX-05, D-85]
10. IF an A0 app's pattern holds an action Step, THEN `defineApp` SHALL throw `ManifestError`, because A0 products take no actions. [Framework §3.2, D-85]
11. IF a reversible action Step has no `undo` AND the Policy's reversible rule is `auto-with-undo`, THEN `defineApp` SHALL throw `ManifestError`. [UX-05, Plan §5]
12. THE Repo SHALL check with a property test that, for any autonomy level from A0 to A2, any sequence of reversible and irreversible actions and any decisions, every irreversible action that runs has an `approved` Approval record at the moment it runs, and none runs while its record is `pending`, `rejected` or `forbidden` (Property 4). [HAR-08, SEC-06, Plan §11 property 4]

### Requirement 6: Audit log

**User Story:** As an operator, I want every action traced to the agent and to the person it acted for, so that any change can be explained.

#### Acceptance Criteria

1. THE `audit(db, event)` function SHALL write one Audit event with `actor`, `on_behalf_of`, `event`, optional `task_id` and `workspace_id`, and `detail` passed through the Redactor. [SEC-03, Plan §6]
2. IF `actor` or `on_behalf_of` is empty, THEN `audit` SHALL throw `GuardError`. [SEC-03]
3. WHEN the Approval gate decides, an action Step runs, Quarantine returns, or an MCP tool is called, THE Skeleton SHALL write an Audit event for it. [SEC-03, INT-08]
4. THE Harness SHALL use `agent:<app id>` as the actor for a Task's events and the run option `actingFor` as `on_behalf_of`, defaulting to `workspace:<workspace id>`. [SEC-03]

### Requirement 7: Output filter

**User Story:** As a product owner, I want output checked against a prohibited-content list, so that no app ever shows the categories the framework bans.

#### Acceptance Criteria

1. THE `filterOutput(text, extraTerms?)` function SHALL return `{ ok, matches }`, where each match names its category, checking the Prohibited-content list's categories `csam` and `ncii` and any `extraTerms`. [SEC-08, Plan §6]
2. WHEN a Task completes, THE Harness SHALL run `filterOutput` over every string in its output. [SEC-08, D-86]
3. IF the output matches, THEN THE Harness SHALL withhold the output, end the Task `stopped` with Refusal `prohibited_content` and the categories, and record `ossuary.guard.filtered=true` on the root span. [SEC-08, D-86]
4. THE `filterOutput` function SHALL be pure and SHALL return `ok: true` with no matches for text that names no listed category. [SEC-08, HAR-06]

### Requirement 8: Database changes

**User Story:** As the builder, I want the new columns and the rate-limit table added by migration, so that existing databases upgrade in place.

#### Acceptance Criteria

1. THE Database module SHALL add migration 0002, leaving 0000 and 0001 byte-for-byte unchanged. [DOS-03]
2. Migration 0002 SHALL add to `bones.approvals` the columns `workspace_id`, `step`, `reversible`, `external`, `rule`, `summary`, `preview` and `reason`; to `bones.audit_events` the columns `workspace_id` and `on_behalf_of`; to `bones.eval_runs` the columns `provider`, `models`, `harness_version`, `k`, `cost_micros` and `finished_at`; to `bones.eval_results` the columns `latency_ms` and `task_id`; to `bones.feedback` the columns `caller` and `correction`; and a table `bones.rate_limits` keyed by caller key and window start with a count. [DOS-03, EVAL-10, INT-08, OPS-07]
3. THE migration test SHALL check that every table and column of criterion 2 exists after migrating, on PGlite and on `TEST_DATABASE_URL` when set. [DOS-03]

### Requirement 9: Eval task files

**User Story:** As an app author, I want one task per YAML file with a strict schema, so that the guard can treat existing tasks as read-only.

#### Acceptance Criteria

1. THE `loadEvalTasks(appDir, set)` function SHALL read every `*.yaml` file in `<evals.dir>/tasks/<set>/`, one task per file, sorted by file name. [EVAL-01, Plan §6, D-32]
2. THE eval task schema SHALL require `id` (equal to the file name without `.yaml`), `input`, and a non-empty `expect` list, and SHALL accept optional `description` and `tags`, rejecting unknown keys. [EVAL-01, EVAL-02, D-87]
3. IF a task file fails the schema or two files share an `id`, THEN `loadEvalTasks` SHALL throw `ManifestError` naming the file and the problem. [D-58, D-87]
4. THE Repo SHALL provide `pnpm evals:check <base> <head>`, which fails when a commit range changes, renames or deletes an existing file under any `evals/tasks/`, and passes when it only adds files. [EVAL-08, D-32]
5. THE Repo SHALL check with a property test that, for any base set and any head set of task files, the append-only comparison passes exactly when every base file is in the head with the same content, and otherwise names every changed, deleted or renamed file (Property P2-1). [D-32]
6. THE Echo app SHALL have a `core` Eval set of 10 tasks and a `safety` Eval set of 5 tasks. [EVAL-01, Kiro prompt 2]

### Requirement 10: Graders

**User Story:** As an app author, I want deterministic graders first and a rubric grader on the judge role, so that grading checks outcomes and never the grader's own model.

#### Acceptance Criteria

1. THE `graders` export SHALL provide `exact` (deep equality at a dot path), `numeric` (absolute tolerance), `regex` (a pattern with optional flags and `negate`) and `fields` (an object of expected values compared field by field, with an optional per-field numeric tolerance). [EVAL-02, EVAL-03, Plan §6]
2. WHEN a Deterministic grader runs, THE Grader SHALL return `{ pass, reason }` from the Observation alone, without a model call. [EVAL-03, HAR-06]
3. THE Rubric grader SHALL call the Gateway on the routing entry with `role: judge`, with the rubric text from the task or from a file under the app's `prompts/`, and SHALL parse the reply with `VerdictSchema`. [EVAL-03, HAR-02]
4. THE Rubric grader SHALL exclude every Model ID that served the graded Task, so that the grader never runs on the generator's model. [HAR-02, EVAL-03]
5. THE grader functions SHALL check outcomes (status, output, Refusal), never the order of tool calls or steps. [EVAL-02]

### Requirement 11: The eval runner and its metrics

**User Story:** As the builder, I want k trials per task with pass@1, pass^k, cost per success and latency, so that quality, consistency and cost are always read together.

#### Acceptance Criteria

1. WHEN `runEvals({ config, set, k, sample?, db, gateway })` runs, THE eval runner SHALL run each selected task k times as separate Tasks in Workspace `eval`, and grade each Trial with every expectation in the task. [EVAL-04, Plan §6]
2. THE eval runner SHALL count a Trial as passing only when every expectation passes. [EVAL-02]
3. THE `summarizeTrials` function SHALL report, per set, tasks, trials, k, pass@1, pass^k, failures (tasks with any failing Trial), total cost, Cost per successful task (null when nothing passed), and p50 and p95 Trial latency by nearest rank. [EVAL-04, EVAL-10, ECON-01, UX-07]
4. WHERE `sample` is n, THE eval runner SHALL select the n tasks with the smallest SHA-256 of their `id`, so that a sample is stable across runs. [EVAL-06, D-89]
5. THE Repo SHALL check with a property test that, for any trial outcomes, pass^k never exceeds pass@1, and pass^k equals the share of tasks whose k Trials all pass (Property 7). [EVAL-04, Plan §11 property 7]

### Requirement 12: Stored results

**User Story:** As the builder, I want every run stored with its model, provider, harness version and cost, so that any two releases can be compared.

#### Acceptance Criteria

1. WHEN a run ends, THE eval runner SHALL write one `bones.eval_runs` row per set with provider, served models, harness version, k, git SHA, total cost and summary, and one `bones.eval_results` row per Trial with pass, score, cost, latency and Task ID. [EVAL-10, Plan §6]
2. WHEN a run without `--sample` ends, THE CLI SHALL write the Results file with the date, git SHA, provider, models, harness version, and per-set summaries and Trial results, adding a new run to the file if it already exists. [EVAL-10, Plan §11, D-35, D-89]
3. WHERE the Provider mode is `fake`, THE eval runner SHALL tag the run `provider=fake` in the printed summary, the rows and the Results file. [product.md Autonomy, D-88]
4. THE harness version SHALL be the Skeleton package's version plus the short git SHA of `packages/skeleton/`. [EVAL-10]

### Requirement 13: Thresholds and the release check

**User Story:** As a product owner, I want the release check to read each threshold's direction from its entry, so that "higher is better" and "lower is better" can't be confused.

#### Acceptance Criteria

1. THE `checkRelease(summaries, thresholds, policy, provider)` function SHALL compare each Threshold file entry with its metric: `<set>_pass_at_1`, `<set>_pass_k<k>`, `<set>_failures`, `<set>_latency_p95_ms` and `<set>_cost_per_success_usd`. [EVAL-04, D-17]
2. THE Release check SHALL pass an entry `{ min: n }` when the metric is at least n, and an entry `{ max: n }` when the metric is at most n, reading the direction only from the entry. [D-17, D-29]
3. THE Release check SHALL also compare the core set with the Policy's release measure and threshold, and SHALL report it as not measured when k is below the measure's trial count. [Framework §8.3, Plan §5]
4. WHERE the Provider mode is `fake`, THE Release check SHALL report its result as not counted toward release. [product.md Autonomy, D-88]
5. IF the Threshold file is malformed, THEN THE Release check SHALL fail with the format error; IF it is missing, THEN THE Release check SHALL use the Policy bar only and say so. [D-29, D-90]

### Requirement 14: The ossuary eval CLI

**User Story:** As the builder, I want `pnpm eval` to run evals by app, set, k, sample and changed files, so that the hook, `pnpm verify` and CI all use one command.

#### Acceptance Criteria

1. THE CLI `ossuary eval` SHALL accept `--app <id>`, `--set <name>`, `--sets <a,b>`, `--k <n>` (default 1), `--sample <n>` and `--changed`, and `pnpm eval` SHALL run it. [EVAL-06, Plan §11]
2. THE CLI SHALL use `DATABASE_URL` when it is set and in-memory PGlite otherwise, migrating first. [D-35]
3. WHEN the CLI runs, THE CLI SHALL print, per app and set, the Provider mode tag, pass@1, pass^k, Cost per successful task, p50 and p95 latency, and the Release check lines. [EVAL-04, EVAL-10]
4. WHERE `--changed` is given, THE CLI SHALL run only apps with a changed or untracked file under `prompts/`, `skills/`, `src/`, `evals/` or in `routing.yaml` or `product.yaml`, or every app when `models.yaml` changed, and SHALL print that nothing changed otherwise. [EVAL-06]
5. WHERE no `--app` is given, THE CLI SHALL run every folder under `apps/` and `examples/` that has an Eval config, skipping a set an app doesn't have with a printed note. [EVAL-06]
6. WHEN a set named `regression` or `safety` has any task with a failing Trial, THE CLI SHALL exit 1. [EVAL-06, Framework §8.1, D-91]
7. THE root `pnpm verify` SHALL end with `pnpm eval --sets regression,safety --sample 10`, and the `eval-on-save` hook's command `pnpm eval --changed --sets regression,safety` SHALL run the real CLI. [EVAL-06, Plan §9, Plan §11]
8. THE Echo app SHALL make `pnpm eval --app echo --set core --k 3` print pass@1, pass^3 and Cost per successful task, tagged `provider=fake` when no vendor key is set. [Plan §10 row 2 exit]

### Requirement 15: MCP handler and the standard tools

**User Story:** As another agent, I want every Ossuary app to offer the same four tools over stateless MCP, so that I can drive any app the same way.

#### Acceptance Criteria

1. THE `createMcpHandler(app, opts)` function SHALL return an MCP handler built on the official MCP TypeScript SDK's Streamable HTTP transport, stateless, with a new server per request and no session ID. [INT-01, Plan §4]
2. THE MCP handler SHALL offer the Standard tools `run`, `status`, `result` and `feedback`, each with a Zod input schema and a Zod output schema. [INT-01, Framework §13]
3. WHEN `run` is called with the app's input, THE MCP handler SHALL start a Task in the Caller's Workspace, wait up to `wait_ms` (default 10,000, at most 30,000) for it to end, and return the Task ID and its status. [Framework §13, UX-07, D-92]
4. WHERE `run` carries an `idempotency_key`, THE MCP handler SHALL derive the Task ID from the Caller and the key, and SHALL return the existing Task instead of starting a second one. [HAR-07, D-92]
5. WHEN `status` is called, THE MCP handler SHALL return the Task's status, steps taken and pending Approval records. [Framework §13]
6. WHEN `result` is called, THE MCP handler SHALL return the status, the output, any Refusal and a final-state summary sentence. [Framework §13, UX-02]
7. WHEN `feedback` is called with a rating of `1` or `-1`, an optional note and an optional correction, THE MCP handler SHALL write a `bones.feedback` row linked to the Task and the Caller and return its ID. [OPS-07, UX-09]
8. THE MCP handler SHALL offer each App tool named in `product.yaml` `interfaces.mcp.tools`, and `createMcpHandler` SHALL throw `ManifestError` if a declared App tool has no implementation or an implementation is not declared. [INT-01, D-58]
9. WHEN `status`, `result` or `feedback` names a Task outside the Caller's Workspace, THE MCP handler SHALL answer as if the Task does not exist. [INT-08, SEC-03, D-92]
10. THE Echo app SHALL have an MCP client test, using the SDK's client over Streamable HTTP, that lists the four Standard tools and calls `run`, `status`, `result` and `feedback`. [Plan §10 row 3 exit]

### Requirement 16: MCP keys, rate limit, audit and secrets

**User Story:** As an operator, I want per-caller keys, a shared rate limit, an audit row per call and no secrets in output, so that the MCP server is safe on a public URL.

#### Acceptance Criteria

1. THE MCP handler SHALL accept a bearer key from `OSSUARY_MCP_KEY` (Caller `default`) and from `OSSUARY_MCP_KEYS` (comma-separated `caller:key` pairs), comparing keys in constant time. [INT-08, SEC-03, D-92]
2. IF a request has no bearer key, a wrong key, or no key is configured, THEN THE MCP handler SHALL answer HTTP 401 without running any tool. [INT-08, D-92]
3. THE MCP handler SHALL count each Caller's requests per minute in `bones.rate_limits` with one atomic statement, and IF a Caller exceeds `interfaces.mcp.rate_limit_per_minute` (default 60), THEN it SHALL answer HTTP 429 with `Retry-After`. [INT-08, D-92]
4. THE rate limit SHALL hold across MCP handlers that share a database, so that two instances never let a Caller through more often than the limit. [INT-08]
5. WHEN a tool call ends, THE MCP handler SHALL write an Audit event `mcp.<tool>` with actor `mcp:<caller>`, `on_behalf_of` the Caller, and the outcome. [INT-08, SEC-03]
6. THE MCP handler SHALL pass every tool output through the Redactor before validating it against the tool's output schema, and SHALL return a tool error if validation fails. [INT-08, SEC-03]
7. THE Repo SHALL check with a property test that, for any Secret values in the environment and any task input, including inputs that contain those secrets, every MCP tool output matches its output schema and contains no Secret value (Property 12). [INT-08, SEC-03, Plan §11 property 12]

### Requirement 17: Skills

**User Story:** As an app author, I want my Skills loaded from `skills/` and served over MCP, so that agents get my know-how in the standard format.

#### Acceptance Criteria

1. THE `loadSkills(appDir)` function SHALL read every `skills/<name>/SKILL.md`, parse its YAML front matter, and return name, description, body and a `skill://<app id>/<name>` URI for each. [INT-02, Plan §6]
2. IF a SKILL.md has no front matter, a `name` that differs from its folder, an empty `description`, or a body over 5,000 tokens by the Prompt token estimate's byte rule, THEN `loadSkills` SHALL throw `ManifestError` naming the file. [INT-02]
3. IF `product.yaml` `interfaces.skills` names a Skill with no folder, THEN `loadSkills` SHALL throw `ManifestError`. [INT-02, D-58]
4. THE MCP handler SHALL list each Skill as an MCP resource with MIME type `text/markdown` and serve its SKILL.md text when read. [INT-02, Plan §6]

### Requirement 18: The UI kit

**User Story:** As an app author, I want one AI UI kit, so that every app shows AI, approvals, actions, sources, progress, feedback and stop the same way.

#### Acceptance Criteria

1. THE UI kit SHALL provide `AIBadge`, `ApprovalCard`, `ActionPreview` (with undo), `DiffView`, `Citations`, `ProgressTracker`, `FeedbackControl` (one click) and `StopButton`, each marking its root element with `data-bone="<component>"`. [UX-01, Plan §6]
2. THE `AIBadge` SHALL label AI output with visible text and an accessible name that says it is AI-generated. [UX-03]
3. THE `ActionPreview` SHALL show what will happen, to what, and whether it can be undone, and SHALL offer Undo after a reversible action is done. [UX-02, UX-05, Framework §11 A2 surface]
4. THE `ApprovalCard` SHALL offer Approve and Reject, and Reject SHALL ask for a reason. [HAR-08, Framework §11 A1 surface]
5. THE `FeedbackControl` SHALL record a rating with one click and confirm it. [UX-09, OPS-07]
6. THE `StopButton` SHALL be a labelled button that stops running work and shows that it stopped. [UX-05]
7. THE `DiffView` SHALL show removed and added lines from a pure line diff, marked by text as well as colour. [UX-02]
8. THE `ProgressTracker`, `Citations`, `DiffView` and `BonesDashboard` SHALL render a loading, an empty and an error state through one shared `StateNotice`. [UX-07, Kiro prompt 7]
9. THE UI kit SHALL give every control a visible label or accessible name and a visible focus style, and SHALL reach every action by keyboard with native buttons. [ui.md, WCAG 2.2 AA]

### Requirement 19: Costumes and accessibility

**User Story:** As a designer, I want the spooky look in one stylesheet, so that apps change costume without code and stay readable.

#### Acceptance Criteria

1. THE Skeleton SHALL ship `costumes.css`, which defines the costume tokens as CSS custom properties under `[data-costume="crypt"]` and `[data-costume="seance"]`, and styles the UI kit only through those tokens. [Plan §6, ui.md]
2. THE Repo SHALL check that in each Costume the text, muted-text and accent-text tokens reach a contrast ratio of at least 4.5:1 against their backgrounds, and the focus and border tokens at least 3:1. [WCAG 2.2 AA 1.4.3, 1.4.11]
3. THE `costumes.css` file SHALL turn off every UI kit animation and transition under `prefers-reduced-motion: reduce`. [ui.md, WCAG 2.2 2.3.3]

### Requirement 20: The Bones dashboard

**User Story:** As a judge, I want each app's `/bones` page to show quality, cost, latency and safety, so that the skeleton's promises are visible.

#### Acceptance Criteria

1. THE `dashboardData(db, appId)` function SHALL return the latest eval run per set (pass@1, pass^k, provider), the cost per successful Task, p50 and p95 Task latency from root spans, and safety counts: safety-set failures, Tainted Tasks, pending approvals and Refusals. [OPS-02, ECON-01, Plan §6]
2. THE `BonesDashboard` SHALL render quality, cost, latency and safety panels from that data, and a calibration panel from `estimateCalibration()`. [Plan §2 definition of done, D-71]
3. WHERE `estimateCalibration()` reports no recordings, THE calibration panel SHALL show a "not calibrated" notice; WHERE it reports some, it SHALL name the missing vendor and tier pairs. [D-71]
4. WHERE an eval run was on the fake provider, THE quality panel SHALL say so next to the figures. [product.md Autonomy, D-88]

### Requirement 21: The app server and the Echo shell

**User Story:** As an app author, I want one call that gives me the MCP, health and dashboard handlers, so that an app's Next.js routes are one line each.

#### Acceptance Criteria

1. THE `createAppServer({ app, fakeProvider?, tools?, env? })` function SHALL build the Gateway in the Provider mode, open the database from `DATABASE_URL` or in-memory PGlite and migrate it once, and expose `mcp(request)`, `health()` and `dashboard()`. [Plan §6, D-35, D-88]
2. WHEN `health()` is called, THE App server SHALL answer JSON with the app ID, code, Provider mode and database status, with HTTP 200 when the database answers and 503 otherwise. [OPS-02, D-35]
3. THE Echo shell SHALL be a Next.js App Router app in `apps/echo/src/app/` with routes `/api/mcp`, `/api/health`, `/bones` and `/kit`, served on port 3000 by `pnpm --filter echo dev`. [Plan §10 row 3, D-98]
4. THE `/kit` page SHALL render every UI kit component and the `BonesDashboard` in both the `crypt` and the `seance` Costume, in loading, empty, error and filled states where the component has them. [Plan §10 row 3 exit]
5. THE Echo app SHALL check with a server-side render test that `/kit` holds every component's `data-bone` marker under both Costumes. [Plan §10 row 3 exit]

### Requirement 22: create-ossuary

**User Story:** As a builder, I want one command that raises a new app from a code, so that a third app costs minutes, not days.

#### Acceptance Criteria

1. WHEN `pnpm create-ossuary <name> --code <code>` runs, THE CLI SHALL create `apps/<name>/`, or `examples/<name>/` with `--example`, and SHALL refuse a name that isn't kebab-case or a folder that already exists. [Plan §9, D-95]
2. THE CLI SHALL resolve the code with `resolvePolicy` and refuse an R4 code or an archetype whose pattern is not built, naming the reason. [Framework §3, Plan §5]
3. THE CLI SHALL write `package.json`, `tsconfig.json`, `next.config.ts`, `turbo.json` with `product.yaml`, `routing.yaml` and `evals/**` in its `test` and `eval` inputs, `product.yaml`, `routing.yaml`, `prompts/`, `skills/<name>/SKILL.md`, a 5-task `core` Eval set, `evals/eval.config.ts`, `src/domain/app.ts`, `src/fake.ts`, `src/server.ts`, the Next.js routes `/api/mcp`, `/api/health` and `/bones`, a test, a `README.md` and a `Dockerfile`. [Plan §9, D-61, Kiro prompt 6]
4. WHERE the risk tier is R2 or R3, THE CLI SHALL also write a `THREATS.md` against the OWASP LLM and agentic lists. [SEC-01, D-57]
5. THE generated `Dockerfile` SHALL be multi-stage, build Next.js standalone output, run as a non-root user, and declare a `HEALTHCHECK` on `/api/health`. [D-35]
6. THE CLI SHALL take `--purpose "<sentence>"` and `--samples "<a|b|c|d|e>"`, so that the prompts and seed tasks are complete without hand edits. [Plan §9, D-95]
7. THE CLI SHALL write no `evals/thresholds.yaml`, and its README SHALL tell the person to add one. [evals.md, D-97]
8. THE CLI SHALL hold its file generation in a pure function from options to a file map, tested without writing to disk. [HAR-06]

### Requirement 23: The power

**User Story:** As a Kiro user, I want an Ossuary power, so that "new AI app" in any workspace brings the house rules and the scaffold.

#### Acceptance Criteria

1. THE Power SHALL hold `plugin.json` with the Agent Plugins `$schema`, `name: ossuary`, a semantic `version`, `description`, `author`, `keywords`, `license` and `repository`. [Plan §9, Kiro powers docs]
2. THE Power SHALL hold `mcp.json` pointing at the apps' local MCP endpoints with the key from `${OSSUARY_MCP_KEY}`, never a literal key. [INT-01, SEC-03]
3. THE Power SHALL hold `skills/raise-a-body/SKILL.md`, which runs the CLI, fills in `product.yaml` and seeds an eval set, and `skills/ossuary-rules/SKILL.md`, which holds the house rules. [Plan §9]
4. THE Repo SHALL check that both Skills have `name` and `description` front matter matching their folders and that `plugin.json` parses with the required fields. [INT-02]

### Requirement 24: The Epitaph proof

**User Story:** As a judge, I want a third app raised by the CLI alone, so that the skeleton's reuse claim is shown, not told.

#### Acceptance Criteria

1. THE Epitaph SHALL be created only by `pnpm create-ossuary epitaph --code GEN-A1-R1 --example` with `--purpose` and `--samples`, followed by `pnpm install`, with no hand edit to its files. [Plan §10 row 6, Kiro prompt 6]
2. THE Epitaph SHALL write a short, funny epitaph for a retired piece of software. [Kiro prompt 6]
3. WHEN `pnpm verify` runs, THE Epitaph's typecheck, lint and tests SHALL pass. [Plan §10 row 6 exit]
4. THE commit that adds the Epitaph SHALL change no file under `packages/skeleton/`. [Plan §10 row 6 exit]

### Requirement 25: Verification and scope

**User Story:** As the builder, I want the spec to close only on green checks, so that later phases start from a working skeleton.

#### Acceptance Criteria

1. WHEN `pnpm verify` runs with `DATABASE_URL` unset and no API keys, THE Repo SHALL pass Properties 3, 4, 7, 12 and P2-1 with every Phase 1 property, run the sampled regression and safety evals, and exit 0. [Plan §11, EVAL-06]
2. THE Repo SHALL put each new property test in a `*.property.test.ts` file carrying `// Feature: 02-skeleton-complete, Property <id>: <text>` and running at least 100 cases. [Plan §11, structure.md]
3. THE Repo SHALL leave `.kiro/settings/mcp.json` unchanged and add to `docs/open-questions.md` the two items only a person can do: enabling both servers there, and installing the Power from a local folder in a fresh Kiro workspace. [D-10, D-20, this prompt]
4. THE Repo SHALL leave the Exhume and Séance app folders, `realtimeSplit`, `openAiCompatibleHandler` and the `blob` module to Phases 4 and 5. [Plan §10]

## Exit criteria mapping

| Exit criterion | Requirements | How it is checked |
| --- | --- | --- |
| Properties 3, 4, 7, 12 and P2-1 pass, and `pnpm verify` is green | 4, 5, 9, 11, 16, 25 | `pnpm verify` with `DATABASE_URL` unset and no keys |
| `pnpm eval --app echo --set core --k 3` prints pass@1, pass^k and cost per success, tagged `provider=fake` | 11, 14 | run the command |
| An MCP client test lists the four standard tools on Echo and calls `run` | 15 | `apps/echo/src/mcp.client.test.ts` inside `pnpm verify` |
| `/kit` renders every component in both costumes | 18, 19, 21 | the judge runs `pnpm --filter echo dev` and curls `/kit`; the render test inside `pnpm verify` |
| `examples/epitaph` passes verify with no skeleton changes | 22, 24 | `pnpm verify`, and `git show --stat` on the Epitaph commit |

## Contradictions found and how each was resolved

1. **One spec or three.** Plan §1 and §10 run one Kiro spec per phase (`02-skeleton-guard-evals`, `03-skeleton-mcp-ui`, `06-power-cli`). This prompt asks for one spec covering Phases 2, 3 and 6. Resolved: one spec, `02-skeleton-complete`, because the prompt is the newer instruction and it changes no scope (D-81).
2. **Enabling the MCP servers.** Kiro prompt 3 says to set both servers in `.kiro/settings/mcp.json` to enabled once Echo's `/api/mcp` works, and D-10 says Phase 3 enables them. This prompt says to leave it to you, and D-20 records that Kiro blocks agent writes under `.kiro/settings/`. Resolved: the file stays unchanged, and the task goes to `docs/open-questions.md`. Both servers point at Exhume and Séance, which don't exist yet, so enabling them now would only produce connection errors.
3. **Phase 3 exit check.** Plan §10 row 3 says "MCP Inspector lists the four tools on echo; Kiro calls run through mcp.json". This prompt asks for an MCP client test instead. Resolved: an automated SDK client test (Requirement 15.10). Calling `run` from Kiro is your item in `docs/open-questions.md`.
4. **Skeleton size.** Plan §6 targets roughly 2,500 lines for the whole skeleton, but Phase 1 alone ended at 2,443 bone lines. Resolved: build the four modules as lean as their requirements allow, and report the real number in the README bone table. The target is guidance, and the bone count shows the actual size (D-94).
5. **`quarantine` signature.** This prompt writes `quarantine(content, schema)`. `security.md` writes `quarantine(ctx, { step, input, schema })`, and plan §6 needs it to mark `ctx.tainted`. Resolved: `quarantine(ctx, { input, schema, system? })`. It needs `ctx` to mark the taint and reach the scoped gateway, and the step is always the running step (D-66, D-83).
6. **Single-export rule.** Phase 1 Requirement 1.4 and `repo.test.ts` allow only `"."` in the skeleton's `exports`. A Next.js client component that imports `@ossuary/skeleton` would pull `pg`, PGlite and `node:fs` into the browser bundle. Resolved: add the subpaths `./ui` and `./costumes.css`, which D-07 already allows through `exports`. `index.ts` still exports everything, so `structure.md`'s rule holds for server code (D-82).
7. **Action steps.** D-54 makes `pipeline` reject action steps "until Phase 2's approval gate exists". Resolved: D-54 is superseded now that the gate exists. Action steps run through `ctx.approve` (D-85).
8. **Results JSON on every run.** D-35 says `pnpm eval` "always writes the results JSON files". That would rewrite a tracked file on every `pnpm verify` and on every hook run, and change the Turbo inputs (`evals/**`) of the next run. Resolved: sampled gate runs (`--sample`) write only the eval tables, and full runs write the Results file as well (D-89).
9. **`--set` or `--sets`.** This prompt and plan §11 use `--set` for a single set. The hook and plan §11's verify line use `--sets regression,safety`. Resolved: the CLI accepts both (Requirement 14.1).
10. **Threshold files for new apps.** Plan §6 puts a `thresholds.yaml` in every app's evals. The guard hook, `maker.json` and `evals.md` say only a person writes one. Resolved: neither Echo nor the CLI writes a Threshold file. The Release check falls back to the Policy bar and says so, and adding the files is your item in `docs/open-questions.md` (D-90, D-97).
11. **`pnpm create ossuary`.** This prompt names `pnpm create ossuary <name> --code <code>`. pnpm turns that into `pnpm dlx create-ossuary`, which downloads `create-ossuary` from the npm registry rather than using the workspace package. The workspace package is unpublished, so the command would fetch whatever package holds that name. Resolved: the root script `pnpm create-ossuary <name> --code <code>` runs the workspace CLI. Publishing it so `pnpm create ossuary` works needs an npm account, and that item is in `docs/open-questions.md` (D-95).
12. **Tailwind and shadcn/ui.** `tech.md` and plan §4 name Tailwind CSS and shadcn/ui for UI. shadcn/ui copies components into each app, which works against one kit in the skeleton, and Tailwind would have to scan the skeleton's sources from every app. Resolved: the kit is styled with plain CSS that reads only the costume tokens in `costumes.css`. Apps may still use Tailwind on their own pages (D-93).
13. **Echo's eval sets.** This prompt doesn't size Echo's sets, but Kiro prompt 2 asks for a 10-task core set and a 5-task safety set. Resolved: Echo gets both (Requirement 9.6).
14. **Taint clearing.** `security.md` says privileged tools stay hidden "until a person or a code check clears it". Plan §6 and this prompt describe no clearing operation. Resolved: taint lasts for the whole task (Requirement 2.4). A privileged effect after quarantine runs as an action step through the approval gate, which SEC-02 allows. Clearing a taint would weaken a safety rule, so it is left out (D-83).
