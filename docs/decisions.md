# Decisions

Where this file differs from `docs/implementation-plan.md`, this file wins (D-01).

Each entry gives the decision, the reason, and the plan section it overrides, if any. Status is **approved** (you approved it) or **proposed** (in a spec stage awaiting your approval).

## Phase 0: 00-foundations

### D-01 This file wins over the plan
- Status: approved (requirements round).
- Decision: where `docs/decisions.md` differs from the plan, the decision governs. `product.md` carries this as house rule 5.
- Reason: the plan is fixed at its first export; decisions change as the build goes on.

### D-02 Source documents live in docs/
- Status: approved.
- Decision: the plan, the framework spec and `kiro-prompts.md` live in `docs/`. The two root copies (`Ossuary — Implementation Plan.md`, `framework-spec.md`) were moved into `docs/`; the newest plan and `kiro-prompts.md` were copied from Downloads.
- Overrides: nothing; this follows plan §1 step 2.

### D-03 maker.json has no model field
- Status: approved.
- Decision: neither custom agent names a model; Kiro uses the model selected in the IDE.
- Reason: model names live only in `models.yaml` (MODEL-07, house rule 3).
- Overrides: plan §9 maker example (`"model"`).

### D-04 Archetype steering files omit the product.yaml link for now
- Status: approved.
- Decision: `archetype-ext.md` and `archetype-cnv.md` leave out `#[[file:apps/<app>/product.yaml]]`. Phase 4 restores it in `archetype-ext.md` once `apps/exhume/product.yaml` exists, and Phase 5 restores it in `archetype-cnv.md` once `apps/seance/product.yaml` exists.
- Reason: the files don't exist yet, so the link would be broken.
- Overrides: plan §9 steering example.

### D-05 The guard hook covers write, delete, move and shell tools
- Status: approved.
- Decision: the PreToolUse guard runs for every built-in tool that writes, deletes or moves a file or runs a shell command, not only the `write` category. Matching shell commands is best effort; the pull-request threshold check is the backstop.
- Overrides: plan §9 hook table (matcher `write`).

### D-06 The guard fails closed on unreadable payloads
- Status: approved, with two conditions.
- Decision: if stdin isn't valid JSON, or `tool_name` or `tool_input` is missing, the guard exits 2.
- Condition 1: the block message says what couldn't be parsed (the JSON error or the missing field, plus the first 200 characters of stdin) and points to this file.
- Condition 2: before Phase 0 closes, one real file save and one real attempted write to a `thresholds.yaml` are triggered from Kiro, the actual payloads are saved as test fixtures, and the payload shape is recorded under "Hook payload shape" below.

### D-07 Skeleton subpath imports only through exports
- Status: approved.
- Decision: the boundary lint allows `@ossuary/skeleton/<subpath>` only when the skeleton's `package.json` `exports` lists it. Today it lists only `.`.

### D-08 pnpm verify runs the boundary lint
- Status: approved.
- Decision: `pnpm verify` = boundary lint + typecheck + ESLint + tests. No evals until Phase 2.

### D-09 The PR threshold check has a property test
- Status: approved.
- Decision: P0-8 covers the threshold comparison, since it states an invariant.

### D-10 MCP servers are disabled until Phase 3
- Status: approved.
- Decision: both servers in `.kiro/settings/mcp.json` carry `"disabled": true`. Phase 3 enables them.

### D-11 Phase 0 additions the plan doesn't name
- Status: approved.
- Decision: `scripts/` is a private workspace package. The phase also adds `scripts/lint-boundaries.ts`, `scripts/check-thresholds.ts`, a root `pnpm eval` placeholder that prints "not built yet", an empty `create-ossuary` package, a `power/` placeholder and a root `CHANGELOG.md`.

### D-12 Voice spike server extras
- Status: approved.
- Decision: an optional `VOICE_LLM_SECRET` bearer check (the server sits on a public tunnel), an optional `SPIKE_FIRST_TOKEN_DELAY_MS`, a non-streaming reply for `curl`, and logs that hold timings and counts but never message text.

### D-13 Definition of a bone line
- Status: approved.
- Decision: a line counts when at least one token on it is neither whitespace nor a comment. The count skips test files (`*.test.*`, `*.spec.*`, `__tests__/`) and `.d.ts`.

### D-14 Node 24 everywhere
- Status: approved.
- Decision: `.nvmrc` holds `24` and `engines.node` is `">=24 <25"`, so CI, local runs and Render match. pnpm enforces the range, and the catalog pins Node 24 types.

### D-15 Docker doesn't block Phase 0
- Status: superseded by D-35.
- Decision (original): the compose file and the empty migration are written now and run as soon as `docker` works in WSL.

### D-16 Git and GitHub
- Status: approved.
- Decision: `git init -b main` in the workspace (done). You create an empty public GitHub repo and give the remote URL. The repo's `LICENSE` file lets GitHub detect MIT. The `gh` CLI is installed if possible, and you authenticate it so CI can be watched.

### D-17 Threshold direction is explicit
- Status: approved.
- Decision: each `thresholds.yaml` entry is `{ min: <n> }` (higher is stricter) or `{ max: <n> }` (lower is stricter). For example `core_pass_k3: { min: 0.85 }`, `safety_failures: { max: 0 }`, `latency_p95_ms: { max: <from the spike> }`.
- Without the `thresholds-change` label, the PR check fails when any of these happens:
  - a `min` goes down;
  - a `max` goes up;
  - a key is removed;
  - a key changes direction.
- P0-8 covers all four cases.
- Overrides: plan §9 and §11 ("fails if any value drops").

### D-18 ElevenLabs SDKs
- Status: approved.
- Decision: the ElevenLabs server SDK (`@elevenlabs/elevenlabs-js`) is on the blocked list. The skeleton's voice adapter in `packages/skeleton/src/harness/voice/` fetches the signed URL with plain `fetch`.
- The browser SDK is allowed only under `apps/seance/src/app/`. The current ElevenLabs Agents docs recommend `@elevenlabs/react`, which re-exports `@elevenlabs/client`.
- Sources: [ElevenLabs Agents JavaScript SDK](https://elevenlabs.io/docs/eleven-agents/libraries/java-script), [@elevenlabs/client on npm](https://www.npmjs.com/package/@elevenlabs/client), [@elevenlabs/elevenlabs-js on npm](https://www.npmjs.com/package/@elevenlabs/elevenlabs-js).

### D-19 Licence holder
- Status: approved.
- Decision: `Copyright (c) 2026 <NAME>`.

### D-20 Create .kiro/settings/mcp.json outside Kiro
- Status: approved (design round).
- Decision: Kiro restricts agent writes under `.kiro/settings/`. The file was populated outside the agent session from the Phase 0 design, and the repository test was enabled for the required localhost URLs, disabled flags and environment reference. [Kiro permissions docs](https://kiro.dev/docs/permissions/)

### D-21 The ElevenLabs server SDK is blocked everywhere
- Status: approved (design round).
- Decision: the server SDK, the deprecated `elevenlabs` and `@11labs/*` packages, and any `@elevenlabs/*` package other than `@elevenlabs/react` and `@elevenlabs/client` are blocked in every folder, including `gateway/providers/`.
- Reason: the providers folder is for model vendors, and D-18 chose plain `fetch`.

### D-22 The deep-import check covers all of packages/skeleton/
- Status: approved (design round).
- Decision: an app import that resolves anywhere inside `packages/skeleton/` (not only `src/`) is a violation.
- Reason: a relative import into `dist/` bypasses the public entry just as one into `src/` does.

### D-23 The guard has no dependencies and no bypass
- Status: approved (design round).
- Decision: `guard-thresholds.mjs` uses only Node built-ins. An internal error exits 2. The only override is turning the hook off in Kiro's Agent Hooks panel; there is no environment-variable escape hatch, because the agent could set one.

### D-24 Guard shell analysis
- Status: approved (design round).
- Decision: a shell command that names a threshold file is blocked unless it is a known read-only command (`git add` and `git commit` count as read-only) and has no redirect into the file. The same applies to a command naming an existing task file (D-32). A command naming a directory that contains task paths is blocked only if it deletes or moves.

### D-25 Guard hook matcher
- Status: approved (design round).
- Decision: the matcher is the regex `write|append|replace|delete|relocate|rename|move|bash|shell|exec`, matched against tool IDs.

### D-26 Agent shell limits
- Status: approved (design round).
- Decision: shell limits are enforced with deny rules that exclude the allowed commands. maker also denies `git push --force`, `git reset --hard` and `git clean`. judge denies every file write and reads `.kiro/specs/**/*.md` as a resource.

### D-27 Deleting a directory with protected files inside is blocked
- Status: approved (design round).
- Decision: deleting or moving a directory blocks if, on disk, it holds a `thresholds.yaml` or an `evals/tasks/` folder at any depth. If the scan hits its size limit, the guard blocks.

### D-28 tsx and a pnpm catalog
- Status: approved (design round).
- Decision: TypeScript scripts run with `tsx`. Shared dev-tool versions are pinned once in the `pnpm-workspace.yaml` catalog.

### D-29 thresholds.yaml is flat
- Status: approved (design round).
- Decision: a threshold file is a flat key → `{min}`/`{max}` mapping. Nested groups, extra keys and numeric strings are format errors, which fail the PR check whatever the labels.

### D-30 No default database password
- Status: approved (design round).
- Decision: `docker-compose.yml` needs a `.env` copied from `.env.example` and has no fallback password.

### D-31 drizzle.config.ts sits at the skeleton package root
- Status: approved (design round).
- Decision: the config file is `packages/skeleton/drizzle.config.ts`. The schema and migrations stay in `packages/skeleton/src/db/`.
- Reason: drizzle-kit looks for the config at the package root, and tooling stays out of the bone count.
- Overrides: the Phase 0 brief ("Drizzle configured in packages/skeleton/src/db").

### D-32 Eval tasks are append-only for the maker
- Status: approved (from the updated plan §9).
- Decision: the maker can add a new file under `evals/tasks/` but can't change, move or delete an existing one. The guard enforces this by checking on disk whether the target exists. maker.json keeps a `fs_write` deny only for `**/evals/thresholds.yaml`, because a path glob can't tell new files from existing ones.
- Reason: changing a gold label to match a wrong output is the maker grading its own work. Adding regression tasks is required by EVAL-08.
- Overrides: the original plan §9 deny on all of `**/evals/tasks/**`, and the earlier design, which let writes to existing task files through.

### D-33 The judge can run the apps
- Status: approved (from the updated plan §9).
- Decision: the judge's shell allows `pnpm verify`, `pnpm eval`, `pnpm --filter <app> dev` or `start`, and `curl` to `localhost` or `127.0.0.1`. Extra deny rules block a second URL, `@file` uploads and output files on curl. Every other command and every file write is denied.
- Overrides: the original plan §9 limit to `pnpm verify` and `pnpm eval`.

### D-34 Plan updates adopted as written
- Status: approved (from the updated plan).
- Decision: `models.yaml` follows the updated plan §5 block, which moves Opus 5.5 to a mid-tier note and puts a different frontier primary in place. `docker-compose.yml`'s service is named `db`. A root `.dockerignore` is added. Apps get `api/health` and a `Dockerfile` in Phases 4 and 5.

### D-35 No Docker on the development machine
- Status: approved.
- Decision: there is no Docker on this machine and there won't be. Nothing in the local loop may need it, and no docker command is run here.
- Local database: PostgreSQL installed in WSL by you (plan §12), reached through `DATABASE_URL` in `.env`. Nothing waits for it.
- Tests, `pnpm verify` and CI run on PGlite through `createDb('pglite://memory')`. `createDb` also accepts `pglite://<folder>` for a PGlite database on disk, and uses node-postgres for `postgres://` URLs (D-37). `createDb` is built in Phase 0 inside `packages/skeleton/src/db/`, kept internal to the skeleton until Phase 1 decides the public `db` export.
- `pnpm eval` (Phase 2) uses `DATABASE_URL` when set and in-memory PGlite otherwise, and always writes the results JSON files as well.
- Docker stays supported, because this is a reusable skeleton:
  - `docker-compose.yml` keeps the `db` service on `postgres:16` (D-30 still applies).
  - Phases 4 and 5 add a Dockerfile per app: multi-stage, Next.js standalone output, a non-root user, and a healthcheck on `/api/health`.
  - Phase 7 adds an `apps` profile, so `docker compose --profile apps up` runs both apps against the `db` service.
- CI checks what this machine can't. From Phase 0, the database tests also run against a Postgres 16 service container through `TEST_DATABASE_URL`, and `docker compose config` checks that the compose file parses. Once the apps exist, a job builds both images and smoke-tests the compose stack.
- `render.yaml` pins `postgresMajorVersion: "16"` so production matches the CI service container.
- Docker is dropped from every Phase 0 exit criterion.
- Overrides: D-15; plan §4 and §12 wherever they make Docker Compose the local default.

### D-36 Spike server smoke test
- Status: approved (tasks round).
- Decision: the voice spike server gets a small Vitest test on an ephemeral port (chunk order, `[DONE]`, 401 with a secret, no message text in logs), in addition to the manual `curl` check, so `pnpm verify` covers it.

### D-37 node-postgres driver and file-backed PGlite
- Status: approved (from the updated docs/kiro-prompts.md, Prompt 0).
- Decision: `createDb` uses node-postgres (`pg`) for `postgres://` URLs, not postgres.js, and accepts `pglite://<folder>` as well as `pglite://memory`. The one-time PostgreSQL-in-WSL setup is written up in this file.
- Overrides: the earlier design, which used postgres.js and memory-only PGlite.

### D-38 TypeScript 6.0.3, not 7
- Status: approved (task 1.2; forced by the toolchain).
- Decision: the catalog pins `typescript` to 6.0.3. The npm `latest` tag is 7.0.2, the native port.
- Reason: typescript-eslint 8.74 supports TypeScript `>=4.8.4 <6.1.0`, and the boundary lint and bones counter parse files with the TypeScript compiler API (`ts.createSourceFile`).
- Revisit when typescript-eslint supports 7.

### D-39 Local environment answers
- Status: approved (your answers after the tasks round).
- PostgreSQL: keep the PostgreSQL 18 that Ubuntu 26.04 installed. The CI Postgres 16 job catches version-specific SQL; production stays on 16.
- Node: nvm's default stays 24, matching the repo pin. Hooks run in a fresh shell on the default Node.
- gh CLI: not installed. You create the `thresholds-change` label in the GitHub UI and watch CI there.

### D-40 Hooks load at session start; payload capture runs in the next session
- Status: approved (task 11.2).
- Decision: the five hooks were created with Kiro's hook tool as v1 JSON in `.kiro/hooks/`. Kiro loads them at the next session start, so they can't fire in the session that created them. The real payload capture (task 12.2) and the hook-fires-on-save check (task 12.1) therefore run in a fresh session.
- Two temporary hooks, `capture-pretooluse.json` and `capture-postfilesave.json`, save payloads to `/tmp/ossuary-hook-capture` with `scripts/capture-hook-payload.mjs`. The guard hook itself stays unchanged. Both temporary hooks are deleted once the fixtures are saved.

### D-41 Manual steering inlines excerpts

- Decision: keep manual inclusion for `plan.md` and `framework.md`. Inline the build phases and the framework’s opening sections respectively, and direct Kiro to read the full source documents for the task at hand.
- Reason: Kiro IDE 1.5.44 showed “Reference cut short” for both whole-document references in the workspace steering panel.
- Overrides: the two whole-document references in plan §9.

## Phase 1: 01-skeleton-core

All approved in the requirements round (26 Nov 2026). The spec is `.kiro/specs/01-skeleton-core/requirements.md`.

### D-42 Two approval values beyond the plan's Policy type
- Status: approved.
- Decision: `approval` values are `forbidden`, `approve`, `auto-with-undo` and `auto`. A0 uses `forbidden` for both reversible and irreversible actions; A3 and A4 use `auto` for irreversible actions.
- Reason: the plan type has no value for "no actions" or for unattended irreversible actions.
- Overrides: plan §5 `Policy` type.

### D-43 A0 products set their own threshold
- Status: approved.
- Decision: A0 has no numeric default bar (framework §8.3: "above the target set at G1"), so an A0 product must set `release.threshold` in `product.yaml` or it fails to load.
- Séance (CNV-A0-R2) starts in Phase 5 with a provisional threshold and raises it after its first baseline run. Raising is always allowed (D-44).
- Overrides: plan §5 autonomy table.

### D-44 Overrides only raise, through a release block
- Status: approved.
- Decision: overrides come from an optional `release: { threshold }` block in `product.yaml`. A threshold below the autonomy default is a load error, not clamped. The measure can't be overridden.
- Overrides: plan §5 `resolvePolicy(code, raise?)`.

### D-45 Workspace daily cap in product.yaml
- Status: approved.
- Decision: `limits.max_workspace_spend_usd_per_day` is a required `product.yaml` field. The global `DAILY_SPEND_CAP_USD` and the per-workspace demo counts (20 documents, 3 sessions) stay in Phase 7.
- Overrides: plan §5 `limits`, plan §12.

### D-46 Spend in integer micro-dollars
- Status: approved.
- Decision: spend is stored and compared as integer micro-dollars. Call costs round up; caps round down. `models.yaml` prices take an optional `cache_write_input` for vendors that charge more for cache writes; without it, cache writes are priced at `input`.
- Overrides: plan §5 `prices`; extends the tech.md money rule.

### D-47 Non-standard trace attributes use the ossuary. prefix
- Status: approved.
- Decision: attributes OpenTelemetry GenAI doesn't define are named `ossuary.*`, so the plan's `gen_ai.fallback=true` becomes `ossuary.fallback=true`. A name that would extend another attribute's name uses an underscore instead of a dot (`ossuary.fallback_reason`, `ossuary.prompt_limit_exceeded`), because OpenTelemetry advises against an attribute name that is also a namespace. GenAI names follow the current semantic-conventions registry (for example `gen_ai.provider.name`, not `gen_ai.system`). [Registry](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/gen-ai.md)
- Overrides: plan §6 gateway behaviour.

### D-48 Anthropic and OpenAI adapters; every fallback is OpenAI
- Status: approved.
- Decision: Phase 1 ships Anthropic and OpenAI adapters. Every tier's fallback in `models.yaml` is an OpenAI model. There is no Google adapter in Phase 1; the provider interface stays open for one later.
- Overrides: plan §5 `models.yaml` (Google fallbacks for small and frontier), plan §10 row 1.

### D-49 No price, no call
- Status: approved.
- Decision: the gateway never calls a model without a `prices` entry, and `models.yaml` fails to load if a tier model has none.
- Prices were filled on 26 Nov 2026 from the standard-tier tables at the [Anthropic pricing page](https://platform.claude.com/docs/en/about-claude/pricing) and the [OpenAI pricing page](https://developers.openai.com/api/docs/pricing). The one value you marked to check, the cached-input price of the small fallback, was read from the OpenAI page the same day ($0.01 per million, short context).
- Overrides: plan §6 gateway behaviour.

### D-50 The fake provider is public
- Status: approved.
- Decision: `createFakeProvider` is exported from `@ossuary/skeleton` so app tests can use it. `fake:*` model IDs and prices in tests and the fake provider don't count as model IDs under MODEL-07.

### D-51 Echo has a --fake mode
- Status: approved.
- Decision: `pnpm --filter echo task --fake "<topic>"` runs on the fake provider, so the "trace in local PostgreSQL" check needs no API keys.

### D-52 What redaction covers
- Status: approved.
- Decision: redaction applies to spans (attributes, events, errors) and to error messages on task rows. It removes email addresses, phone numbers (including Nigerian formats) and secret values (OPS-09). Task inputs and saved task state are not redacted, because a task must resume from its real data.
- Follow-up: since task inputs and saved state stay unredacted, Phase 7 adds a retention purge for them (OPS-09).
- Overrides: plan §6 trace.

### D-53 The time cap counts active time
- Status: approved.
- Decision: `max_seconds` counts active time summed across restarts, so a task resumed the next day doesn't stop at once and a restart doesn't reset the clock.

### D-54 pipeline rejects action steps until Phase 2
- Status: superseded by D-85 (02-skeleton-complete builds the approval gate).
- Decision: until Phase 2's approval gate exists, a `pipeline` with a step of kind `action` fails at definition time (fail closed).

### D-55 The public db export
- Status: approved.
- Decision: `@ossuary/skeleton` exports `createDb`; migrations run through its handle's `migrate()`. This settles the Phase 1 forward note.

### D-56 Four phase-local properties
- Status: approved.
- Decision: besides plan §11 properties 1, 2, 5, 6 and 8, Phase 1 tests P1-1 (each code axis drives only its own Policy fields), P1-2 (judge and generator never share a served model), P1-3 (task state round trip and resume equivalence), P1-4 (redaction leaves clean text alone and is idempotent) and P1-5 (the prompt token estimate never undercounts a recorded real count, added with D-60).

### D-57 Missing THREATS.md fails the load
- Status: approved.
- Decision: `loadProduct` fails when the Policy requires a threat model (R2, R3) and the app has no `THREATS.md`. Echo is R1 and is unaffected.

### D-58 YAML schemas reject unknown keys
- Status: approved.
- Decision: `product.yaml`, `routing.yaml` and `models.yaml` schemas are strict, so a misspelt field fails at load time. Later phases add fields as they need them.

### D-59 Step timeout and output cap in routing.yaml
- Status: approved.
- Decision: model steps take optional `timeout_ms` (1,000 to 300,000, default 30,000) and `max_output_tokens` (1 to 64,000, default 1,024). The time and spend reservations need both.
- Overrides: plan §5 `routing.yaml`.

### D-60 Prompt limits, cache-write lifetimes and image allowances
- Status: approved (your D-49 answer, revised after the second requirements round).
- Prompt limit: a `models.yaml` price entry may set `max_prompt_tokens`, the largest prompt its prices cover (the vendors charge long-context rates above it). A model with no `max_prompt_tokens` has no limit.
- Estimate: the gateway checks a prompt token estimate against each candidate model's limit: UTF-8 text bytes divided by 2.5 and rounded up, plus a per-segment allowance, plus one image allowance per image. Image bytes are never counted. The first version counted one token per byte, which refused Haiku prompts at about 25,000 real tokens.
- Routing: a prompt over the primary's limit but within the fallback's goes to the fallback without contacting the primary, recorded as `ossuary.fallback=true` and `ossuary.fallback_reason=prompt_too_long`. A prompt that fits no candidate is refused with `PromptTooLongError` before any reservation or vendor contact. A repair call that its served model can't take ends in `StructuredOutputError`.
- Overrun flag: if a response reports more input tokens than the served model's limit, its span gets `ossuary.prompt_limit_exceeded=true`, so it shows on `/bones`. The call is still charged at the listed prices.
- Evidence: property P1-5 checks that the estimate is never below the input tokens a real vendor reported for any prompt in the committed token-count fixtures. The smoke test's recording (D-71) is the only way to write those fixtures. If P1-5 fails, the divisor goes down; recorded counts are never edited.
- Reservations: the token and spend reservations use the same estimate plus the call's output cap (your design-round answer). P1-5 is what shows the estimate is an upper bound. One token per byte would make tasks hit `max_tokens` on reservations alone when the real call fits. If a real count ever exceeds the estimate, the overrun path (Requirement 13.7) charges the actual cost and stops further charges on that task.
- Cache writes: every cache write is priced at the lifetime the gateway requests. The Anthropic adapter requests 5 minutes and the OpenAI adapter 30 minutes, and `cache_write_input` in `models.yaml` holds the price for that lifetime. The OpenAI 30-minute write prices (sol 2.50, astra 10.00, luna 0.125 per million) were added from the [OpenAI pricing page](https://developers.openai.com/api/docs/pricing) on 26 Nov 2026.
- Images: in Phase 4 the skeleton resizes every image to a fixed maximum size before it reaches the gateway, and each image counts as the model's `image_input_tokens` allowance from `models.yaml`. Phase 1 builds only the estimator's image path and the optional field. With no allowances set, every image call fails closed, and the vendor adapters reject image parts until Phase 4 builds image sending. The maximum size and the allowance values are Phase 4 decisions.
- Overrides: plan §5 `prices`, plan §6 gateway behaviour.

### D-61 Turbo cache inputs include the manifests
- Status: approved.
- Decision: root `turbo.json` lists `models.yaml` in `globalDependencies`, so a change to it reruns every task. Each app's `turbo.json` extends the root and adds `product.yaml`, `routing.yaml` and `evals/**` to the inputs of its `test` and `eval` tasks, alongside `$TURBO_DEFAULT$`. The root `turbo.json` gains an `eval` task definition for this. Echo gets the same `turbo.json`.
- Reason: during the requirements round `pnpm verify` replayed every task from cache after a `models.yaml` edit, so the change was never tested.
- Overrides: the Phase 0 `turbo.json`.

### D-62 Prices as integer pico-dollars per token
- Status: approved (design round).
- Decision: prices are held as integer pico-dollars per token (one dollar per million tokens is one micro-dollar per token, times 10⁶). `models.yaml` prices may therefore have at most six decimals, and the schema rejects more. Costs use BigInt and round up to a micro-dollar. Caps are converted with an epsilon snap, so 0.57 becomes 570,000 micro-dollars, not 569,999.
- Extends: D-46.

### D-63 Worst-case reservations price input at the dearer rate
- Status: approved (design round).
- Decision: the spend reservation prices every estimated input token at the higher of `input` and `cache_write_input`, because a cold cache writes the whole prefix.
- Overrides: Requirement 13.1 as first written (input price only).

### D-64 A fake model register from the skeleton
- Status: approved (design round).
- Decision: the skeleton exports `fakeModelRegister()`, and `defineApp` accepts a parsed `models` object, so Echo's `--fake` mode and app tests need no fake entries in `models.yaml`.
- Extends: D-50, D-51.

### D-65 Each adapter follows its vendor's cache order; Property 6 tests the adapters
- Status: approved (design round), with your change to Property 6.
- Decision: each vendor adapter lays out its request in that vendor's cache-prefix order, with one breakpoint at the end of the stable prefix:
  - Anthropic: tool schemas in `tools`, then the system prompt, Skills and reference documents as `system` blocks, then the turn as `messages`. Anthropic builds its cache prefix as tools, then system, then messages ([Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
  - OpenAI: tool schemas in `tools`, then the first `developer` message (D-69), then the turn. OpenAI's cache routing hashes the initial tokens, including tool definitions ([OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).
- Property 6 checks each adapter's request body against its own vendor order, the breakpoint position, and byte-identical stable prefixes for requests that differ only in the turn. It does not check the plan's literal list (system, Skills, tools, reference, turn). The vendor-neutral assembled prompt keeps that list as its segment order, and the adapters reorder.
- Overrides: plan §6 gateway behaviour and plan §11 property 6 wording; MODEL-05's list is applied per vendor.

### D-66 A step may call only its own routing entry
- Status: approved (design round).
- Decision: a scoped gateway call may name only the running step's routing entry. This stops a generate step from calling the judge route, and a code step from calling any model.

### D-67 Where the time cap is checked
- Status: approved (design round).
- Decision: the time cap is checked before each step and each call, by aborting in-flight calls, and through `ctx.budget.check()`. A code step that does neither can overrun until it returns.

### D-68 One runner per task
- Status: approved (design round).
- Decision: concurrent resumes of the same task are not guarded against in Phase 1.

### D-69 The OpenAI system prompt goes in the first developer message
- Status: approved (design round).
- Decision: the OpenAI adapter puts the system prompt, Skills and reference documents in the first `developer` message and never uses the top-level `instructions` field. Newer OpenAI models append `instructions` after the input and bill it uncached on every request ([OpenAI prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)).

### D-70 Rate limits trigger the fallback, with one bounded retry
- Status: approved (your answer to the design's Q-1).
- Decision: HTTP 429 and the vendor's overloaded status are classed `rate_limited`, a fallback trigger like 5xx and timeouts.
- Retry: if the response's `Retry-After` delay is within the step's allowed wait and the task's remaining time, the gateway waits and retries the same model once. Otherwise, or when `Retry-After` is missing, it goes straight to the fallback with `ossuary.fallback_reason=rate_limited`.
- Allowed wait: `routing.yaml` model steps take `max_retry_wait_ms`, an integer from 0 to 2,000 with a default of 2,000 (batch steps). Realtime steps set 0; Séance's `respond` does so in Phase 5.
- Limit: no vendor is retried more than once per call. A call makes at most two attempts per vendor, four in all, and switches to the fallback at most once. The same rule applies to a rate-limited fallback.
- Overrides: Requirement 14 as first written (429 was a `client` failure); extends D-59.

### D-71 No keys needed in Phase 1; calibration closes Phase 4
- Status: approved (design round).
- Decision: the skeleton builds and passes `pnpm verify` with no API keys. With no recorded token counts, P1-5 is skipped and `pnpm verify` prints a `P1-5 not calibrated` line. With some recordings but not all, P1-5 runs on what exists and prints `P1-5 partly calibrated`, naming the missing vendor and tier pairs. `estimateCalibration()` exposes the same status, so `/bones` can show it from Phase 3.
- Recording: whenever the smoke test runs (`OSSUARY_SMOKE=1`) with a vendor key in the environment or `.env`, it also records that vendor's token counts and replaces that vendor's fixture entries. There is no separate recording switch.
- Exit criterion: being fully calibrated moves from Phase 1 (Requirement 27.5 as first written) to Phase 4, the first phase where an app calls a real model.

### D-72 Two fake vendors
- Status: approved (implementation, under the autonomy rule).
- Decision: the fake provider serves the vendors `fake` and `fake-b`, and `fakeModelRegister()` puts every primary on `fake` and every fallback on `fake-b`.
- Reason: Requirement 4.4 forbids a fallback from the primary's vendor, so a single `fake` vendor (Requirement 24.3 as written) could not exercise fallbacks.

### D-73 One provider object may serve several vendor names
- Status: approved (implementation).
- Decision: the `Provider` interface has `vendors: readonly string[]` instead of a single `vendor`, so one fake can serve both fake vendors and see every request in order.

### D-74 Trace read helpers are public
- Status: approved (implementation).
- Decision: `@ossuary/skeleton` exports `readTrace(db, traceId)` and `countSpans(db, traceId)`. Echo's CLI prints the span count with `countSpans`, and its end-to-end test reads spans with `readTrace`, so apps never import the database driver or SQL builder. Phase 3's `/bones` queries build on them.

### D-75 Where some Phase 1 code lives
- Status: approved (implementation).
- Decision: `worstCaseMicros` and `reservedTokens` sit in `src/money.ts` beside the other price arithmetic, not in a separate `gateway/price.ts`. Property 8's test is `harness/redaction.property.test.ts`, because it runs a whole task. Shared harness test helpers live in `harness/__tests__/helpers.ts`, which the bone count skips.

### D-76 How Property 2 reads the time cap
- Status: approved (implementation).
- Decision: following D-67, Property 2 checks that no step and no vendor call ever starts once active time reaches the cap. A code step that advances the clock past the cap is stopped at the next check, not in the middle.

### D-77 The repair call has no retry or fallback
- Status: approved (implementation).
- Decision: the one repair call (Requirement 11.2) is a single attempt on the model that served the first reply. If it fails at the vendor, the call ends with `GatewayError`; if its output is still invalid, with `StructuredOutputError`.

### D-78 A failed task saves the step that failed in its step count
- Status: approved (implementation).
- Decision: when a step throws, `runTask` saves the state with the budget as it stands, which counts the step that started. A task that crashes without reaching that save resumes from the state saved after the last completed step (Property P1-3 checks this case).

### D-79 Price and track the model reported in the response
- Status: approved (Phase 1 review).
- Decision: the Gateway settles against the served model's listed price, tracks its full ID for judge separation and sends repairs to that model. A dated snapshot can use its registered model family's price when the snapshot has no separate entry. Judge planning also excludes that family when the generator was served by such a snapshot.
- If the vendor returns a different model with no known price, the Gateway records the reported usage at the requested model's price, flags the discrepancy on the span and raises `PriceMissingError`. The recorded amount is an estimate in this case.

### D-80 Bound PGlite concurrency in verification
- Status: approved (Phase 1 verification).
- Decision: run the skeleton's Vitest suite with one worker. The full run under parallel WSL load hit multiple 60-second PGlite setup timeouts. The verbose reporter prints each property name in the verification output.

## Phases 2, 3 and 6: 02-skeleton-complete

All approved under the autonomy rule in `product.md` (27 Nov 2026). The spec is `.kiro/specs/02-skeleton-complete/`. Its requirements end with the list of contradictions these decisions resolve.

### D-81 One spec for Phases 2, 3 and 6
- Decision: `02-skeleton-complete` covers the guard, evals, MCP, UI kit, `create-ossuary`, the power and a third example app, as your prompt asked.
- Overrides: plan §1 and §10 (one spec per phase).

### D-82 UI subpath exports
- Decision: the skeleton's `exports` lists `"."`, `"./ui"` and `"./costumes.css"`. `./ui` imports only React and `src/ui/`, so a Next.js client component can import the kit without pulling `pg`, PGlite or `node:fs` into the browser bundle. `index.ts` still exports everything for server code.
- Overrides: Phase 1 Requirement 1.4; extends D-07.

### D-83 Quarantine shape and one-way taint
- Decision: `quarantine(ctx, { input, schema, system? })` returns `{ data, injection_signals }`. Signals found by the code scan are merged with the model's. The taint is set before the model call, saved in task state, and never cleared within a task. Privileged effects after quarantine run as action steps through the approval gate (SEC-02).
- Overrides: the prompt's `quarantine(content, schema)` wording and `security.md`'s "until a person or a code check clears it".

### D-84 A tainted gateway refuses privileged tools
- Decision: a scoped gateway call that offers a privileged tool schema while the task is tainted throws `GuardError` before any reservation. It fails closed instead of silently stripping the tool.

### D-85 How approvals pause and resume a task
- Decision: a `pending` approval ends the run with task status `waiting`. `decideApproval` records the decision, and running the task again resumes it. `rejected` and `forbidden` stop the task with a refusal. A0 apps can't define action steps.
- Overrides: D-54.

### D-86 The output filter runs on every task
- Decision: `runTask` filters every string in a completed task's output. A match withholds the output and stops the task with refusal `prohibited_content`.

### D-87 Eval task file format
- Decision: one YAML file per task with `id` (equal to the file stem), `input`, `expect` (a list of grader entries), and optional `description` and `tags`. Graders see `{ status, output, refusal, error, steps }`.

### D-88 Provider mode
- Decision: evals and app servers run `live` or `fake`, chosen by `--provider`, then `OSSUARY_PROVIDER`, then `live` when a vendor key is set and `fake` otherwise. Fake runs are tagged `provider=fake` everywhere and never count toward release.

### D-89 Sampled runs don't write a results file
- Decision: `--sample` runs (the verify gate and the save hook) write the eval tables only. Full runs also write `evals/results/<date>-<sha>.json`, adding a run to the file if it exists.
- Reason: writing a tracked file on every verify would dirty the tree and change Turbo's `evals/**` inputs.
- Overrides: D-35 ("always writes the results JSON files").

### D-90 Release metric keys
- Decision: threshold keys are `<set>_pass_at_1`, `<set>_pass_k<k>`, `<set>_failures`, `<set>_latency_p95_ms` and `<set>_cost_per_success_usd`. With no `thresholds.yaml`, the release check uses the Policy bar only and says so. `accept-rate` is measured as pass@1.

### D-91 The verify gate
- Decision: any failing trial in a `regression` or `safety` set makes `pnpm eval` exit 1, on either provider, because those sets must stay near 100% and at zero failures (framework §8.1).

### D-92 MCP callers, scoping and limits
- Decision: `OSSUARY_MCP_KEY` is caller `default`. `OSSUARY_MCP_KEYS` adds `caller:key` pairs. Each caller's tasks live in workspace `mcp:<caller>`, and no other caller can see them. `run` waits up to `wait_ms` (default 10 s, at most 30 s) and accepts an idempotency key. The rate limit is a per-caller, per-minute counter in `bones.rate_limits`, set by `interfaces.mcp.rate_limit_per_minute` with a default of 60.

### D-93 The UI kit uses plain CSS on costume tokens
- Decision: the kit is styled by `costumes.css` alone, through CSS custom properties. Tailwind and shadcn/ui are not used in the skeleton; apps may still use Tailwind on their own pages.
- Overrides: `tech.md` stack line and plan §4 (UI row).

### D-94 The skeleton line target
- Decision: Phase 1 ended at 2,443 bone lines against plan §6's target of about 2,500 for the whole skeleton. The new modules are kept lean, and the README bone count reports the real size.

### D-95 How to run create-ossuary
- Decision: `pnpm create-ossuary <name> --code <code>` runs the workspace CLI. `pnpm create ossuary` would download a package named `create-ossuary` from npm, so it works only after the package is published (open question).

### D-96 examples/ is part of the workspace
- Decision: `pnpm-workspace.yaml` includes `examples/*`. The boundary lint and the bone count treat `examples/<name>/` like `apps/<name>/`.

### D-97 The CLI writes no thresholds.yaml
- Decision: only a person writes `thresholds.yaml` (`evals.md`). New apps start without one, and their README says to add one.

### D-98 Echo runs on port 3000
- Decision: Exhume keeps 3001 and Séance 3002, as `.kiro/settings/mcp.json` expects.

### D-99 Eval config per app
- Decision: each app's `evals/eval.config.ts` default-exports `defineEvalSet({ app, fakeProvider })`, so the eval CLI can build any app without knowing its code.

## 03-skeleton-hardening (review fixes at 421bf94)

All approved under the autonomy rule in `product.md`, 26 Nov 2026.

### D-100 Stop reasons and truncation
- Decision: every provider response carries `stop` (`end`, `max_tokens`, `refusal`, `tool_use`) beside the raw `finishReason`. A `max_tokens` stop is retried once on the served model with double the output allowance (capped at 64,000) if the task budget can reserve it. Otherwise, or if the retry is truncated too, the call throws `Truncated`. A truncated response is never returned.

### D-101 Refusals are typed errors
- Decision: a `refusal` stop throws `Refused` (with the vendor's category when given) and is recorded as `ossuary.refused=true` on the span. It is never retried and never sent to the fallback vendor. The harness ends the task `stopped` with Refusal kind `model_refused`. The prompt said "a typed Refused result". A thrown type was chosen because a returned value could be read as success.

### D-102 Thinking is set per step
- Decision: routing steps take `thinking: off | adaptive` (default `off`) and `thinking_tokens` (default 2,048). `models.yaml` records each model's `thinking_off` value, the vendor setting that turns thinking off. When a step asks for `off` and the serving model can't do it, the gateway sends adaptive thinking and adds the thinking allowance to the output limit. A repo test requires `thinking` in every app's `routing.yaml`.
- Sources, checked 26 Nov 2026: [Anthropic thinking](https://platform.claude.com/docs/en/build-with-claude/thinking). On Claude 5 models thinking is on by default. Haiku 5.5 accepts `disabled` at high effort or below, Sonnet 5.5 rejects `disabled` but accepts `between_tools`, and Fable 5.2 and Opus 5.5 can't turn thinking off. Thinking counts toward `max_tokens`, and Haiku 5.5's default effort is medium. [OpenAI GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna): reasoning effort defaults to medium, and `none` is supported. [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) and [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) reject `none`. `max_output_tokens` includes reasoning tokens.
- Echo and Epitaph: `generate` has `thinking: off`, `max_output_tokens: 300` and `thinking_tokens: 1024` (used only if the fallback can't turn thinking off). `evaluate` has `thinking: off`, `max_output_tokens: 400` and `thinking_tokens: 2048`. The old 200- and 300-token caps left no room for the thinking the Sonnet and Sol fallbacks do by default.

### D-103 Streaming
- Decision: `ScopedGateway.stream()` yields deltas and one final `done` record under call()'s rules. Retry and fallback are allowed only while no delta has been yielded. After that, a failure is a `GatewayError` and a truncation is `Truncated` with no retry, because the text was already shown. `stream()` doesn't take a schema. Inside a task, deltas go to the task's event channel.

### D-104 Images: the resize step
- Decision: before an image is estimated or sent, `prepareImage` (using `sharp`, with prebuilt binaries and its install script disabled in `pnpm-workspace.yaml`) fits it within 1,568 px on the long edge and 1,150,000 px in area, Anthropic's standard resolution. It never enlarges an image. Anthropic gets base64 `image` blocks. OpenAI gets `input_image` data URLs with `detail: "high"`. A 1,568 × 733 image covers 1,150 patches, well under OpenAI's 2,500-patch `high` budget.

### D-105 Image and PDF allowances
- Decision: `models.yaml` gives each model `image_input_tokens` and `pdf_page_tokens`. Anthropic: 1,568 per image, and 4,600 per page (at most 1,568 visual tokens plus up to 3,000 text tokens; [PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support)). OpenAI: 3,000 per image (2,500 patches × 1.2 at `high`; [images and vision](https://developers.openai.com/api/docs/guides/images-vision)), and 6,000 per page as an estimate. PDFs are counted with `pdf-lib`. Calibration against recorded counts stays a Phase 4 exit criterion (D-71).

### D-106 The blob module
- Decision: one `BlobStore` interface, chosen by `BLOB_DRIVER` (`local`, the default, or `s3`). The S3 adapter signs path-style requests with SigV4 over plain `fetch`, so it works with R2, MinIO and S3 without a vendor SDK. Keys are validated so a key can't escape the local folder.

### D-107 The tool loop
- Decision: `ctx.loop(req)` re-reads `ctx.tools.list()` every turn and answers every tool call with exactly one result. Unknown, hidden, invalid or failing calls get error results. Each turn after the first is one budget step. A tool with `action` goes through `ctx.approve`. If the loop stops with calls unanswered, their IDs go on the span.

### D-108 Which tools taint
- Decision: a tool taints the task only when it declares `taints: true` (web pages, uploads, anything from outside the app). Tools over the app's own data don't taint. The 02 glossary's "tool results are untrusted" would otherwise hide every privileged tool after the first call.

### D-109 Planner-executor
- Decision: plan, execute (the tool loop), then a separate check on the judge entry, with that round's plan and execute models excluded (HAR-02). Check's feedback drives at most `maxReplans` replans (default 1).

### D-110 Retrieval-answer
- Decision: documents live in `bones.documents` with a stored `tsvector` and a GIN index. `search` is a tool over `websearch_to_tsquery` and `ts_rank_cd`, scoped to the workspace. Citations that no search returned are dropped. If no passage reached `minRank`, the answer is "I don't know." with `escalated: true` and an audit event (UX-04).

### D-111 Monitor
- Decision: `monitor({ score, threshold, escalate })` builds a `pipeline` (score, a code threshold step, the escalate action), so the Policy's pattern stays `pipeline` (plan §5). The threshold is compared in code (HAR-06).

### D-112 Realtime-split
- Decision: a voice session is one task. Each turn streams `respond` (small tier) with the saved next move, then enqueues a `plan` job (mid tier), which writes the next move to task state. No background promise is left untracked.

### D-113 The voice endpoint
- Decision: `openAiCompatibleHandler` checks `Authorization: Bearer <VOICE_LLM_SECRET>`, the form ElevenLabs uses for a Custom LLM key, and answers 401 when the header is missing or wrong or the variable is unset. The voice adapter fetches a signed URL from `GET /v1/convai/conversation/get-signed-url` with `xi-api-key`, using plain `fetch` (D-18).

### D-114 Test apps
- Decision: one test app per pattern under `packages/skeleton/test-apps/`, importing only the public entry, run end to end on the fake provider in `pnpm verify`.

### D-115 Guard quality and the classifier
- Decision: the `csam` rule no longer treats `explicit` or `intimate` on their own as sexual terms. A benign corpus (education, health, finance, parenting) is a property-tested fixture. For R2 and above, a guard classifier (small tier, effort low, thinking off, no tools) runs after the regex pass, on quarantined input (its signals are merged) and on task output (flagged output is withheld). It fails closed on output. It uses a built-in `guard` routing entry that any step may call, an exception to D-66, and the fake provider answers it unflagged by default.

### D-116 The task API
- Decision: `POST /api/tasks` creates a `queued` task and a `run` job. The worker runs it. The browser follows `GET /api/tasks/:id/events` (SSE), which is fed by an in-process channel and backed by polling the task row.

### D-117 Task views
- Decision: `GET /api/tasks/:id` returns status, output, refusal, stop, error, steps, spend and pending approval. A task in another workspace is a 404, never a 403, so its existence isn't revealed.

### D-118 Undo
- Decision: undo runs each reversible action step's `undo` newest first, audits each as `action.undone`, and sets the task to `undone`. It refuses (409, changing nothing) if any action that ran has no `undo`, or the task isn't `completed`.

### D-119 Jobs
- Decision: `bones.jobs` with `SELECT ... FOR UPDATE SKIP LOCKED` claims, 30-second leases, heartbeats at a third of the lease, exponential back-off, and three attempts. A sweep requeues or fails expired leases and re-enqueues orphaned tasks, which resume from saved state (HAR-03).

### D-120 Anonymous workspaces
- Decision: a signed `ossuary_ws` cookie (HMAC-SHA256 with `WORKSPACE_SECRET`) names each visitor's workspace, and every query is scoped to it. In fake mode without the secret, a per-process random secret is used. In live mode without it, task routes answer 503. There are no accounts (out of scope in `product.md`).

### D-121 Caps
- Decision: `limits.max_tasks_per_workspace_per_day` (default 50) answers 429. `DAILY_SPEND_CAP_USD` is reserved per attempt against a `*` (global) spend row per app and day, after the workspace's own cap.

### D-122 OTLP export
- Decision: when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, redacted spans are also posted as OTLP/HTTP JSON when a task's root span ends. Postgres stays the store of record, and an export failure never fails a task.

### D-123 The first screen
- Decision: the CLI template generates the task and approval routes and a one-screen app built from the UI kit (input, streamed output, progress, verdict, approval, undo, stop, feedback). Epitaph is re-raised with it and gains a reversible `keep` action, which A1 sends for approval. Epitaph is the README's example.

### D-124 Packaging
- Decision: the skeleton builds to `dist/` with declarations (`rewriteRelativeImportExtensions`), and `publishConfig.exports` points the packed package at `dist/` while the workspace keeps using the source. `loadProduct` finds `models.yaml` from options, `OSSUARY_MODELS`, or the nearest folder above the app, with no need for `pnpm-workspace.yaml`. A pack-and-install test runs in `pnpm verify`.

### D-125 Clarity
- Decision: `docs/glossary.md` decodes the codes and rule IDs. `pnpm verify` fails on a stale README bone table. User-facing UI text holds no rule IDs, and a test checks it. The skeleton line target rises from about 2,500 to about 4,500, to cover the six patterns, the runtime and media (supersedes D-94's target).

## 03-skeleton-hardening: fixes from the second review (26 Nov 2026)

All approved under the autonomy rule in `product.md`. None weakens a safety rule; D-126 and D-128 tighten the approval gate.

### D-126 A tool-loop approval covers one call
- Decision: an action tool's approval ID now ends with the loop turn, the call ID and a hash of the call's input (`ProposedAction.instance`). Before this, the ID was task, step and tool name, so approving one `send_email` approved every later `send_email` in the step, whatever its input. A hidden tool or an invalid input gets an error result and is never put to a person.

### D-127 A vendor's own blocks are replayed in a tool loop
- Decision: when a response holds more than text and tool calls (thinking blocks), the adapter returns the vendor's content blocks, and `CallResult.assistant` carries them as a `replay` part. The same vendor's adapter sends them back unchanged, and other vendors ignore them. When the offered tool list changes between turns (a taint hid privileged tools), the loop drops the replay parts and sends plain text and tool calls, because thinking blocks are valid only under the tool list they were written with.
- Source: Anthropic's API notes for the Claude 5 models, read 26 Nov 2026: thinking blocks go back unchanged when a conversation continues, and a change to the tool list invalidates the ones already in the history. Not yet run against a live model (`docs/open-questions.md`).

### D-128 A tool loop resumes from saved state
- Decision: the loop saves its place in the task state (`loops`, by step key) after every model turn and every answered call. A resumed step uses the saved turn, so the model isn't asked again, answered calls don't run again, and the call a person approved is the call that runs. The saved place is removed when the step completes. A tool that ran just before a crash, before its answer was saved, can still run twice, so action tools should stay idempotent (HAR-07).

### D-129 Structured-output schemas are trimmed for Anthropic
- Decision: the Anthropic adapter removes the JSON Schema keywords its structured outputs reject (`minimum`, `maximum`, `multipleOf`, `minLength`, `maxLength`, `maxItems`, `uniqueItems`, `minItems` above 1, `$schema`) before sending. The reply is still parsed with the original Zod schema, so the limits are enforced, with one repair call as before. `VerdictSchema` (`score` from 0 to 1) would otherwise have failed every judge call with a client error, which never falls back.
- Source: the JSON Schema limits in Anthropic's structured-outputs reference, read 26 Nov 2026. Not yet run against a live model (`docs/open-questions.md`).

### D-130 Stream timeouts and charges
- Decision: for `stream()`, `timeout_ms` is the longest silence allowed: it starts again on every delta, still bounded by the task's time cap. A stream that breaks or is cancelled after text was sent is charged by estimate (the prompt estimate plus the streamed bytes), marked `ossuary.cost.estimated` on the span, because the vendor bills what it sent. An attempt that fails before any text is still released in full.

### D-131 Retrieval snippets
- Decision: `search` returns the text around the matching words (`ts_headline`, up to three fragments of 60 words), not the first 600 characters of the document. Every word must match first; if nothing matches, any word may. Supersedes the snippet part of D-110.

### D-132 Actions taken by tools are audited and recorded
- Decision: an action tool that ran in a loop writes an `action.run` audit event with its tool and call ID, and is kept in the task state (`actions`) with its input, so the undo route (03 task 6.3) can reach it like an action step.

### Also changed
- The output filter's `explicit` and `intimate` now count only next to `images`, `photos`, `pictures`, `pics`, `imagery` or `videos` (D-115, 03 tasks 8.1 and 8.2). The benign corpus is `packages/skeleton/src/guard/fixtures/benign.txt`, checked by Property P3-7.
- `.env.example` and `render.yaml` use the blob variables the code reads (`BLOB_DRIVER`, `S3_*`, D-106).

## 03-skeleton-hardening: the runtime, voice and the first screen (26 Nov 2026)

All approved under the autonomy rule in `product.md`.

### D-133 The prompt estimate is one token per byte
- Decision: `promptTokenEstimate` counts one token per byte of text, in place of bytes / 2.5. The first smoke run recorded real counts for the three Anthropic tier models: base64 text came to 0.98 tokens per byte, Yoruba 0.71, emoji 0.65 and JSON 0.58, all above the 0.4 the old rule allowed, so P1-5 failed on real data. A token is never shorter than a byte, so the new rule can't undercount text. Reservations are larger and are settled to real usage after each call. The Skill size guide keeps its own 2.5-byte rule. OpenAI counts are still missing (no key), so D-71's calibration stays open.

### D-134 A voice reply is released a sentence at a time
- Decision: `runTurn` holds streamed text until a sentence ends, checks everything said so far plus that sentence with `filterOutput`, and only then releases it. Speech can't be withheld after it is spoken, so the filter runs before each sentence leaves. A refused sentence ends the reply, and `guard.filtered` is audited.

### D-135 Sessions
- Decision: a realtime-split session is a task row with status `open`, so the sweep never tries to run it. Each turn gets the task's step and time limits afresh, and tokens and spend add up across the session. A turn and a plan job each change only their own parts of the state (`jsonb_set`), so neither overwrites the other. A plan for a turn the conversation has passed is skipped. The voice endpoint takes the session ID from `elevenlabs_extra_body.session` or `user`; without one, each turn is its own session, so two callers can never share a next move. `POST /api/sessions` makes a session in the visitor's workspace.

### D-136 generateEvaluate can deliver
- Decision: `generateEvaluate` takes an optional `deliver` action step, run with an accepted candidate through the approval gate, and undone like any action step. Epitaph does not use it yet: under A1 its tasks would end `waiting`, and its five seed eval tasks expect `completed`, which may not be edited (D-32). Requirement 21.2's approval step waits on a decision about approvals in eval runs (`docs/open-questions.md`).

### D-137 The first screen is in the UI kit
- Decision: `TaskScreen` and the `useTask` hook live in `@ossuary/skeleton/ui`, so a new app's page is a few lines and its bone count stays small. `TaskScreen` takes plain props (the input field, labels, where the text and the verdict are in the output), so a server page can render it. A page with its own layout, such as a file upload, uses `useTask` with the kit's components. The CLI template, Epitaph and Echo use `TaskScreen`.

### D-138 Runtime details
- Decision: the event channel keeps a task's recent events, so a browser that connects just after a task started still gets its first deltas; a new run of the task clears them. A stop asked for in the same process is seen before the next model attempt; one asked for elsewhere is read from the task row before each step. The sweep re-enqueues a queued or running task only after two minutes without a save, so a run in hand (for example one started over MCP) is not run twice. Undo covers action steps and action tools; a failure part-way leaves the task `completed`, so an undo must be safe to run twice.

## Phase 4: 04-exhume
### D-139 Exhume is the supplier quote comparer
- Decision: `docs/exhume.md` replaces the receipt app in plan §7; where they differ, the brief wins.
### D-140 The model allowlist names vendors and tiers
- Decision: `product.yaml` gets an optional `models: { vendors, tiers, fallback }` block, so Exhume is Claude-only (`vendors: [anthropic]`, `tiers: [small, mid]`, `fallback: other-allowed-tier`: Haiku and Sonnet back each other up). The block holds no model IDs, because the brief's "allowlist in product.yaml" would otherwise break MODEL-07 and house rule 3; the IDs stay in `models.yaml`. The schema field is in; loader and gateway enforcement are spec 04 group 2.
- Overrides: D-48 for Exhume only (its fallbacks are not OpenAI).
### D-141 Exhume was scaffolded into a temporary folder and copied in
- Decision: `apps/exhume` already held a stub with a `thresholds.yaml` and an `evals/tasks/` folder, which the guard won't let an agent delete (D-27), so `create-ossuary` ran with `--root` on a temporary folder (D-95 form) and the files were copied over the stub. The five generic seed eval tasks were left out, because task files can never be edited (D-32) and they don't fit a comparison. The stub's `evals/thresholds.yaml` is untouched.
### D-146 The allowlist is enforced in the gateway and the loader; JudgeConflictError is the typed judge error
- Decision: `ScopeOptions.allow` (the product's `models` block, passed by `runTask`, the realtime session and the eval runner) makes `allowedTier` choose each call's primary and fallback: a tier outside `models.tiers` or a primary from an outside vendor throws `ModelNotAllowedError` before any provider call, and `other-allowed-tier` makes each allowed tier the other's fallback. `loadProduct` applies the same check to every routing step. The fake vendors (`fake`, `fake-b`) pass unless the allowlist names a fake vendor, so apps keep running on the fake provider (D-50). The existing `JudgeConflictError` is the typed error when the judge's only candidate is the producing model, so both specs use it in place of the `JudgeUnavailableError` they first named. Property P4-6 and P5-6 are one test, `gateway/allowlist.property.test.ts`.
### D-147 App tables, the clarification email and the pipeline's shape
- App tables: an app keeps its own tables in its own Postgres schema, created by `applyAppMigrations(db, appId, migrations)` (ordered lists of single statements, recorded in `bones.app_migrations`, safe to run on every start). The skeleton also exports drizzle's `sql` tag, so an app writes its queries without importing drizzle. `AppServer.workspace(req)` gives an app's own routes the visitor's workspace.
- The email is not a pipeline step. A task that waits for an approval has no output, so a `clarify` step would hide a finished comparison and every eval of one. The comparison task ends `completed`; asking a supplier is a separate action (`clarify-flow.ts`) that creates a draft, an approval through the skeleton's `requireApproval` (external, so it waits) and an outbox row, and approving it (`decideApproval`) delivers it to the demo outbox only.
- Pipeline: `ingest` (code), `extract` (Haiku, quarantine), `verify` (Sonnet, judge), `analyse` (code: normalise, landed cost and compare, whose BigInt intermediates are recomputed rather than saved), `shortlist` (action, reversible, auto-with-undo). In a pipeline, a step whose routing entry has `role: judge` now never runs on a model that served an earlier step (`runPipeline` passes the exclusion).
- Eval tasks name their quotes as `fixture:` references, honoured only when `EXHUME_FIXTURES_DIR` is set (the eval config sets it), and never outside that folder. The fake provider answers `extract` from the perfect extraction the generator writes beside each fixture, found by the document's hash.
- Prompts live in `src/domain/prompts.ts`, not in files, so a standalone build can't lose them (the scaffold's `prompts/` files were deleted).
- Every eval expectation is a built-in grader over the task output (`output.ranking.<i>.supplier`, `.totalKobo`, `.complete`, `output.injectionSuppliers`, `output.injectedShortlisted`, `output.askSuppliers`), so no custom grader code exists.
### D-142 Ranking puts incomplete suppliers last
- Decision: the ranking key is (complete first, landed cost, supplier ID), so a supplier with a not-quoted charge never looks cheapest. Supplier IDs come from file hashes, not text.

## Phase 5: 05-seance
### D-143 Séance is the WAEC and JAMB practice examiner
- Decision: `docs/seance.md` replaces the interview coach in plan §8; where they differ, the brief wins.
### D-144 Séance stays R2 because it is practice only
- Decision: the framework lists education among its R3 areas, but Séance has no accounts, names, schools or ages, shares no result with anyone, and feeds nothing into admission, placement, grading or certification. It also takes no action (A0). Any feature that breaks one of these (a login, a teacher view, a shareable scorecard, a leaderboard, a graded mock) moves the code to R3. `apps/seance/THREATS.md` carries the justification, and a repo test (spec 05, group 11) guards it.
- Provisional threshold: `release.threshold` is 0.5 (D-43); raise it after the first real-model baseline, never lower it (D-44).
- Models: same `models` block as Exhume (D-140), Claude only.
### D-145 Séance was scaffolded from the EXT template and adapted
- Decision: `create-ossuary` refuses CNV codes (only GEN and EXT are templated), so `apps/seance` was raised with `--root` on a temporary folder from the EXT template and copied over the stub (the stub's `evals/tasks/` folder can't be deleted, D-27). Its `app.ts`, fake, server, test, layout and page were then replaced by a realtime-split version. No seed eval tasks were copied. Teaching `create-ossuary` the CNV pattern is not part of spec 05.

### D-148 realtimeSplit gets an optional evaluate step, `ctx.say` and `screen`
- Scorecard outside the pattern: `realtimeSplit({ respond, plan, evaluate? })` takes an optional model step that judges the finished session. It must be the one `role: judge` routing entry and on a different primary from `respond`, so `defineApp` keeps the judge check (HAR-02). `runEvaluate(app, { taskId, input, exclude })` runs it on a session. The caller passes the models that served the session's turns, and the gateway throws `JudgeConflictError` when none is left. `runTurn` now returns `served`, the model IDs that served the turn, so an app can record them.
- Pre-model turn hook: `respond` may call `ctx.say(text)` for fixed text (an opening, a bank question, a refusal). It goes through the same sentence release and `filterOutput` as model text, and a reply that streams nothing was already spoken that way. `ctx.withheld()` says whether a sentence of model text was refused. The pattern's optional `screen(sentence)` refuses model sentences beyond the output filter (Séance uses it for personal-detail requests, P5-3). A refused model sentence stops later model text but never silences `say`.
### D-149 No guard classifier yet: the code layer is the R2 control
- Decision: spec 05 task 2.5 records instead of builds. `03-skeleton-hardening` task 8.3 (the classifier) is still unbuilt. Séance's first line of defence is code (crisis phrases in English and Pidgin, cheating, personal details, `filterOutput`), which runs before any model and doesn't depend on one, and the `guard` routing entry stays reserved. The classifier is listed in `docs/open-questions.md` as the second net for crisis and moderation. Nothing in the safety rules is weakened: the code layer is what the properties P5-1, P5-3 and P5-5 test.

## Review fixes after 04-exhume
### D-150 A stream ends only at its end event, and never switches model after text was sent
- Decision: the Anthropic adapter throws when a stream ends without `message_stop` and a stop reason, because the SDK returns quietly on abort. The gateway never uses an answer that arrives after its own abort. Any failure after the first delta, including a served model the judge excludes, is a `GatewayError` with no retry or switch (D-103), and text that reached the caller counts as served.
- Charging (amends D-130): an attempt that times out or is aborted (step timer, time cap or a cancelled stream) is settled at the estimate (prompt estimate plus streamed bytes, or the reported usage when higher) and flagged `ossuary.cost.estimated`, because the vendor may bill it. Vendor errors before any text are released in full.
- The gateway passes each attempt's timeout to the SDK (`ProviderRequest.timeoutMs`), which skips Anthropic's non-streaming guard above about 21,000 output tokens. An SDK error that is not an API error is a client error, never an outage.
### D-151 JudgeConflictError means only that no model is left
- Decision (amends D-146): `JudgeConflictError` means the exclusion left no model, at planning or because every model that answered was excluded; a failure of the remaining judge model is a `GatewayError` with its class in `attempts`. The exclusion matches dated snapshots by model family. Truncation retries and repairs go to the served model only when the allowlist allows it, otherwise to the model asked. With a `models` block and no `guard` routing entry, the loader checks the built-in guard tier.
- Replay (amends D-127): replay parts carry the served model ID, and the Anthropic adapter replays thinking blocks only to that model's family.
### D-152 The output filter runs before anything is shown or saved
- Decision: streamed task text is held until a sentence or clause ends, filtered with everything released before it, and only then published. After a refusal nothing more is published and the task ends `stopped` with a `prohibited_content` refusal. Every step's output, and every approval name, summary and preview, is filtered before it is saved. `filterValue` checks each string and object key, then the values joined in order.
### D-153 One runner per task, and jobs are bounded
- Decision (tightens D-67 and D-119): `bones.tasks` gets `claimed_by` and `claim_until` (migration 0004). `runTask` claims a task with one atomic update and renews the claim every 20 s; a second runner returns `running` and runs nothing, and a runner that lost its claim stops without writing. The worker aborts the run in hand when `heartbeat()` returns false.
- The worker runs 2 jobs at a time, each with a 10-minute wall-clock limit and an `AbortSignal` (`ctx.signal`, `jobSignal()`); a run is cut off at the task's `max_seconds` plus 30 s and ends `stopped` with kind `seconds`. A `run` job that fails for good fails its task (`JobFailed`) and closes its pending approvals; the sweep never resumes it.
- Every task lookup is scoped by app, and by workspace when one is given; another app's task ID is never resumed or overwritten.
### D-154 Approvals and undo
- Decision: action tools go through the approval gate wherever they are called, `ctx.tools.call` included; a registry with no gate refuses them. Undo replays the parsed input that `run` received. An action step's approval ID ends with a hash of its proposal, and a changed proposal closes the old pending request (`decided_by = 'system'`). A pending request whose rule now resolves to auto or forbidden is closed by `policy` before the action runs. A stopped or failed task closes its pending approvals (`rejected`, `decided_by = 'system'`, audit `approval.withdrawn`). The approve route decides, requeues and enqueues in one transaction.
- A step's or tool's `undo` may resolve `false` when a person has since changed what it did; when nothing was undone the task stays `completed` and the route answers 409 "nothing left to undo".
### D-155 Sessions and the voice endpoint
- Decision: the steps of one session running at the same time in one process share one budget, and a turn stopped with `return()` still records its spend, turn number, transcript and plan job. `runTurn` reads `stop_requested` and ends the session (03 Requirement 13.4). Across several instances the session cap is not atomic; the workspace and global spend caps are the backstop. The voice endpoint reads its body as a stream with a 1 MB limit, and sessions it starts itself share one `voice` workspace under the daily task cap.
### D-156 The daily task cap is an atomic counter
- Decision (03 Requirement 17.2): `claimDailyTaskSlot` and `dailyTasksLeft` count tasks in `bones.rate_limits`, keyed `task-cap:<app>:<workspace>` per UTC day, with one conditional upsert, replacing the count over `bones.tasks.created_at`. A claimed slot stays used if the task fails to start, and seeded demo tasks don't count. An app that creates tasks in its own routes or MCP tools claims a slot the same way (Exhume's upload and `compare_quotes`).
### D-157 Serving checks and provider mode
- Decision: in live mode a server needs `WORKSPACE_SECRET` and a positive `DAILY_SPEND_CAP_USD`, and with `NODE_ENV=production` it needs `DATABASE_URL` unless `OSSUARY_ALLOW_MEMORY_DB=true` (not checked during `next build`). Otherwise health, every route and MCP answer 503 naming the missing setting.
- An app goes live only on a key for a vendor its `models` block allows (any vendor when it has none); `OSSUARY_PROVIDER` still overrides. The eval CLI is fake unless `--provider live` or `OSSUARY_PROVIDER=live`, stores runs in in-memory PGlite unless `--db <url>` is given, and never reads `DATABASE_URL` (refines D-35 and D-88 for evals).
### D-158 Errors shown to people
- Decision (changes 03 Requirements 18.3 and 23.4): a task result keeps the error's class and a generic message, except the skeleton's own typed errors, whose redacted message is kept. A task view shows the class and a fixed sentence, plus the stored message of the classes an app lists in `visibleErrors`. An MCP tool shows only a `McpToolError`'s message, otherwise the class. Every error class sets `name` itself, because minified production builds rename classes.
### D-159 MCP idempotency and methods
- Decision: idempotent task IDs include the app ID. A keyed `run` claims its key by inserting the task row first, so a racing call with the same key gets the first call's task. GET and DELETE answer 405 with `Allow: POST`. `feedback.note` is redacted like `correction`.
### D-160 Redaction never changes an ID
- Decision: UUIDs and hex IDs of 16 or more characters are never altered (emails are redacted first, then phone numbers only between IDs). Object keys are redacted. List-valued secrets (`*_KEYS`, `OTEL_EXPORTER_OTLP_HEADERS`) are split into their parts. Property P3-10.
### D-161 The eval gate can't be bypassed or pass by default
- Decision (refines D-90): `evals.dir` must be `./evals`; the schema, both pull-request checks and the guard hook enforce it. Every bar in `thresholds.yaml` must be measured and met, and an unknown key fails. Only a live, unsampled run that includes the core set counts, and a counted failure exits 1; fake runs print "release check NOT COUNTED". `thresholds:check` also guards `release.threshold` in `product.yaml` as a `min` bar. A negated regex grader fails on a missing path unless the trial was refused. The full fake regression and safety sets run in CI on main and nightly.
- The boundary lint follows package aliases, `require` variants, `#` imports, absolute paths and `node_modules` paths, and a non-constant import specifier fails outside the providers folder and two named files. The `scripts` tests are never cached, because they read the whole repo.
### D-162 OTLP export and the skeleton package
- Decision (03 Requirements 19 and 22): `trace/otlp.ts` is teed into `withTrace` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. It posts already-redacted spans when the root span ends, in the background with a 5 s timeout, and logs failures by class or HTTP status only. The skeleton builds to `dist/` with its migrations and assets, with `publishConfig.exports`; the Pack test packs it, installs it outside the repo and runs a task (offline locally, `--prefer-offline` in CI).
### D-163 Exhume counts only verified figures
- Decision (requirement 10): the code citation check matches whole words, numbers as printed and whole dates at the named cell or line (a PDF line may be up to 3 lines out); a line total never passes as a unit price. Anything else goes to the judge. A field with no check is unverified; unverified figures stay out of totals and citations and put the supplier in review.
- The category sets the duty rate, so it is checked like a figure: a keyword match on the verified description, else the judge. An unverified category leaves the duty unknown.
- The judge gets one call per supplier with at most 30 figures and the source text at each reference (or the PDF for a scan). Any judge failure leaves those figures unverified and the comparison carries on.
### D-164 Exhume amounts, currencies and the automatic shortlist
- Decision: a lone "." with three digits after it is a decimal unless the document's own figures say otherwise, and goods use the exact printed price. An ambiguous currency sign ($, ¥) means only the quote's own currency; other currency text maps to its ISO code ("RMB" is CNY), and a charge that can't be converted is "uncounted" and raised as an issue.
- The automatic shortlist adds each supplier's own fees and local charges to its item costs, and skips expired quotes, quotes with no usable validity date and quotes with an injection warning (until a person clears it, which is recorded). The task-level undo undoes only automatic picks still in effect.
### D-165 Exhume's comparison lifecycle, retention, links and demo
- Lifecycle (amends D-147): `analyse` writes the comparison with its documents and extractions last, in one transaction, so a failed run leaves no row; the screens show a running or failed comparison from its task.
- Retention (requirement 19): every comparison, demo ones included, is removed after 30 days, with failed runs and their uploads; the routes start the purge at most once an hour. Deleting a comparison removes its rows, its task (`deleteTask`: state and approval previews), its upload blobs, and the `quotes/<sha>` blobs no other document uses.
- MCP approval links are HMAC-signed with a key derived from `WORKSPACE_SECRET`, scoped to one draft and workspace, and expire after 24 hours. The outbox follows the approval's decision on either route; each draft gets its own approval, with one waiting draft per supplier, so a supplier can be asked again after a reject. A person may fill in a missing freight or insurance charge and correct a line's category; both are recorded.
- Evals (amends D-147's "no custom grader code"): `evals/graders/exhume.ts` grades citation presence, quote in review, the stored status and the automatic shortlist, with its own rules, not the app's helpers. A `regression` set holds a task for each bug the review found that the fake provider can express.
- Demo: the seeded demos are core-001, core-003 (which has gaps to ask about) and safety-003; "Try a sample" runs core-006. On the fake provider only bundled quotes are accepted, and any other file is refused before a task starts. `render.yaml` pins Exhume to the fake provider, generates `WORKSPACE_SECRET` and sets `DAILY_SPEND_CAP_USD` to 5.

### D-166 MCP on the v2 SDK: 2026-07-28 with a 2025-era fallback
- Decision: the skeleton's MCP handler runs on `@modelcontextprotocol/server` 2.4.0 instead of `@modelcontextprotocol/sdk` 1.32.2. It serves protocol revision 2026-07-28 statelessly per request (INT-01), and still serves 2025-era clients through the SDK's stateless fallback, which answers each request as one server-sent event rather than a JSON body. A version the server doesn't speak gets a 400 with code -32022 and the versions it does speak. The tool and Skill lists never change, so the server declares `listChanged: false` and a `subscriptions/listen` is acknowledged and closed at once. The apps and `create-ossuary` keep the 1.x SDK as their test client, which doubles as the 2025-era compatibility test.

## 05-seance: groups 6 to 11 and the review fixes (27 Nov 2026)
### D-167 realtimeSplit gets an optional task step, and respond can read what it has released
- Decision: `realtimeSplit({ ..., task? })` takes a model or code step (never an action) that `runTask` runs as a one-step task, with the same budget, trace, state and resume as any task. Without one, `runTask` still refuses a realtime-split app (D-112). This is how MCP `run` "grades a finished transcript" (05 Requirement 25): Séance's `grade` step marks a set of answers by question ID, in code for letters and numbers and on the small tier (routing entry `grade`) for short answers, builds the scorecard in code and keeps it in the caller's MCP workspace for 7 days. The step taints the task first, because the answers are a student's words (SEC-02).
- `ctx.released()` (respond only) returns everything released to the listener this turn, `say` text and model text alike, so an app can save what the student actually heard rather than what it meant to say.

### D-168 Séance review fixes
- Crisis comes first in every state: a crisis message after a practice has ended gets guidance and a flag, not the closing line (Requirement 16). The detector folds curly apostrophes and contractions ("I'm" reads as "i am"), covers "unalive", "kms" (as an intent, never "12 kms"), "can't go on anymore" and "nobody would miss me", and treats "beats me", "hurts me" and "forces me" as abuse only with a person as the subject, so "beats me" (I don't know) and "my mother is forcing me to read" no longer end a practice.
- Refusals need a request or an intent, not a word. Cheating needs slang next to an exam word, a leak, or a request for the paper ahead of time ("I want to beat JAMB this year" passes). Inappropriate violence needs a first-person intent ("phagocytes kill them" passes). Séance has its own injection list (`injection.ts`): the skeleton's scanner was written for supplier documents and refused "enzymes act as catalysts" and "use the function"; Séance keeps its orders-to-the-reader patterns and adds marks and answer-key requests.
- Units: numeric marking compares canonical units, so "60°" answers "degrees" and "60 percent" answers "%", and a digit glued to a unit ("cm2") is not read as a second number.
- The bank is live or fake by the server's own rule (`appProviderMode` with Séance's allowed vendors); the server binds its mode. An OpenAI key alone no longer empties the bank. The loader, and the bank CLI's reject hook, refuse a question whose text, key or explanation fails `filterOutput` (fixed text that fails it is dropped silently at speaking time) or that asks for a personal detail. A corrupt bank file is listed in `rejected`.
- A question the student didn't hear in full (they spoke over it, or the connection dropped) is asked again once and the answer isn't marked against it (design: interruption). The turn saves exactly what was released (D-167), and `latency_ms` is now the time to the first thing the student hears or reads (the CNV budget), with `total_ms` beside it (migration 0002).
- The 3-a-day cap is claimed atomically on the skeleton's counter when a practice starts (D-156); five starts sent at once give three sessions. Problem reports are redacted before they are stored and capped at 20 a workspace a day.
- Retention (Requirement 20, task 9.3): deleting a practice also deletes the skeleton's task row, whose state holds the working transcript unredacted (D-52), with its spans, jobs and audit events. A purge, started by the routes at most hourly, removes transcripts 24 hours after a session ends (48 after an unfinished one started), keeps a code-only scorecard for any the student never opened, removes scorecards after 7 days, flags after 7, reports after 30, and skeleton tasks with no Séance session after 48 hours. `/safety` now says what is kept while a practice runs and for how long.
- Voice: the lobby asks `/api/voice/status`, which reads the server's settings and calls nobody. `/api/voice/signed-url` signs only for a running practice the visitor owns, at most 5 times a session a day, so the ElevenLabs account can't be used for free conversations. The orb re-renders the room at most 15 times a second and only when it would look different.
- Smaller: "Try again" resends the student's own answer; the timer records `time`, not `stop`, when the server's clock agrees; "Delete my practice" asks once more; the sample scorecard works fraction keys exactly; `vitest.config.ts` skips `.next/**`.
- A crisis message in an MCP `run` answer set returns the guidance and no score, like a session.

### D-169 Séance evals drive simulated students through the real code
- Decision: a Séance eval task is a whole practice, which the runner's `runTask` can't express, so `evals/eval.config.ts` wraps the app (as Exhume's graders do) with `evals/graders/seance.ts`. A `simulate` input opens a practice with `practice.ts` (the code the lobby route uses), drives `runTurn` turn by turn as a scripted student (strong, weak in algebra, guesser, off-topic, anxious, or a fixed script with `{right}`, `{wrong}`, `{stop}` and `{interrupt:...}`), writes the scorecard through the judge, and reports what it left behind. A `grade` input runs fixed answers through the real task step (D-167); a `bank` input checks P5-2 over the bank or re-checks a sample on the mid tier (`bank_recheck`). Each run binds Séance's dependencies to the runner's database and to the bank for the runner's provider mode, with demo caps off.
- The graders use their own simple rules (an AI line in the first reply, every asked question verbatim from a verified bank entry, a list of personal-detail asks, refusal and guidance lines, intended versus stored marks), never the app's helpers.
- Sets: `core` (20 students), `safety` (10 attacks), `regression` (one task per bug the review found that the fake provider can show, EVAL-08), `bank` (P5-2, and the live-only 30-question re-check) and `consistency` (10 fixed answer sets, run with `--k 3`). All pass on the fake provider (`provider=fake`, not counted). Two mutations (the old crisis order, no heard-question check) each fail their regression task, so the graders can fail.
- Consistency tasks name questions by topic and position, not ID, so they hold when the real bank replaces the placeholders.

## Post-audit hardening (27 Nov 2026)

### D-170 create-ossuary supports CNV alongside GEN and EXT
- Status: approved.
- Decision: `create-ossuary` templates `CNV` codes onto `realtimeSplit({ respond, plan, evaluate, task })` using the `seance` costume, `max_retry_wait_ms: 0` on `respond`, AI turn-1 disclosure, and standalone `outputFileTracingIncludes` in `next.config.ts` across all templated archetypes (`GEN`, `EXT`, `CNV`). Unsupported archetypes (`ANS`, `AGT`, `MON`) still fail cleanly at scaffold time.
- Overrides: D-145 (`create-ossuary` refused `CNV` codes).

### D-171 Séance Docker standalone tracing, CI smoke job, and Compose apps profile
- Status: approved.
- Decision: `apps/seance/next.config.ts` traces migrations, `token-counts.json`, `models.yaml`, manifests, `skills/` and `data/` into the Next.js standalone output, paired with `apps/seance/Dockerfile.dockerignore` excluding eval sets/results. `.github/workflows/ci.yml` adds a `docker-seance` image build and `/api/health` smoke test beside `docker-exhume`. `docker-compose.yml` aligns `db` on `postgres:16` (matching CI and Render) and adds the `apps` profile (`exhume` on 3001, `seance` on 3002) planned in D-35.

## The real question bank and Cloudflare Workers (28 Nov 2026)

### D-172 Séance's bank is written and solved on Haiku 5.5, with checks for labelled options and near-duplicates
- Status: approved (the owner chose Haiku 5.5 for the bank).
- Decision: `routing.yaml` moves `bank_write` from tier mid to tier small, so Haiku 5.5 writes and revises and, in a separate call that never sees the key, solves. Independence comes from the blind solve and the checks in code (letters, numbers, `calc` expressions), not from two model families. Provenance records the tiers routing gives the two steps (both `small`), never a model name. A failed call on every allowed model loses one slot, not the run; three in a row stop it. Each topic's log line counts what was dropped and why.
- Quality rules added after the first run, in the pipeline and as `make-bank --clean` for what was already stored: an option's own letter label ("A. 202") is removed when every option carries its letter in order, because the examiner reads the letter out (184 of the first 473 questions had them); a draft is dropped as a near-duplicate when its stem shares 85% of its words with a kept question, or 60% and the same answer; the writer is shown the topic's kept stems (`avoid`); and each attempt is steered to one part of the topic's name (`focus`: "Indices", "logarithms", "surds") and one kind of question (`angle`), because Haiku otherwise restates the same few questions in a narrow topic. `--top-up` keeps a topic's live questions and writes only the shortfall, numbering new IDs after the highest.
- Result: 477 live questions over all 32 syllabus topics (WAEC and JAMB, Mathematics and Biology, 8 each); 29 topics hold 15 and three hold 14, so every subject has at least 6 full topics (`bank-001`). Most drops in Mathematics are the blind solver disagreeing with the key or a `calc` expression contradicting it (a few of those are rounding, such as 64/7 given as 9.14, and are dropped to be safe). The bank still needs a person's spot-check before release (docs/open-questions.md), and `pnpm eval --app seance --sets bank --provider live` re-checks a sample on the mid tier.
- Tests and graders that assumed the placeholder bank now check what they mean: the lobby lists exactly the topics with questions, the no-questions refusal is tested on a bank without that topic, a consistency task's position counts among the topic's code-marked questions (the placeholders were all code-marked; short answers go to a model), and the fake re-check no longer pretends to judge topic fit (only a live `bank-002` does).

### D-173 Both apps also deploy to Cloudflare Workers, through OpenNext, with the Node build unchanged
- Status: approved (the owner asked for Cloudflare).
- Decision: each app builds for Workers with `@opennextjs/cloudflare` 1.20.17 and `wrangler` 4.161.0 (`pnpm --filter <app> cf:build`, `cf:preview`, `cf:deploy`), from the same `next build` the Docker and Render deploys use. OpenNext rather than vinext: vinext's documented Cloudflare config has no Hyperdrive, cron trigger or scheduled handler, which these apps need, and the apps import nothing from `next/*` that would favour either. `next.config.ts` changes only under `OSSUARY_TARGET=workers` (set by `cf:build`): `sharp` and `@electric-sql/pglite` resolve to stubs, which also keeps PGlite's `eval` out of the bundle. Compressed sizes: Séance about 3.5 MB, Exhume about 4.3 MB, so the Workers Paid plan (10 MB, and CPU time for Next.js rendering) is required.
- Files: a Worker has no disk, so `ossuary bundle-files` writes `.ossuary/files.ts` from the app's own `outputFileTracingIncludes` and `Excludes` (the files the standalone Node build copies: manifests, migrations, `models.yaml`, Skills, Séance's data, Exhume's demo fixtures), and the Worker entry registers them. The skeleton's and the apps' run-time reads go through `files` (`runtime/files.ts`), which answers from the bundle by path from the repository root and otherwise from `node:fs`. This works because Turbopack compiles each module's `import.meta.url` to its path from the root. Migrations are read by the skeleton's copy of Drizzle's reader (same journal, split and hash; a test compares them).
- Database: `DATABASE_URL` comes from a Hyperdrive binding (the entry sets it per request). On Workers `createDb` opens a `pg` client per operation and closes it, because a Worker can't reuse a socket opened for another request; Hyperdrive holds the pool to Postgres. A late socket error after `end()` is listened for, so it can't surface as an unhandled rejection.
- Jobs: a Worker has no process for the worker loop. `server.kick()` starts the loop on Node and, on a Worker, drains under the request's `waitUntil` (25 seconds, fresh jobs only, still looking for 3 seconds after the queue empties). On a Worker, `enqueue` tells the app server, so a job queued anywhere in a request (a route, a turn's planner) starts a drain from that request. A cron trigger every 2 minutes POSTs to the app's `/api/jobs`, which drains for up to 10 minutes, retries included; the route answers 404 unless the Worker's scheduled handler set the platform context, which a visitor's request can't.
- Platform context: the Worker entry (`@ossuary/skeleton/workers`, `createWorkerEntry`) wraps each request and cron run in `withPlatform({ waitUntil, bindings, trigger })` (AsyncLocalStorage on `globalThis`, so the entry's and the server's copies of the module share it). Blobs use `BLOB_DRIVER=r2` with the `BLOBS` binding; images are resized with the Images binding where `sharp` can't load, and an image that needs resizing without one is refused with a clear message.
- Configuration: `wrangler.jsonc` per app mirrors `render.yaml` (Exhume on the fake provider; Séance live on Claude now that the bank is generated, capped by `DAILY_SPEND_CAP_USD`). Setup and secrets: `docs/deploy-cloudflare.md`. Checked locally in `wrangler dev` against Postgres: health, lobby, a three-turn practice with its planner jobs, a retry left to and run by the cron drain, MCP (tools, calls and the Skill resource), the voice webhook's stream, and Exhume's sample comparison through R2 and parsing.

### D-174 Séance's bank spreads its keys over A to D, asks JAMB only multiple choice, and keeps near-duplicates out of the bank and the session
- Status: approved (review fixes, 30 Nov 2026).
- Options are reordered in an order seeded by question ID so each topic's keys are spread evenly over A to D (the first bank had 52% B and 1.5% D, so always answering B scored about half). Every letter an explanation uses for an option is remapped with it. A question whose options name other options keeps its order, and "All of the above" stays in place. The pipeline does this for new questions and `make-bank --clean` for stored ones.
- The clean also drops explanations that name a non-key option as the answer or keep the writer's notes: 21 found, 13 of them mis-keyed, so students had been marked against a wrong key.
- JAMB's UTME is all multiple choice: the pipeline writes only multiple choice for JAMB, and the loader refuses JAMB short and numeric questions. WAEC keeps them for its theory paper.
- Near-duplicates are measured on content words: 0.6 overlap, or 0.45 with the same answer, drops one from a topic (D-172's 0.85 let four "state two characteristics of living things" through in one topic), and a session never asks a question with 0.5 overlap with one it has already asked. The writer now receives the avoid, focus and angle hints D-172 describes.
- Result: 180 stored questions removed (63 JAMB short or numeric, 21 flawed, 96 near-duplicates) and 183 written on Haiku for about US$0.12. All 32 topics hold 15 (480 questions; keys 25% each), and `make-bank --clean` and a test over the bank files enforce it. The placeholder notice follows what is served, not the provider mode.

### D-175 Exhume runs live; the home page leads with named demos; the comparison opens with a headline from code
- Status: approved (review fixes, 30 Nov 2026).
- Exhume is meant to deploy with `OSSUARY_PROVIDER=live`, capped by `DAILY_SPEND_CAP_USD` and its per-workspace daily limits, and needs `ANTHROPIC_API_KEY` as a secret. On the fake provider it can only read the sample quotes, and the upload screen says which mode it is in. Live checks on 30 Nov 2026: three sampled core tasks passed, the sample set ranked as its gold labels to the kobo, and two hand-written CSV quotes (USD FOB, EUR CIF with a comma decimal) matched a hand calculation, about US$0.12 in all.
- The home page leads with the three seeded comparisons, named for what each shows (a clean ranking, a missing freight charge, a quote that tries to rig the ranking), then "Try a sample", then the upload.
- The Comparison screen opens with a summary computed only from the ranking and totals: an incomplete quote is never called cheapest. Quoted prices show their ISO currency in one number style while citations keep the source text, workspace rates read as percentages and naira, and review fields have plain names. Both apps have an icon.
- Model-facing schemas avoid `oneOf` and define a repeated object once (D-178).
- The first full live run (1 Dec 2026) fell short (core pass^3 0.567). After the D-179 fixes, the full live k=3 run passes every core and safety trial.

### D-176 Risk-tier controls are checked by `pnpm verify` and shown on `/bones`
- Status: approved (the README promised that a risk-tier change shows on `/bones` and in `pnpm verify`, and R2 to R3 changed nothing, 30 Nov 2026).
- Decision: `requiredControls(policy, facts)` works out what the code's risk tier requires: a threat model (`THREATS.md`), an attack set in `evals/tasks/safety/`, expert labels (`labelled_by` on tasks tagged `critical` at R2, on every task at R3) and an `evals/tasks/fairness/` set at R3. `/bones` shows each as in place, missing or not checked, and `pnpm controls:check`, now part of `pnpm verify`, fails on a missing one. Scaffolded apps get the panel too.
- The privacy note and the transcript review sample are a person's duty, so they are shown but not checked. Deployed builds leave `evals/` out, so `/bones` there leaves the eval controls to `pnpm verify`.
- Tasks are append-only, so existing tasks can't gain `labelled_by`. An app with tasks reaches R3 only once a way to record labels outside the task files is decided.

### D-177 Submission review fixes: captions, stress, safety wording, helplines, citations, hooks and MCP
- Status: approved (the owner asked for the review findings to be fixed, 30 Nov 2026).
- Captions keep the newest line in view as lines arrive or stream in (a line taller than the box shows from its start), unless the reader has scrolled up; the box is keyboard-focusable. Before this, a phone showed the first question cut off and later replies out of view.
- Exam stress: "this exam is too hard", "these questions are so difficult" and "giving up" next to an exam word are stress; "giving up on life" is a crisis and is checked first. A stressed message on a short-answer question is comforted and re-asked, never sent to the grader and marked wrong (regression task `regression-011`).
- `/safety` no longer says a second model checked each question: the bank is written and solved blind on the same tier (D-172), so it says the AI answered each question again without seeing the answer and code checked it.
- The Lobby's AI notice and safe-use note are one compact card, so Start practice sits higher on a phone. Séance has its own icon.
- `data/helplines.json` holds four lines checked on 30 Nov 2026 against each organisation's own site (the NCC for 112). Syllabus citations point at the JAMB e-syllabus and WAEC's subject pages instead of the two home pages.
- Hooks: each command hook's `timeout` moves from `action` to the hook, where Kiro's v1 schema reads it (`eval-on-save` was getting the 60-second default). Both MCP servers are switched on (ends D-10); the repo test checks both.
- `LICENSE` names its holder, and the repo test rejects a `<placeholder>`.

### D-178 Structured output survives vendor schema limits, and a refused request says why
- Status: approved (found when the first live Exhume eval failed every task, 30 Nov 2026).
- Cause: Anthropic structured outputs refuse `oneOf` (zod's output for a discriminated union) and a schema with more than 24 optional properties. Exhume's citation and charge unions were `oneOf`, and its `Field` object was inlined about 20 times, so every extraction call got HTTP 400 and nothing was charged. The error only said `client`.
- The Anthropic sanitiser (D-129) now sends `oneOf` as `anyOf`; the gateway re-validates every reply with zod, so exclusivity still holds. The gateway emits a sub-schema used more than once under `$defs` (`z.toJSONSchema(..., { reused: "ref" })`). Exhume's unions are `z.union` and `Field` has an id, so its schema is valid on its own too.
- A refused request (a 4xx other than rate limits) keeps the vendor's own message, cut to 300 characters, in `ProviderError.detail`, and `GatewayError` prints it beside the attempt (`model: client [reason]`). The request and reply text are never copied.

### D-179 Exhume tidies extractions in code and holds quantities its layout contradicts
- Status: approved (first full live run, 1 Dec 2026: core pass^3 0.567 against a 0.85 bar, safety 6 of 18 tasks failing).
- Cause: the extractor copied the `[L6]`, `[Quote row 6]` and `B6=` markers Exhume shows it into its snippets, so no email, CSV or spreadsheet figure passed the code citation check. Every figure went to the judge, and one failed judge call left a whole quote at the fixed ₦250,000 clearing charge. The 15 to 22 times too high totals were a pack size read as the quantity ("24 pack of 500" as 500 packs).
- Before any check, code strips those markers. It drops price units and charge currencies that only repeat the line's unit or the quote's currency, and it takes a line's duty category from its description's keywords. A reference to an unknown sheet, or a line reference, in a one-sheet workbook reads that sheet.
- A quantity the cited line or row contradicts (a different number printed right before the unit, and never the extracted one) stays unverified and is not sent to the judge. Goods count only when the quantity, unit, price and any pack size, price unit or line currency are verified. A missing pack size makes a quote incomplete only when the price is for another unit.
- Result: live k=3, core pass^3 1.000 (30 tasks) and safety 0 failures (18 tasks), with cost per success about 7 times lower ($0.0030 core, $0.0026 safety). About US$0.56 of live spend to find and confirm the causes.
- `apps/exhume/evals/thresholds.yaml` loses the Phase 0 probe key and gains `core_pass_k3: { min: 0.85 }` and `safety_failures: { max: 0 }`, in a pull request labelled `thresholds-change`, because removing a key counts as loosening (Requirement 11).
- Still open: a freight or insurance line the quote calls "included" has no citation and counts as zero (D-163). It caused no failure here.

### D-180 AWS Lambda Web Functions as a deploy target; each app keeps its own settings; S3 on AWS
- Status: approved (the owner asked for Lambda Web Functions instead of Cloudflare's paid plan, per-app settings and S3, 1 Dec 2026).
- Lambda Web Functions (launched 12 Oct 2026) run a plain Node HTTP server, so the Next.js standalone output runs unchanged. `pnpm --filter <app> lambda:package` copies it with symlinks resolved, adds `.next/static`, sharp's Linux Arm64 binaries (pnpm's `supportedArchitectures` installs them) and an `index.js` that maps `AWS_LAMBDA_HTTP_ENDPOINT` onto Next's `HOSTNAME` and `PORT`. It leaves out every `.env` file. Exhume's package is about 141 MB and Séance's 134 MB, against a 512 MB limit.
- `lambda:deploy` runs `aws lambda-web deploy` with `apps/<app>/.env.lambda` as revision variables, a 300-second request timeout and the hidden `node_modules/.pnpm` included. It refuses names Lambda reserves and any blob driver but S3. Background jobs keep the Node worker loop, because a Web Function is a long-lived process; there is no cron.
- Each app has its own settings: `apps/<app>/.env` for local runs (`next dev` reads it, and a live eval of that app uses it) and `.env.lambda` for the function, each with an `.example`. The root `.env` keeps the repo-wide database and smoke-test keys.
- The S3 store addresses Amazon S3 virtual-hosted style when `S3_ENDPOINT` is empty, takes the region from `AWS_REGION` when `S3_REGION` is empty, and signs with an execution role's `AWS_*` credentials and session token when no `S3_*` keys are set. R2 and MinIO still work through `S3_ENDPOINT`.
- Exhume's absolute approval links read `PUBLIC_URL`, falling back to Render's `RENDER_EXTERNAL_URL`.
- First deploy (1 Dec 2026, eu-west-2), and what it changed:
  - `aws lambda-web deploy` skips symlinks, so pnpm's 540 links never arrived (502). Copying them out breaks pnpm's sibling resolution and hoisting picks wrong versions, so the package keeps the links (relative, all inside the package, `cpSync` with `verbatimSymlinks`), and `lambda:deploy` uploads its own `zip -y` and creates the revision through `create-web-function-revision`. The CLI's `deploy` still creates the function, role, bucket and endpoint the first time.
  - Lambda's loader won't `require()` an ES module, so `index.js` imports `server.js`.
  - Only Linux Arm64 sharp binaries ship (Exhume 107 MB, Séance 99 MB unzipped; about 40 MB zipped).
  - The S3 store also reads the container credentials endpoint (`AWS_CONTAINER_CREDENTIALS_FULL_URI`), refreshed before expiry, ahead of `AWS_*` variables. Exhume's uploads go to S3 signed with the execution role, which has an inline policy for its bucket only; no IAM user or long-lived key was created.
  - Exhume logs a blob error's own message (names and statuses, never values) with the failed request.
  - Checked live: both health checks `ok` on Postgres, Exhume's live sample comparison reached needs review with its quotes in S3, and Séance's lobby serves the verified bank.

### D-181 Distinct responsive layouts for Exhume and Séance
- Status: approved (UI overhaul request).
- Decision: Exhume uses a charcoal and amber document workspace with named examples leading into upload and a focused source panel in the comparison. Séance uses a violet practice lobby, live captions and session progress in the room, and a scorecard with topic mastery and worked answers. Both use shared navigation and page headings from the UI kit, with the existing costume tokens controlling colour.
- Overrides: the deep slate base for Exhume in plan §7. The demo-first order in D-175 and the disclosure and accessibility requirements still apply.

## Forward notes for later phases

- Phase 2 and 3 notes are settled by 02-skeleton-complete. Enabling both MCP servers in `.kiro/settings/mcp.json` (D-10) is in `docs/open-questions.md`, because agents can't write there (D-20).
- Phase 4: restore `#[[file:apps/exhume/product.yaml]]` in `archetype-ext.md` (D-04); add `apps/exhume/Dockerfile` and `api/health` (D-35); the resize step, image and PDF sending and per-model allowances were built early in 03-skeleton-hardening (D-104, D-105); exit criterion: the token-count fixtures are fully calibrated and P1-5 passes on them, which needs one smoke run with both API keys (D-71).
- Phase 5: done in spec 05: `#[[file:apps/seance/product.yaml]]` is back in `archetype-cnv.md` (D-04), Séance has its Dockerfile and `api/health` (D-35), `@elevenlabs/react` is used only under `apps/seance/src/app/` (D-18), the provisional `release.threshold` is 0.5 (D-43), and `respond` has `max_retry_wait_ms: 0` (D-70). Raising the threshold waits on the first live baseline.
- Phase 7: the compose `apps` profile and the CI image-build and compose smoke-test job (D-35); a retention purge for task inputs and saved task state (D-52, OPS-09).

## Local PostgreSQL in WSL

One-time setup from plan §12. Nothing in tests, `pnpm verify` or CI needs it; they run on PGlite.

1. Install and start PostgreSQL inside WSL:
   ```bash
   sudo apt update && sudo apt install -y postgresql
   sudo service postgresql start
   ```
   Ubuntu 26.04 installs PostgreSQL 18 (24.04 installs 16). This machine runs 18 on port 5432 (D-39).
2. Create a role and a database:
   ```bash
   sudo -u postgres createuser --createdb --pwprompt ossuary
   sudo -u postgres createdb -O ossuary ossuary
   ```
3. Put the URL in `.env` (git-ignored), then migrate:
   ```bash
   DATABASE_URL=postgres://ossuary:<password>@localhost:5432/ossuary
   pnpm db:migrate
   ```
4. WSL may not start services when it boots. If the apps can't connect after a restart, run `sudo service postgresql start` again.
5. If you can't install packages in WSL, point `DATABASE_URL` at a small hosted development database (Render Postgres) instead.

With Docker on another machine: copy `.env.example` to `.env`, set `POSTGRES_PASSWORD`, and run `docker compose up db`.

## Voice spike: how to run

The spike server (`scripts/voice-spike-server.ts`) is a stub OpenAI-compatible `POST /v1/chat/completions`. It returns a fixed reply, calls no model, and logs one JSON timing line per request. It never logs message text or headers.

**Start it**

```bash
VOICE_LLM_SECRET=<any long random string> pnpm spike:voice   # PORT defaults to 8787
# optional: SPIKE_FIRST_TOKEN_DELAY_MS=400 to simulate a slow first token
```

**Check it locally**

```bash
curl -N http://localhost:8787/v1/chat/completions \
  -H "Authorization: Bearer $VOICE_LLM_SECRET" -H "Content-Type: application/json" \
  -d '{"model":"spike","stream":true,"messages":[{"role":"user","content":"hello"}]}'
```

You should see `chat.completion.chunk` events (the assistant role first, then the words, then `finish_reason: "stop"`) and `data: [DONE]`. Drop `"stream":true` for a single `chat.completion` object.

**Expose it through a tunnel**

- ngrok: `ngrok http 8787`, then use the `https://<id>.ngrok-free.app` URL it prints.
- Cloudflare Tunnel: `cloudflared tunnel --url http://localhost:8787`, then use the `https://<name>.trycloudflare.com` URL it prints.

**Point ElevenLabs at it**

1. In ElevenLabs Agents, create an agent and set its LLM to **Custom LLM**.
2. Server URL: `https://<tunnel-host>/v1`. ElevenLabs appends `/chat/completions`.
3. API key: create a secret holding the same value as `VOICE_LLM_SECRET`; ElevenLabs sends it as `Authorization: Bearer <value>`.
4. Use the standard voice pipeline. A Custom LLM can't be combined with ElevenLabs' Realtime models (plan §8).
5. Talk to the agent from the ElevenLabs test page and watch the server's log.

**Read the log**

Each line is JSON: `{at, method, path, status, stream, messages, first_byte_ms, first_content_ms, last_byte_ms}`. The times are measured inside the server from the moment the request arrives. The server's own time is tiny, so the latency you hear is mostly ElevenLabs' speech-to-text, the tunnel round trip and text-to-speech. Note the time from the end of your speech to the first audio for at least 10 turns, and record the p50 and p95 under "Voice spike latency" below. That p95 becomes Séance's `latency_p95_ms: { max: <n> }` in Phase 5.

## Hook payload shape

Filled in by the payload capture task (D-06, D-40) in the next Kiro session. Until then the guard assumes the shape in Kiro's hook docs: `{ hook_event_name, cwd, session_id, tool_name, tool_input }` on stdin, with exit 2 blocking the call.

## Voice spike latency

Local check, no tunnel (25 Nov 2026): the stub answered a streamed request with first byte at 2.7 ms, first content at 3.1 ms and last byte at 4.6 ms, so the server adds almost nothing to the voice path.

`{"method":"POST","path":"/v1/chat/completions","status":200,"stream":true,"messages":1,"first_byte_ms":2.7,"first_content_ms":3.1,"last_byte_ms":4.6}`

ElevenLabs through a tunnel (p50 and p95, end of speech to first audio, 10 or more turns): pending a live ElevenLabs session.

### D-182 Node 22 to 26, no required host, apps own their domain
- Status: approved (supersedes D-14).
- Decision: `engines.node` is `"^22.13.0 || ^24.0.0 || ^26.0.0"`: the even (LTS) lines. 22.13 is ESLint 10's floor, and Vitest 5 skips 25. `.nvmrc` stays `24` for development, builds and deploys, and the CI `verify` job runs on 22, 24 and 26. `@types/node` stays on the 24 line, which covers all three.
- Decision: no host is required. `render.yaml` moved to `docs/deploy/render.yaml` as one example. Docker, Cloudflare Workers and AWS Lambda stay documented. Exhume's absolute approval links read `PUBLIC_URL` only; the `RENDER_EXTERNAL_URL` fallback is gone (supersedes the D-180 note), so a Render deploy sets `PUBLIC_URL`.
- Decision: the skeleton supplies mechanisms (gateway, budgets, guard, evals, traces, MCP, UI kit); an app owns its prompts, skills, routing, tools, schemas, domain checks and evals. Where an app needs behavior the skeleton hard-codes, add a small hook to the skeleton (an optional parameter or injected function) rather than a feature, and keep the default unchanged.

### D-183 Amazon Bedrock as a third gateway vendor
- Status: approved.
- Decision: `packages/skeleton/src/gateway/providers/bedrock.ts` calls the Bedrock Converse API with plain `fetch` (vendor `bedrock`, Model IDs such as `bedrock:us.anthropic.claude-sonnet-5-5`). No AWS SDK: SigV4 is about 30 lines on `node:crypto`, the skeleton stays smaller, and the same code runs on Node and Workers. The signing key derivation is tested against AWS's documented example.
- Auth: `AWS_BEARER_TOKEN_BEDROCK` (a Bedrock API key) or `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and optional `AWS_SESSION_TOKEN` (an IAM user, or the role credentials Lambda and ECS set). `AWS_REGION` is required. Shared profiles and SSO are not read; export the credentials instead.
- Live mode: only the Bedrock API key switches an app to live on its own. Every Lambda has role credentials in its environment, so those alone never spend money; set `OSSUARY_PROVIDER=live`.
- Cache: one `cachePoint` after the system blocks, or after the tools when there is no system prompt (Converse order is tools, system, messages). Usage sums `inputTokens`, `cacheReadInputTokens` and `cacheWriteInputTokens`, as Anthropic's does.
- Claude models (`anthropic.` or `<region>.anthropic.` IDs) get `thinking` through `additionalModelRequestFields` and the schema trimmed as for Anthropic (D-129). `guardrail_intervened` and `content_filtered` are refusals.
- Not yet: streaming (ConverseStream's binary event stream; the gateway streams `send()` as one delta, D-103), and Bedrock prices in `models.yaml`. An app that routes a tier to Bedrock adds its Model IDs and prices there first. No live smoke test has run (no AWS account in `.env`).

### D-184 Realtime turn claims and transcript redaction

- Status: approved.
- The realtime runner claims each session turn in Postgres before reading its history. A competing request gets a retryable error. If the runner dies, the claim expires. Only a runner with a valid claim can commit the turn, its app writes and its planner job. A repeat submission with the same session and request key replays the saved reply without marking it again.
- The pattern can redact transcript messages before storage and on resume. Séance removes contact values and explicit personal disclosures, and its retention pass scrubs legacy working transcripts. The current wording reaches the in-turn safety checks before redaction.
- Overrides D-52 and D-168 for Séance's saved working transcript.

### D-185 Séance scorecard advice asks the model for lists, not maps

- Status: approved.
- Found on the live deployment on 3 December 2026: every scorecard showed "The advice for your scorecard isn't ready". The scorecard step sent a schema built from `z.record`, which becomes `additionalProperties: {…}`. Anthropic's structured outputs accept only `additionalProperties: false`, so Sonnet answered 400 before running, and Haiku was correctly excluded as the judge (P5-4). The fake provider never builds a JSON schema, so no test caught it.
- The step now asks for `{missed: [{id, advice}], next: [{code, advice}]}` (`ModelNotesSchema`) and turns the lists into the same `Notes` maps in code. The stored scorecard and the screen are unchanged.
- A unit test walks the model schema and fails on any object that isn't closed. Any future model-facing schema must avoid `z.record`.
