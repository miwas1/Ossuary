---
inclusion: always
---
# Tech

## Stack

- TypeScript (strict), Node 22.13+, 24 or 26 (`engines.node "^22.13.0 || ^24.0.0 || ^26.0.0"`; `.nvmrc` picks 24 for development and CI runs 22, 24 and 26, D-182), pnpm workspaces and Turborepo.
- Next.js (App Router) per app; plain CSS themed by skeleton costume tokens (`@ossuary/skeleton/costumes.css`, D-93), with WCAG AA contrast and `prefers-reduced-motion` checks.
- Postgres with Drizzle ORM: PostgreSQL in WSL for local dev, in-memory PGlite for tests and evals, Postgres 16 in production (any host's, or any Postgres behind Cloudflare Hyperdrive). `createDb(url)` takes `pglite://memory`, `pglite://<folder>` or `postgres://`.
- Docker is optional and never needed locally. Don't run docker commands on the dev machine; CI checks Docker support (D-35).
- Two deploy targets from one `next build`: Node (Docker or any Node host) and Cloudflare Workers through OpenNext (`pnpm --filter <app> cf:build | cf:preview | cf:deploy`, D-173). For Workers, read run-time files with the skeleton's `files` (never `node:fs` directly), queue background work as jobs (never a timer or a loop), and call `server.kick()` after enqueueing in an app route. Any new file a server reads goes in `next.config.ts` `outputFileTracingIncludes`, which both builds carry.
- Zod at every boundary; Vitest and fast-check for tests; ESLint flat config at the root.
- MCP: the official TypeScript SDK (`@modelcontextprotocol/server` v2), Streamable HTTP, stateless: protocol 2026-07-28, with the 2025-era stateless fallback (D-166).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm verify` | Boundary lint, typecheck, ESLint, unit and property tests. Must be green before a task is done. From Phase 2 it also runs the sampled regression and safety evals on the fake provider; CI runs the full sets on main and nightly (D-161). |
| `pnpm lint:boundaries` | Fails on a vendor SDK import outside the gateway providers, or an app importing skeleton internals. |
| `pnpm bones` | Recounts skeleton and app lines and rewrites the README table. |
| `pnpm eval` | Runs eval sets. Fake provider unless `--provider live` (or `OSSUARY_PROVIDER=live`); an exported API key alone never makes a run live. Results go to in-memory PGlite unless `--db <url>` is given; `DATABASE_URL` is never read (D-157). |
| `pnpm db:migrate` | Applies migrations to `DATABASE_URL`. |
| `pnpm spike:voice` | Starts the voice latency spike server. |
| `pnpm thresholds:check` | Compares `thresholds.yaml` between two commits (used by CI on pull requests). |

## The vendor SDK boundary

- Model vendor SDKs (Anthropic, OpenAI, Google GenAI and similar) are imported only in `packages/skeleton/src/gateway/providers/` (MODEL-01).
- The ElevenLabs server SDK is never imported. The skeleton's voice adapter in `packages/skeleton/src/harness/voice/` fetches signed URLs with plain `fetch`. The ElevenLabs browser SDK is allowed only under `apps/seance/src/app/` (D-18).
- `pnpm lint:boundaries` enforces both rules, on save and in CI.

## Conventions

- ES modules everywhere; import local TypeScript files with their `.ts` extension.
- Money is stored as integers in the smallest unit (kobo for naira).
- No model IDs or prices anywhere except `models.yaml`.
- Secrets come from the environment (`.env`, never committed); `.env.example` lists every variable.
- Keep pure logic separate from I/O so properties can test it.
