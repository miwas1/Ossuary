# Ossuary

**AI apps fail in the same few ways: a model gets swapped or goes down, a document smuggles in instructions, a bill runs away, quality drifts unnoticed.** Ossuary is a lean TypeScript skeleton that puts the guards in first. An app declares a short code in `product.yaml` (archetype, autonomy, risk; for example `EXT-A2-R2`) and imports `@ossuary/skeleton`. It then gets the same model gateway with fallback, hard token, time and spend budgets, quarantine for untrusted input, approval and undo gates, append-only evals, traces, an MCP server and an accessible UI kit, switched on to match its code.

Built with Kiro for **Kiroween 2026, Skeleton Crew**. How Kiro was used: [docs/KIRO.md](docs/KIRO.md).

## Two apps on one skeleton

| App | Who it's for | What it does | Live |
| --- | --- | --- | --- |
| **[Exhume](apps/exhume/README.md)** `EXT-A2-R2` | Nigerian importers and procurement officers | Reads 2 to 6 messy supplier quotes (PDF, email, spreadsheet, CSV) and gives one landed-cost comparison in naira, with the source of every figure one click away. Shortlists the winner with undo, and drafts a clarification email that goes nowhere until a person approves it. | [Live](https://snxk49r04nkzsgxw.q4w.lambda-web.eu-west-2.on.aws) |
| **[Séance](apps/seance/README.md)** `CNV-A0-R2` | WAEC and JAMB candidates, many under 18 | A practice examiner for Mathematics and Biology, typed or spoken. Asks original questions on official syllabus topics, marks letters and numbers in code, adapts to weak topics, and ends with a scorecard that cites the syllabus for every question. No accounts, nothing shared. | [Live](https://vflnf8hcn2lv4rq2.q4w.lambda-web.eu-west-2.on.aws) |

They differ in structure, not just prompts:

| | Exhume | Séance |
| --- | --- | --- |
| Harness pattern | `pipeline`: batch steps, then actions | `realtimeSplit`: a streamed turn plus a background planner |
| Autonomy | A2: reversible actions run with undo; outside actions wait for approval | A0: no actions at all |
| What the skeleton switches on | Quarantine and taint (a suspicious quote hides privileged tools), arithmetic and ranking in code, a second model checks figures, the approval gate | AI disclosure on the first turn, every sentence filtered before it is spoken, crisis and personal-detail protection, a second model judges the scorecard |
| Costume | `crypt` | `seance` |

Change the code and the skeleton follows. For example, `EXT-A2-R2` → `EXT-A2-R3` makes `/bones` list the controls the higher risk tier requires (expert-labelled evals, a fairness set) in red on the next server start, and makes `pnpm verify` fail until they exist, without touching app code.

## Bone count

How much of each app is its own code next to the shared skeleton (`pnpm bones` rewrites this table automatically on save via `.kiro/hooks/bone-count.json`). Apps import only from `@ossuary/skeleton` (and `@ossuary/skeleton/ui`), enforced by `pnpm lint:boundaries`.

<!-- bones:start -->
| Package | Bone lines | App-specific share |
| --- | ---: | ---: |
| @ossuary/skeleton | 9338 | — |
| echo | 303 | 3% |
| epitaph | 137 | 1% |
| exhume | 5149 | 36% |
| seance | 4165 | 31% |
<!-- bones:end -->

> `apps/echo` (302 lines) and `examples/epitaph` (136 lines) show minimal apps raised straight from the skeleton; Exhume and Séance add full domain logic (FX/incoterm landed-cost math, document parsers, WAEC/JAMB marking & syllabus engines, and synthetic eval generators) on top of the same thin skeleton wiring.

## Quick start

No Docker or API keys needed (runs on in-memory PGlite and scripted fake providers until vendor keys are set):

```bash
nvm use            # Node 22.13+, 24 or 26; .nvmrc picks 24
corepack enable    # pnpm, pinned in package.json
pnpm install
pnpm verify        # boundary lint, typecheck, ESLint, unit & property tests, sampled evals
```

Run either flagship app locally:

```bash
pnpm --filter exhume dev   # http://localhost:3001
pnpm --filter seance dev   # http://localhost:3002
```

Raise a brand-new app (`GEN`, `EXT`, or `CNV`) from a product code in seconds:

```bash
pnpm create-ossuary oracle --code CNV-A0-R2 --purpose "practises spoken exam explanations"
```

For a local PostgreSQL database, see `docs/decisions.md` ("Local PostgreSQL in WSL"), set `DATABASE_URL` in `.env` (copy `.env.example`), and run `pnpm db:migrate`.

**With Docker** (optional): copy `.env.example` to `.env`, set `POSTGRES_PASSWORD`, then run `docker compose up db` (Postgres 16 only) or `docker compose --profile apps up` (Postgres 16 + Exhume on `3001` + Séance on `3002`).

Codes such as `EXT-A2-R2`, rule IDs such as `HAR-06`, and labels such as `D-182` or "Property 5" are explained in [`docs/glossary.md`](docs/glossary.md).

**Model vendors:** Anthropic, OpenAI and Amazon Bedrock (Converse API; `AWS_REGION` plus `AWS_BEARER_TOKEN_BEDROCK` or IAM credentials). An app picks its vendors in `product.yaml` and its tiers in `models.yaml` (D-183).

## Deploy

No host is required: each app decides where it runs. Both apps deploy from the same `next build`, each on its own with its own settings file:

- **AWS Lambda Web Functions**: `pnpm --filter exhume lambda:package` then `lambda:deploy` (and the same for `seance`), with settings from `apps/<app>/.env.lambda`, Postgres by URL, and Exhume's uploads on S3. Guide: [`docs/deploy-lambda.md`](docs/deploy-lambda.md).

- **Cloudflare Workers** (OpenNext): `pnpm --filter seance cf:deploy` and `pnpm --filter exhume cf:deploy`, with Postgres through Hyperdrive, Exhume's uploads on R2, and a cron trigger that finishes background jobs. One-time setup (Hyperdrive, R2, secrets): [`docs/deploy-cloudflare.md`](docs/deploy-cloudflare.md).
- **Docker** (each app's `Dockerfile`) or any Node host: `next start`. [`docs/deploy/render.yaml`](docs/deploy/render.yaml) is an example Render Blueprint, not a requirement; each app chooses where it is hosted.

## How Kiro built and guards this repo

- **Specs & Property-Based Testing (`.kiro/specs/`):** Seven specs (`00-foundations` through `06-cloudflare-workers`) with EARS acceptance criteria and `fast-check` correctness properties (100+ generated cases per invariant).
- **Steering (`.kiro/steering/`):** Always-on house rules (`product.md`, `tech.md`, `structure.md`), file-matched domain guardrails (`security.md`, `evals.md`, `ui.md`, `archetype-ext.md`, `archetype-cnv.md`), and manual spec references (`#plan`, `#framework`).
- **Agent Hooks (`.kiro/hooks/`):** Fail-closed `PreToolUse` threshold & append-only eval-task guard (`guard-thresholds.json`), `PostFileSave` boundary lint (`no-vendor-sdk.json`), bone-count updater (`bone-count.json`), regression/safety eval trigger (`eval-on-save.json`), and `Stop` changelog recorder (`record-on-stop.json`).
- **Custom Agents (`.kiro/agents/`):** `maker.json` (scoped builder denied `thresholds.yaml` writes) and `judge.json` (read-only verifier that grades finished tasks against EARS criteria).
- **Bidirectional MCP & Kiro Power:** Every app exposes a stateless Streamable HTTP MCP server (`/api/mcp`, protocol `2026-07-28` with `2025` fallback); `.kiro/settings/mcp.json` connects Kiro back to both apps, and `power/` packages the Ossuary Kiro Power (`plugin.json`, `mcp.json`, and `raise-a-body` / `ossuary-rules` Skills).
- **Decisions & Build Log:** Architectural overrides live in `docs/decisions.md` (which wins over the initial plan); phase-by-phase notes live in `docs/kiro-log.md`.

## Licence

MIT. See `LICENSE`.
