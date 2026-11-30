# Design: 06-cloudflare-workers

Read `requirements.md` and D-173 first. The skeleton absorbs the differences between Node and Workers; the apps change only where they read a file or start the worker.

## Shape

```
Cloudflare Worker (apps/<app>/worker.ts, from @ossuary/skeleton/workers)
  createWorkerEntry({ handler: OpenNext's .open-next/worker.js, files: .ossuary/files.ts })
    once:        registerBundledFiles(files)             -> runtime/files.ts (globalThis)
    fetch:       DATABASE_URL <- env.HYPERDRIVE.connectionString
                 withPlatform({ waitUntil, bindings })    -> runtime/platform.ts (AsyncLocalStorage on globalThis)
                 -> Next.js routes -> createAppServer -> skeleton
    scheduled:   withPlatform({ trigger: "cron", ... }) -> POST /api/jobs -> server.jobs() -> worker.drain(10 min)
```

The entry and the server bundle each hold a copy of the skeleton modules. Every shared piece of state (the registered files, the platform store, the job listeners) lives on `globalThis` under a `Symbol.for` key, so both copies see one value.

## Files

`ossuary bundle-files` loads the app's `next.config.ts`, globs `outputFileTracingIncludes["/*"]` from the app folder, drops `outputFileTracingExcludes["/*"]`, and writes `.ossuary/files.ts`: text files as text, anything else as base64, keyed by path from the repository root. `files.existsSync`, `readFileSync` and `readdirSync` turn a path into a key by removing the root, which `files.ts` works out from its own `import.meta.url`. That works because Turbopack compiles every module's `import.meta.url` to its path from the root, resolved against one run-time root. Anything the bundle can't answer goes to `node:fs`.

The call sites change from `fs.` to `files.`: the manifest loader, Skills, calibration, the migration reader, Séance's bank, syllabus, helplines and data folder, and Exhume's seed, fixtures and fake. Writes (the CLI's calibration and bank scripts) keep `node:fs`.

## Database

`createDb` on a Worker returns a handle whose `execute`, `transaction` and `migrate` each open a `pg` client, run, and close it. `handle.db` throws there, because no one Drizzle instance can serve two requests; nothing outside `client.ts` uses it. `migrate` uses `readMigrations` (a copy of Drizzle's reader over `files`) with `dialect.migrate`, on both platforms.

## Jobs

| Where | What runs jobs | Claims | Limit |
| --- | --- | --- | --- |
| Node | the worker loop (`start`), started by `handle` or `kick` | all due jobs | the job's own timeout |
| Worker request | `drain` under `waitUntil`, started by `kick` or by `enqueue` (an `onEnqueued` listener) | jobs with `attempts = 0` | 25 s, then 3 s idle |
| Worker cron (every 2 min) | `drain` from `/api/jobs` | all due jobs, retries included | 10 min |

A request-time drain leaves retries alone. A job cut off when `waitUntil` ran out has its lease expire, and the sweep requeues it. Without the fresh-only rule, polling requests would keep claiming it, cut it off again, and use up its attempts before the cron run got it. A run job resumes from its saved state, so the cron run continues where the request stopped.

## Storage and images

`BLOB_DRIVER=r2` gives `r2BlobStore(() => binding("BLOBS"))`, which looks up the binding on each call because bindings arrive with each request. `prepareImage` on a Worker uses `binding("IMAGES")` (`info`, then `input().transform().output()`), with the same `fitWithin` target as `sharp`.

## Resolved while building

- vinext or OpenNext: OpenNext, because vinext's documented Cloudflare config covers neither Hyperdrive nor scheduled handlers (D-173).
- PGlite in the Worker build: stubbed. It added about 0.2 MB compressed and `eval` calls a Worker refuses. drizzle-orm/pglite imports `PGlite` and `types` at load time, so the stub has both.
- `pg` on workerd: closing the socket ends `pg-cloudflare`'s pending read with an error that `pg` re-emits on the client, so the per-operation client listens for it.
- Bundle sizes (gzip): Séance 3.45 MB, Exhume 4.26 MB, so Workers Paid is required.
