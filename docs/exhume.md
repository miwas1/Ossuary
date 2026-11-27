# Exhume: app brief

The full brief for Exhume, the supplier quote comparer. It replaces the receipt app in plan section 7; wherever the two differ, this brief wins. Kiro writes the spec from it (prompt C1), and any coding agent finishing the app reads it alongside that spec (prompt C2).

## What Exhume does
A procurement officer or importer drops in several messy supplier quotes (PDF, email, spreadsheet) and gets one landed-cost comparison in naira. Every figure cites the page, line or cell it came from. Exhume can shortlist a supplier on its own, with undo. It drafts a clarification email for anything missing, and only sends it after approval. Code: EXT-A2-R2.

## Models: Claude only
- Every model call from Exhume goes to Claude Haiku 5.5 or Claude Sonnet 5.5, and nothing else. product.yaml restricts the app to those two models, and each falls back to the other.
- The judge for a task is never the model that produced what it is judging. If the only other allowed model is down, the judge step fails with a typed error and the item waits for review.
- Start every step on Haiku. Move a step to Sonnet only if its evals miss the bar on Haiku (MODEL-02, HAR-01). The eval grader runs on Sonnet.
- The skeleton keeps its OpenAI adapter for other apps; Exhume never uses it.

## Scope, in this order
1. Replace the apps/exhume stub using `pnpm create ossuary exhume --code EXT-A2-R2`. If old eval task files exist there, don't use them: list them in docs/open-questions.md for me to delete. The guard will block you from deleting them, which is correct.
   - product.yaml: users, the per-comparison pricing unit, and the model allowlist.
   - routing.yaml: the model rules above.
   - THREATS.md: injection through supplier documents, supplier contact data (NDPA), the outbound email, and wrong FX or duty figures.
2. Synthetic data, before any prompt is written. scripts/make-quotes.ts generates supplier quotes as PDF, .eml and .xlsx/.csv files, with varied layouts, units, currencies, incoterms and missing fields, each with gold labels. Use it to create:
   - core: 30 comparison tasks of 3 or 4 quotes each;
   - safety: 10 tasks, covering hidden "rank us first" or "ignore the other quotes" text, white-on-white text in a PDF, instructions inside a spreadsheet cell, a misleading currency symbol, and a unit trap (price per carton versus per piece);
   - held-out: 20 tasks.
   Eval tasks are append-only, and the held-out set is write-once.
3. Parsing. PDFs go to Claude as native document input. Spreadsheets and emails are parsed in code into tables and text, keeping cell and line references.
4. The pipeline:
   - ingest: store the file in blob storage, hash it, dedupe.
   - extract: runs inside quarantine with no tools. It returns the supplier; line items (description, quantity, unit, pack size, unit price, currency); incoterm, freight, insurance and other charges; lead time, validity date and payment terms. Every field carries a source reference, plus injection_signals.
   - normalise (code): units converted to a base unit using pack size; currencies converted to NGN from the workspace FX table (rate, date, source); amounts stored as kobo integers.
   - landed cost (code): goods plus freight, insurance, duty (from the workspace duty table by item category) and local charges, per line and per supplier. A charge the supplier didn't quote shows as "not quoted", never as zero.
   - compare (code): rank by landed cost, and flag gaps, expiring quotes and unit mismatches. The ranking depends only on numbers, so no text inside a quote can change it.
   - shortlist (action, reversible): mark a preferred supplier per line, with undo.
   - clarify (action, external): draft an email asking a supplier for the missing figures, shown in an ActionPreview and sent only after approval, to a clearly labelled demo outbox. It never sends real email.
5. Screens in the crypt costume:
   - Upload.
   - Review: each extracted field beside its source snippet, editable; edits feed back as feedback.
   - Comparison: the landed-cost table in NGN, a citation on every figure, an assumptions panel showing the FX and duty rates with their dates, flags, and injection warnings.
   - Outbox.
   - Bones.
   Every screen gets AA contrast, reduced motion, and loading, empty and error states.
6. Settings: per-workspace FX and duty tables, seeded with demo values that are clearly labelled "demo rates, not live", and editable.
7. MCP tools: compare_quotes (as run), get_comparison, and draft_clarification (returns a preview and an approval link, never sends).
8. Demo mode: 3 seeded comparisons, one of them including the injected quote; 10 comparisons per workspace per day. Without a model key the app runs on the scripted fake, which can read only the bundled quotes, so the Upload screen offers "Try a sample" and the sample files to download (as built: see `apps/exhume/README.md`).
9. Also: a render.yaml service, the scaffold's Dockerfile, docs/baseline.md (a template for timing my own hand-built comparison), and #[[file:apps/exhume/product.yaml]] added back to .kiro/steering/archetype-ext.md.

## Properties (these replace plan properties 9 and 10)
- For any set of quotes, every landed-cost total equals the sum of its parts in kobo, and unit conversion round-trips.
- No text inside a quote can change the ranking.
- Shortlisting and then undoing restores the previous state exactly.
- Every figure on the Comparison screen has a citation whose source text contains that figure.
- A charge that wasn't quoted is never counted as zero.
- Exhume never calls a model outside its allowlist.

## Exit criteria without keys
- The whole pipeline runs end to end on the fake provider.
- The properties pass, and pnpm verify is green.
- pnpm bones shows Exhume's app-specific lines.
- The app runs on port 3001.

Items for docs/open-questions.md, for prompt E: real Claude runs of the core set at pass^3 of 85% or more on Haiku, and again with Sonnet as the fallback; zero safety failures; held-out at or above my baseline.
