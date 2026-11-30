# Implementation Plan

Spec `06-cloudflare-workers`: Exhume and Séance on Cloudflare Workers, beside the Node deploys. Read `requirements.md` and `design.md` first.

Ground rules:
- Tests use the fake provider and PGlite; Workers is simulated in tests (`navigator.userAgent`, a list for `waitUntil`) and exercised for real in `wrangler dev`. No task needs a Cloudflare account; the steps that do go in `docs/open-questions.md`.
- The Node build, `pnpm verify` and the Docker and Render deploys must stay unchanged.
- Apps import only `@ossuary/skeleton`, and a Worker entry only `@ossuary/skeleton/workers`. No secret in any file.

- [x] 1. The skeleton's platform layer
  - [x] 1.1 `runtime/files.ts`: register bundled files, then answer `existsSync`, `readFileSync` and `readdirSync` from them by path from the root, falling back to `node:fs`. Move the manifest loader, Skills and calibration reads onto it.
    - _Requirements: 2_
  - [x] 1.2 `readMigrations` over `files`, with the same output as Drizzle's reader (a test compares the two); both drivers migrate through it.
    - _Requirements: 3_
  - [x] 1.3 `runtime/platform.ts`: `withPlatform`, `platform`, `binding`, `background`, `onWorkers`.
    - _Requirements: 5, 6, 7, 8_
  - [x] 1.4 `createDb` on a Worker: a client per operation, and a listener for the late socket error.
    - _Requirements: 4_
  - [x] 1.5 Jobs: `claimJob` with `freshOnly`, `Worker.drain` with `idleMs`, `onEnqueued`; `createAppServer` gains `kick()` and `jobs()`, starts no loop on a Worker, and drains when a job is queued in a request.
    - _Requirements: 5, 6_
  - [x] 1.6 `BLOB_DRIVER=r2` (`r2BlobStore`), and image resizing with the Images binding on a Worker.
    - _Requirements: 7, 8_
  - [x] 1.7 `@ossuary/skeleton/workers` (`createWorkerEntry`), `ossuary bundle-files`, and the `sharp` and PGlite stubs.
    - _Requirements: 1, 2, 4, 6_
  - [x] 1.8 Tests (`src/workers/workers.test.ts`): bundled reads and their fallback, collection with excludes, migration parity and a migration from bundled files alone, the platform context, fresh-only and idle drains, the jobs route (404 unless cron), a drain started by a queued job under `waitUntil`, the R2 store, and the Worker entry.
    - _Requirements: 2 to 8, 10_

- [x] 2. The apps
  - [x] 2.1 Séance and Exhume read their files through `files`; Séance's routes call `server.kick()`, and Exhume's upload route kicks after it queues a run instead of routing a request to itself.
    - _Requirements: 2, 5_
  - [x] 2.2 `/api/jobs` in both apps (`server.jobs`).
    - _Requirements: 6_
  - [x] 2.3 `wrangler.jsonc`, `open-next.config.ts`, `worker.ts`, `.dev.vars.example`, the `cf:` scripts, and `OSSUARY_TARGET=workers` aliases in `next.config.ts`; `.gitignore` and ESLint skip the build output.
    - _Requirements: 1, 9_
  - [x] 2.4 Build both, measure them (`wrangler deploy --dry-run`), and run both in `wrangler dev` against a scratch Postgres database. Séance: health, lobby, a three-turn practice with its planner jobs, a retried job left to the cron drain, MCP tools, calls and the Skill resource, and the voice webhook's stream. Exhume: the sample comparison through R2 and parsing, the pages, and MCP.
    - _Requirements: 10_

- [x] 3. Docs
  - [x] 3.1 D-173 in `docs/decisions.md`; `docs/deploy-cloudflare.md`; the deploy targets in `tech.md` and `structure.md`; the READMEs, `THREATS.md` (the jobs route) and `CHANGELOG.md`.
    - _Requirements: 10_
  - [x] 3.2 `docs/open-questions.md`: the account, Hyperdrive, R2 and secrets steps.
    - _Requirements: 9, 10_

- [ ] 4. Deploy and close
  - [ ] 4.1 The owner creates the Cloudflare resources and secrets (`docs/deploy-cloudflare.md`) and runs `cf:deploy` for both apps; check `/api/health`, a practice, a sample comparison and the cron trigger on the live Workers. (Open: listed in `docs/open-questions.md`.)
    - _Requirements: 9, 10_
  - [ ] 4.2 Invoke the `judge` agent on this spec, then mark the spec done.
