# Requirements: 06-cloudflare-workers

Exhume and Séance deploy to Cloudflare Workers as well as to Node (Docker, Render), from the same `next build`. The skeleton carries everything platform-specific, so an app on Workers keeps the same routes, steps, MCP server, evals and tests. Where `docs/decisions.md` differs from this file, `docs/decisions.md` wins (D-173).

**Terms.**
- *Worker build*: `pnpm --filter <app> cf:build`, which bundles the run-time files and runs OpenNext's Cloudflare build with `OSSUARY_TARGET=workers`.
- *Run-time file*: a file a server reads while serving: manifests, `models.yaml`, migrations, Skills, an app's data and demo fixtures. Each app's `next.config.ts` lists them in `outputFileTracingIncludes`.
- *Drain*: running due jobs one at a time until none is due or a time limit passes.
- *Platform context*: what a Worker's entry gives each request and cron run: `waitUntil`, the bindings, and whether a cron trigger started it.

## Build and files

### 1. One build, two targets
WHEN `cf:build` runs, THE SYSTEM SHALL build the app with OpenNext from the same Next.js source and config as the Node build, changing `next.config.ts` only under `OSSUARY_TARGET=workers`. THE SYSTEM SHALL resolve `sharp` and `@electric-sql/pglite` to stubs in the Worker build. The Node build, `pnpm verify`, and the Docker and Render deploys SHALL be unchanged.

### 2. Run-time files without a disk
WHEN a Worker serves a request, THE SYSTEM SHALL answer every run-time file read from the files bundled at build time, keyed by path from the repository root. Outside a Worker it SHALL read the disk as before. The bundle SHALL hold exactly what `outputFileTracingIncludes` lists, less `outputFileTracingExcludes`, so held-out sets, gold labels and eval tasks never ship.

### 3. Migrations
THE SYSTEM SHALL read migrations through the same file layer, with the same journal, statement split and hash as Drizzle's own reader, so a database migrated on Node is not migrated again from a Worker.

## Database and jobs

### 4. Database through Hyperdrive
WHEN a Worker has a Hyperdrive binding, THE SYSTEM SHALL take `DATABASE_URL` from it. On a Worker, each database operation SHALL open its own connection and close it, because a Worker can't reuse a connection opened for another request. A socket error after a connection closes SHALL NOT surface as an unhandled rejection.

### 5. Jobs without a worker loop
THE SYSTEM SHALL NOT start the polling worker loop on a Worker. WHEN a job is queued during a Worker request, THE SYSTEM SHALL drain under that request's `waitUntil` for at most 25 seconds, claiming only jobs never tried, and keep looking for 3 seconds after the queue empties. On Node, `server.kick()` SHALL start the worker loop as before.

### 6. The cron drain
WHEN the Worker's cron trigger fires, THE SYSTEM SHALL POST to the app's `/api/jobs`, which drains for up to 10 minutes, retries included. `/api/jobs` SHALL answer 404 to any request that the Worker's scheduled handler did not start.

## Storage and media

### 7. Uploads on R2
WHEN `BLOB_DRIVER` is `r2`, THE SYSTEM SHALL store blobs in the Worker's R2 binding (`BLOBS`, or `BLOB_R2_BINDING`), with the same key and size checks as the other drivers, and SHALL fail with a message naming the binding when there is none.

### 8. Images without sharp
On a Worker, THE SYSTEM SHALL resize images with the Images binding to the same standard resolution as on Node. Without the binding, it SHALL pass an image that needs no resizing and refuse one that does, with a message.

## Deploy and docs

### 9. Configuration per app
EACH app SHALL have `wrangler.jsonc` that mirrors its `render.yaml` choices (provider mode, spend cap, demo mode), `open-next.config.ts`, a Worker entry (`worker.ts`) that uses only `@ossuary/skeleton/workers`, a `.dev.vars.example`, and `cf:build`, `cf:preview` and `cf:deploy` scripts. Secrets SHALL be set with `wrangler secret put`, never written to a file in the repository.

### 10. Proof and documentation
THE SYSTEM SHALL have tests for requirements 2 to 8 on the fake provider and PGlite, and both apps SHALL be exercised in `wrangler dev`. `docs/deploy-cloudflare.md` SHALL give the one-time setup and the deploy steps, and `docs/open-questions.md` SHALL list what needs the owner's Cloudflare account.
