# Ossuary

Ossuary is a lean TypeScript skeleton for production AI apps. Declare a three-part governance code (`<Archetype>-<Autonomy>-<Risk>`) in `product.yaml`, import `@ossuary/skeleton`, and every app inherits the same model gateway, prompt-cache prefix ordering, hard token/time/spend budgets, untrusted-input quarantine, approval & undo gates, append-only evals, OpenTelemetry GenAI traces, stateless MCP server, and accessible UI kit.

Built for **Kiroween 2026 (Skeleton Crew category)**.

## Two structurally distinct apps on one skeleton

Exhume and Séance are not two prompts on the same chatbot—they prove the skeleton across opposite execution topologies, autonomy tiers, and safety regimes:

| App | Code | Harness pattern | What it does | Controls switched on by the skeleton | Live URL |
| --- | --- | --- | --- | --- | --- |
| **[Exhume](apps/exhume/README.md)** | `EXT-A2-R2` | `pipeline` (batch async + actions) | Compares messy supplier quotes (PDF, `.eml`, `.xlsx`, `.csv`) into one landed-cost table in naira, with a source citation on every figure. Auto-shortlists with one-click undo; drafts clarification emails to a demo outbox only after human approval. | Quarantine + taint hiding privileged tools, code-only kobo arithmetic & numeric ranking, cross-model judge verification, reversible undo, external-action approval gate, `crypt` costume. | Pending deploy: Cloudflare Workers (`wrangler.jsonc`) or Render (`render.yaml`) |
| **[Séance](apps/seance/README.md)** | `CNV-A0-R2` | `realtimeSplit` (streaming turn + background planner) | WAEC (SSCE) and JAMB (UTME) Mathematics and Biology practice examiner, aloud (ElevenLabs Custom LLM) or typed. Asks original dual-verified syllabus questions, adapts to weak topics, and writes a syllabus-cited scorecard. | Mandatory AI disclosure on turn 1, sentence-buffered output filtering, crisis & personal-detail protection for minors (`/safety`), cross-model scorecard judge, A0 action prohibition, `seance` costume. | Pending deploy: Cloudflare Workers (`wrangler.jsonc`) or Render (`render.yaml`) |

Changing `code` in `product.yaml` (for example `EXT-A2-R2` → `EXT-A2-R3`) changes runtime enforcement, `/bones` compliance status, and `pnpm verify` gates without touching app code.

## Bone count

How much of each app is its own code next to the shared skeleton (`pnpm bones` rewrites this table automatically on save via `.kiro/hooks/bone-count.json`). Apps import only from `@ossuary/skeleton` (and `@ossuary/skeleton/ui`), enforced by `pnpm lint:boundaries`.

<!-- bones:start -->
| Package | Bone lines | App-specific share |
| --- | ---: | ---: |
| @ossuary/skeleton | 8833 | — |
| echo | 302 | 3% |
| epitaph | 136 | 2% |
| exhume | 4684 | 35% |
| seance | 3684 | 29% |
<!-- bones:end -->

> `apps/echo` (302 lines) and `examples/epitaph` (136 lines) show minimal apps raised straight from the skeleton; Exhume and Séance add full domain logic (FX/incoterm landed-cost math, document parsers, WAEC/JAMB marking & syllabus engines, and synthetic eval generators) on top of the same thin skeleton wiring.

## Quick start

No Docker or API keys needed (runs on in-memory PGlite and scripted fake providers until vendor keys are set):

```bash
nvm use            # Node 24, from .nvmrc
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

## Deploy

Both apps deploy from the same `next build` to either target:

- **Cloudflare Workers** (OpenNext): `pnpm --filter seance cf:deploy` and `pnpm --filter exhume cf:deploy`, with Postgres through Hyperdrive, Exhume's uploads on R2, and a cron trigger that finishes background jobs. One-time setup (Hyperdrive, R2, secrets): [`docs/deploy-cloudflare.md`](docs/deploy-cloudflare.md).
- **Render** (`render.yaml`) or **Docker** (each app's `Dockerfile`): `next start` on Node.

## How Kiro built and guards this repo

- **Specs & Property-Based Testing (`.kiro/specs/`):** Seven specs (`00-foundations` through `06-cloudflare-workers`) with EARS acceptance criteria and `fast-check` correctness properties (100+ generated cases per invariant).
- **Steering (`.kiro/steering/`):** Always-on house rules (`product.md`, `tech.md`, `structure.md`), file-matched domain guardrails (`security.md`, `evals.md`, `ui.md`, `archetype-ext.md`, `archetype-cnv.md`), and manual spec references (`#plan`, `#framework`).
- **Agent Hooks (`.kiro/hooks/`):** Fail-closed `PreToolUse` threshold & append-only eval-task guard (`guard-thresholds.json`), `PostFileSave` boundary lint (`no-vendor-sdk.json`), bone-count updater (`bone-count.json`), regression/safety eval trigger (`eval-on-save.json`), and `Stop` changelog recorder (`record-on-stop.json`).
- **Custom Agents (`.kiro/agents/`):** `maker.json` (scoped builder denied `thresholds.yaml` writes) and `judge.json` (read-only verifier that grades finished tasks against EARS criteria).
- **Bidirectional MCP & Kiro Power:** Every app exposes a stateless Streamable HTTP MCP server (`/api/mcp`, protocol `2026-07-28` with `2025` fallback); `.kiro/settings/mcp.json` connects Kiro back to both apps, and `power/` packages the Ossuary Kiro Power (`plugin.json`, `mcp.json`, and `raise-a-body` / `ossuary-rules` Skills).
- **Decisions & Build Log:** Architectural overrides live in `docs/decisions.md` (which wins over the initial plan); phase-by-phase notes live in `docs/kiro-log.md`.

## Licence

MIT. See `LICENSE`.
