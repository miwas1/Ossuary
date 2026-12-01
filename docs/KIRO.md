# How Kiro built Ossuary

Ossuary is a TypeScript skeleton for AI apps plus two apps raised on it: Exhume (supplier quotes into one landed-cost comparison in naira) and Séance (a spoken WAEC and JAMB practice examiner for students). Everything below points at a file in this repo, so each claim can be checked.

## The strategy in one paragraph

We never asked Kiro to "build the repo". Kiro got the plan through manual steering (`#plan`, `#framework`) and the house rules through always-on steering. Then it built one **phase at a time, one spec per phase**, with requirements in EARS, a design, and a task list. Every invariant a requirement stated became a **fast-check property**. **Hooks** guard the rules an agent could quietly break (thresholds, vendor SDKs, append-only evals), and a read-only **judge agent** checks a finished spec against its acceptance criteria. When the plan and reality disagreed, the decision went into `docs/decisions.md`. A steering rule says that file wins over the plan, so every later chat saw it.

## Kiro surfaces used

- **Kiro IDE** for everything: Spec chats per phase, steering, hooks, the Agent Hooks panel, the custom agents and MCP.
- **Specs**: seven, in `.kiro/specs/`, one per phase.
- **Steering**: ten files, in all three inclusion modes.
- **Hooks**: five, on three triggers (`PreToolUse`, `PostFileSave`, `Stop`).
- **Custom agents**: `maker` and `judge`.
- **MCP** both ways: each app is an MCP server, and Kiro is pointed at both.
- **A Kiro power**: `power/`, in the Agent Plugins format.
- **Property-based testing**: fast-check, tied to spec property IDs.

## Spec-driven development

| Spec | What it built | Size |
| --- | --- | --- |
| `00-foundations` | Monorepo, boundary lint, bone counter, threshold guard, CI, steering, hooks, agents | 112 SHALL clauses |
| `01-skeleton-core` | Manifest and policy resolver, model gateway, harness, budgets, traces, Echo | 174 |
| `02-skeleton-complete` | Guard, evals, approvals, MCP server, UI kit, Epitaph, the power | 140 |
| `03-skeleton-hardening` | Six harness patterns, streaming, blobs, job leases, OTLP, packaging | 113 |
| `04-exhume` | The supplier quote comparer | 29 requirements |
| `05-seance` | The WAEC and JAMB examiner | 29 requirements |
| `06-cloudflare-workers` | The second deploy target | 10 requirements |

How each spec was run (`docs/kiro-prompts.md` holds the exact prompts):

1. A new Spec chat, with the phase prompt and `#plan #framework`.
2. Requirements first, in EARS, each tagged with the framework rule it serves (for example `_[MODEL-01, HAR-06]_`). We checked them against the phase's exit criteria before approving.
3. The design, which lists where it departs from the plan. Each departure became a numbered decision (`D-01` to `D-178`).
4. Tasks, implemented by the `maker` agent, with `pnpm verify` green before a task is ticked.

**Why this beat vibe coding here.** The two apps were both replaced mid-build. Exhume began as a receipt app and became a supplier quote comparer (D-139). Séance began as an interview coach and became a WAEC and JAMB examiner for students under 18 (D-143). Each change was a new requirements document for that app, not a rewrite of shared code, because the specs had kept app logic out of the skeleton. A vibe-coded repo would have tangled the first idea into the shared code.

## Steering

- **Always on** (`product.md`, `tech.md`, `structure.md`): the house rules, including that apps import only `@ossuary/skeleton`, deterministic work is code not prompt, model IDs live only in `models.yaml`, and there's no merge without evals. `product.md` also holds an autonomy rule: decide, record in `docs/decisions.md`, keep going, and stop only for money, deletions, scope or safety.
- **File-matched**:
  - `archetype-ext.md` loads only in `apps/exhume/**`, and `archetype-cnv.md` only in `apps/seance/**`, so each app's chat sees only its own archetype rules.
  - `security.md` loads for the guard and app domain code.
  - `evals.md` loads for anything under `evals/`.
  - `ui.md` loads for every `.tsx` file.
- **Manual**: `#plan` and `#framework` pull in the two large source documents only when asked.

**What made the biggest difference:** "where `docs/decisions.md` differs from the plan, `docs/decisions.md` wins", in always-on steering. It turned 170-odd decisions into context every chat respected, instead of re-arguing the plan.

## Hooks

| Hook | Trigger | What it does |
| --- | --- | --- |
| `guard-thresholds` | `PreToolUse` (write, delete, move, shell) | Blocks any write to an `evals/thresholds.yaml` and any change, move or delete of an existing eval task. It fails closed on a payload it can't read (D-05, D-06, D-25). |
| `no-vendor-sdk` | `PostFileSave` on `.ts`/`.tsx` | Runs the boundary lint: no vendor SDK outside the gateway's providers folder, and no app importing skeleton internals. |
| `bone-count` | `PostFileSave` on `.ts`/`.tsx` | Recounts skeleton and app lines and rewrites the README table. |
| `eval-on-save` | `PostFileSave` on prompts, Skills, `routing.yaml`, `models.yaml` | Re-runs the regression and safety evals for the changed app. |
| `record-on-stop` | `Stop` (agent action) | Appends a `CHANGELOG.md` entry when a turn changed prompts, Skills, routing, models or the harness. |

The guard is a plain Node script (`scripts/guard-thresholds.mjs`), so it is tested like code. 44 cases pipe hook payloads into it, plus fast-check properties over generated paths and shell commands (`scripts/test/guard*.test.ts`). The hooks keep an agent from lowering its own bar: thresholds can only rise through a pull request, and eval tasks are append-only.

## Custom agents

- **`maker`** (`.kiro/agents/maker.json`) builds the current spec task only.
  - It can run only `pnpm` and `git`.
  - It can't force-push, `reset --hard` or `git clean`.
  - It is denied writes to any `thresholds.yaml`.
- **`judge`** (`.kiro/agents/judge.json`) is read-only.
  - It can run only `pnpm verify`, `pnpm eval`, an app's dev server and `curl` on localhost.
  - Every file write is denied.
  - It reports pass, fail or unverified per EARS criterion, from what it observes rather than from the maker's summary.

Splitting maker from judge mattered most in Phase 1. The judge flagged gaps in served-model pricing, deadline handling, judge fallback, redaction of escaped secrets and vendor failure handling. Each one was fixed and re-reviewed (`docs/kiro-log.md`, Phase 1).

## MCP and the power

- **Every app is an MCP server.** `/api/mcp` is stateless Streamable HTTP, on protocol `2026-07-28` with a 2025-era fallback (D-166).
  - The standard tools are `run`, `status`, `result` and `feedback`.
  - Each app adds its own tools: Exhume's `compare_quotes`, `get_comparison` and `draft_clarification`, and Séance's `list_subjects`, `get_topics`, `practice_quiz` and `get_scorecard`.
  - Approvals over MCP use signed links that expire after 24 hours.
- **Kiro is pointed at both apps.** `.kiro/settings/mcp.json` names Exhume on port 3001 and Séance on 3002, with the key from `${OSSUARY_MCP_KEY}`. From a Kiro chat you can run a real comparison or fetch practice questions while working on the code.
- **The Ossuary power** (`power/`) uses the Agent Plugins format: `plugin.json`, `mcp.json` and two Skills.
  - `raise-a-body` picks a product code, runs `pnpm create-ossuary`, checks `product.yaml` and seeds an eval set.
  - `ossuary-rules` carries the house rules.
  - Saying "new ai app" or "raise a body" activates it.

## Property-based testing

There are 66 fast-check properties, each named after the spec property it proves (`P1-5`, `P4-1`, `P5-5`, …). Examples:

- **Exhume:**
  - BigInt kobo sums are exact.
  - Unit conversions round-trip exactly.
  - Supplier text never changes the ranking.
  - Shortlist undo is exactly reversible.
  - Every citation snippet is contained in its source.
  - "Not quoted" is never zero.
- **Séance:**
  - The first turn always discloses the AI.
  - Only verified questions are served.
  - Personal-detail requests are always blocked.
  - The scorecard judge is never the model that wrote the feedback.
  - Any crisis message, at any point, gets helpline guidance whatever the model returns.

**Where a property caught what unit tests missed (D-133).** P1-5 checks the prompt-token estimate against real token counts. On the first live smoke run, base64 came to 0.98 tokens per byte, Yoruba 0.71, emoji 0.65 and JSON 0.58. All were above the 0.4 the estimator assumed. A budget check built on that estimate would have let non-ASCII West African text slip past spend caps. The estimate is now one token per byte.

## Where Kiro surprised us

- **Steering has a size limit.** A whole-document manual reference showed "Reference cut short" in the steering panel. The manual files now inline the high-signal excerpt and point to the full document (D-41).
- **Hooks load at session start.** Hooks created in a session can't fire in that same session, so the hook-fire checks moved to a fresh session (D-40).
- **Kiro protects its own settings.** An agent can't write under `.kiro/settings/`, so the MCP settings file is maintained by hand (D-20). We agree with this: the agent shouldn't wire up its own tools.

## Evidence index

- Specs: `.kiro/specs/00-foundations` to `06-cloudflare-workers`.
- Steering: `.kiro/steering/`.
- Hooks: `.kiro/hooks/`, and the guard script with its tests in `scripts/`.
- Agents: `.kiro/agents/`.
- MCP settings: `.kiro/settings/mcp.json`.
- The power: `power/`.
- Decisions: `docs/decisions.md`.
- Phase log, including judge findings: `docs/kiro-log.md`.
- The prompts: `docs/kiro-prompts.md`.
