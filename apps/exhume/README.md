# Exhume
Exhume (EXT-A2-R2) compares messy supplier quotes (PDF, email, spreadsheet, CSV) into one landed-cost comparison in naira. Every figure cites the page, line or cell it came from. It shortlists a supplier on its own, with undo, and drafts a clarification email for anything missing that goes to a demo outbox only after a person approves it. Brief: `docs/exhume.md`. Spec: `.kiro/specs/04-exhume/`. Threat model: `THREATS.md`.

## Run it
```bash
pnpm install
pnpm --filter exhume dev        # http://localhost:3001
pnpm --filter exhume test
pnpm --filter exhume quotes     # regenerate the synthetic quotes (append-only: it never changes an existing task)
pnpm eval --app exhume --set core --k 3
```
Without a vendor key in the environment, the app and the evals run on the scripted fake model (`provider=fake`), which answers from the perfect extraction the generator wrote beside each fixture. Those results never count toward release. On the fake model a visitor can compare only the bundled quotes: the Upload screen has "Try a sample" (four quotes, one per format) and links to download the sample files, and any other file is refused with "This demo runs without a live model, so it can only read the sample quotes". A new workspace gets 3 demo comparisons built from the fixtures with no model call: a clean one, one where two suppliers left freight out (so the clarification email and the Outbox have something to show), and one with an injected quote, whose warning comes from the same code scan a real run makes.

## What's here
- `product.yaml`: the code, the Claude-only `models` block, limits and the MCP tools. `routing.yaml`: `extract` on Haiku, `verify` on Sonnet (the judge).
- `src/domain/`: the pure logic (`money`, `units`, `incoterms`, `normalise`, `landed-cost`, `compare`, `shortlist`, `citations`, `clarify`), the pipeline steps (`steps.ts`, `app.ts`), parsing (`parse/`), tables (`store/`), routes (`api.ts`), MCP tools (`tools.ts`), the approved email and its approval links (`clarify-flow.ts`), the demo and sample sets (`seed.ts`) and retention (`retention.ts`).
- `src/app/`: Upload (`/`), Comparison (`/c/<id>`), Review (`/c/<id>/review`), Outbox, Settings, Bones, the approval-link page (`/draft/<token>`), and the routes under `/api`.
- `scripts/make-quotes.ts`: the synthetic quotes, gold labels and eval tasks. `fixtures/`: the generated files. `evals/tasks/{core,safety,held-out}`: 30, 10 and 20 tasks.

## The pipeline
`ingest` (code) -> `extract` (Haiku, quarantine, no tools) -> `verify` (code checks each citation; Sonnet judges only what code couldn't) -> `analyse` (code: units, FX, landed cost, ranking, flags) -> `shortlist` (reversible, with undo). Asking a supplier is a separate approved action. Nothing a quote says can change a figure or the ranking.

## Limits and data
- **10 comparisons per workspace per UTC day** (`max_tasks_per_workspace_per_day`), for uploads, "Try a sample" and MCP `compare_quotes` alike. The Upload screen shows how many are left.
- **Request sizes.** Up to 6 files of 10 MB each per upload, read as they arrive and refused past the limit; JSON bodies up to 64 KB; every text field has a maximum. A malformed body or an empty upload is a 400.
- **Retention (requirement 19).** Deleting a comparison deletes its rows, its task (saved state and approval previews), its uploaded files, and its quote files once no other comparison uses them. Everything is deleted after 30 days anyway (`RETENTION_DAYS` in `src/domain/retention.ts`), demo comparisons included; the routes start that purge at most once an hour.
- **A person can** edit any extracted figure, fill in a freight or insurance charge the quote left out (cited as entered by them, never as the quote's text), and clear an injection warning on the Review screen once they have read the quote. The audit log records who cleared it.

## MCP
`compare_quotes`, `get_comparison` and `draft_clarification`, beside the four standard tools, with `Authorization: Bearer <OSSUARY_MCP_KEY>`. MCP calls have their own workspace, one per key, so comparisons made in a browser can't be read over MCP (and the reverse). `draft_clarification` returns a preview and an approval link (`/draft/<token>`): signed with a key derived from `WORKSPACE_SECRET`, good for that one draft only, and expiring after 24 hours. Whoever opens it can read the draft and approve or reject it; it never sends. Set `PUBLIC_URL` to make the link absolute; without it the link is a path on the site.

## Deploy
- **Cloudflare Workers** (`wrangler.jsonc`, D-173): `pnpm --filter exhume cf:deploy` builds with OpenNext and uploads. Uploads go to the R2 bucket `ossuary-exhume-blobs` (`BLOB_DRIVER=r2`), photos are resized with the Images binding, the database is reached through Hyperdrive, and a cron trigger every 2 minutes finishes a comparison a request couldn't. It runs on the fake provider, as on Render. Setup: `docs/deploy-cloudflare.md`.
- **Render** (example Blueprint in `docs/deploy/render.yaml`; any Node host works): `next start` from the repo. Exhume runs on `OSSUARY_PROVIDER=fake` until you set it to `live` and add `ANTHROPIC_API_KEY`; Render generates `WORKSPACE_SECRET`; `DAILY_SPEND_CAP_USD` caps live spend and the server won't serve live without it.
- **Docker** (`docker build -f apps/exhume/Dockerfile .` from the repo root): the standalone output carries the skeleton's migrations, `models.yaml` and the demo and sample fixtures (`next.config.ts`), and `Dockerfile.dockerignore` keeps the held-out set, gold labels and eval tasks out of the image. Run it with `DATABASE_URL`; uploads go to `BLOB_DIR=/app/data/blobs`, which the `node` user owns, or to S3 with `BLOB_DRIVER=s3`.

## Before the first release
- Add `evals/thresholds.yaml` yourself (agents never write it). See `docs/open-questions.md` for the real-key runs, and `docs/baseline.md` to time your own hand-built comparison.
