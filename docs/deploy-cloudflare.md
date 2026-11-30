# Deploying Exhume and Séance to Cloudflare Workers

Both apps build for Cloudflare Workers with OpenNext from the same `next build` that Docker and Render use (D-173). This guide covers the one-time setup, the deploy, and checking the result. Render (`render.yaml`) and Docker still work as before.

## What you need

- A Cloudflare account on the **Workers Paid** plan. The compressed Workers are about 3.5 MB (Séance) and 4.3 MB (Exhume), over the free plan's 3 MB. Next.js rendering also needs more CPU time per request than the free plan allows.
- A Postgres 16 database reachable from the internet, such as Neon, Supabase or Render Postgres. Cloudflare reaches it through Hyperdrive, which keeps the connection pool.
- `wrangler` signed in: `pnpm --filter seance exec wrangler login`, or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in CI.

## One-time setup

1. **Database and migrations.** Create the database, then apply the skeleton's migrations once from your machine:
   ```bash
   DATABASE_URL='postgres://…' pnpm db:migrate
   ```
   Each app also creates its own tables on first use, and a Worker re-checks the migrations when it starts.
2. **Hyperdrive.** Create one config, then put its id in both `apps/exhume/wrangler.jsonc` and `apps/seance/wrangler.jsonc` in place of `REPLACE_WITH_HYPERDRIVE_ID`:
   ```bash
   pnpm --filter seance exec wrangler hyperdrive create ossuary-db --connection-string='postgres://…'
   ```
3. **R2 for Exhume's uploads.** Create the bucket:
   ```bash
   pnpm --filter exhume exec wrangler r2 bucket create ossuary-exhume-blobs
   ```
4. **Secrets.** Set these once per Worker. `wrangler secret put` prompts for each value, so the values never appear in a file.
   - Séance:
     - `WORKSPACE_SECRET`: a long random string, such as the output of `openssl rand -base64 32`
     - `ANTHROPIC_API_KEY`: Séance runs live on Claude, capped by `DAILY_SPEND_CAP_USD`
     - `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID` and `VOICE_LLM_SECRET`, for voice
     - `OSSUARY_MCP_KEY`, for MCP
   - Exhume:
     - `WORKSPACE_SECRET` and `OSSUARY_MCP_KEY`
     - `ANTHROPIC_API_KEY` only if you switch `OSSUARY_PROVIDER` to `live` in its `wrangler.jsonc`

   For example:
   ```bash
   cd apps/seance && pnpm exec wrangler secret put WORKSPACE_SECRET
   ```
   You can only set secrets on a Worker that already exists. If `secret put` says it doesn't, deploy once first, then set the secrets.

## Deploy

```bash
pnpm --filter seance cf:deploy
pnpm --filter exhume cf:deploy
```

`cf:deploy` runs three steps:
1. `ossuary bundle-files` writes `.ossuary/files.ts`, the run-time files the Worker carries (the app's `next.config.ts` lists them).
2. `opennextjs-cloudflare build` runs `next build` with `OSSUARY_TARGET=workers`.
3. `opennextjs-cloudflare deploy` uploads the Worker.

To try a build first without uploading anything:
```bash
pnpm --filter seance cf:build && (cd apps/seance && pnpm exec wrangler deploy --dry-run)
```

## Voice (Séance)

After the first deploy, set the ElevenLabs agent's Custom LLM URL to `https://<seance-worker-host>/api/voice/v1` and its secret to `VOICE_LLM_SECRET`. The lobby offers voice only when the three ElevenLabs settings are present (`/api/voice/status`).

## Check it

- `https://<host>/api/health` answers `{"status":"ok", …, "db":"postgres"}`.
- Séance: start a practice from the lobby. `/bones` shows the turns, and their planner jobs finish (the `bones.jobs` table, status `done`).
- Exhume: "Try a sample" reaches *needs review* within about half a minute.
- Cron: the Workers dashboard shows the trigger firing every 2 minutes. A job that a request couldn't finish runs there.

## Run it locally in the Workers runtime

`wrangler dev` runs the built Worker in workerd with a local R2. It reaches your local Postgres through the Hyperdrive binding:

```bash
pnpm --filter seance cf:build
cd apps/seance
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE="$DATABASE_URL" \
  pnpm exec wrangler dev --test-scheduled --var OSSUARY_PROVIDER:fake --var WORKSPACE_SECRET:local-only-secret
curl "http://localhost:8787/__scheduled?cron=*/2+*+*+*+*"   # fire the cron drain
```

Local secrets can also go in `.dev.vars`, which git ignores; `.dev.vars.example` lists them.

## How it differs from the Node deploy

| | Node (Docker, Render) | Cloudflare Workers |
| --- | --- | --- |
| Run-time files | read from disk (standalone output) | bundled into the Worker (`.ossuary/files.ts`) |
| Database | one `pg` pool per process | one client per operation, pooled by Hyperdrive |
| Background jobs | a worker loop in the process | drains under `waitUntil`, plus the cron trigger |
| Uploads (Exhume) | `.blobs` folder or S3 | R2 (`BLOB_DRIVER=r2`) |
| Image resizing | `sharp` | the Images binding |
