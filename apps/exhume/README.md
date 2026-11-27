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
Without a vendor key in the environment, the app and the evals run on the scripted fake model (`provider=fake`), which answers from the perfect extraction the generator wrote beside each fixture. Those results never count toward release. A new workspace gets 3 demo comparisons (one with an injected quote) built from the fixtures with no model call.

## What's here
- `product.yaml`: the code, the Claude-only `models` block, limits and the MCP tools. `routing.yaml`: `extract` on Haiku, `verify` on Sonnet (the judge).
- `src/domain/`: the pure logic (`money`, `units`, `incoterms`, `normalise`, `landed-cost`, `compare`, `shortlist`, `citations`, `clarify`), the pipeline steps (`steps.ts`, `app.ts`), parsing (`parse/`), tables (`store/`), routes (`api.ts`) and MCP tools (`tools.ts`).
- `src/app/`: Upload (`/`), Comparison (`/c/<id>`), Review (`/c/<id>/review`), Outbox, Settings, Bones, and the routes under `/api`.
- `scripts/make-quotes.ts`: the synthetic quotes, gold labels and eval tasks. `fixtures/`: the generated files. `evals/tasks/{core,safety,held-out}`: 30, 10 and 20 tasks.

## The pipeline
`ingest` (code) -> `extract` (Haiku, quarantine, no tools) -> `verify` (code checks each citation; Sonnet judges only what code couldn't) -> `analyse` (code: units, FX, landed cost, ranking, flags) -> `shortlist` (reversible, with undo). Asking a supplier is a separate approved action. Nothing a quote says can change a figure or the ranking.

## Before the first release
- Add `evals/thresholds.yaml` yourself (agents never write it). See `docs/open-questions.md` for the real-key runs, and `docs/baseline.md` to time your own hand-built comparison.
