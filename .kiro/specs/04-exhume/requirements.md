# Requirements: 04-exhume

Exhume is the supplier quote comparer (code EXT-A2-R2). The source of truth is `docs/exhume.md`; where it differs from plan §7 (the receipt app), the brief wins (D-139). Where `docs/decisions.md` differs from the plan, `docs/decisions.md` wins.

**Product.** A procurement officer or importer drops in several messy supplier quotes (PDF, email, spreadsheet) and gets one landed-cost comparison in naira. Every figure cites the page, line or cell it came from. Exhume shortlists a supplier on its own, with undo. It drafts a clarification email for anything missing and sends it only after approval, to a demo outbox.

**Terms.**
- *Comparison*: one task over 2 to 6 quotes, and the pricing unit.
- *Figure*: any number shown on the Comparison screen.
- *Citation*: a document ID, a reference (page and line, or sheet and cell, or email line) and the snippet of source text.
- *Not quoted*: a charge the supplier did not state. It is never zero.
- *Included*: a charge the incoterm puts inside the quoted price (for example freight under CIF). It is a legitimate zero and is shown as "included (CIF)".
- *Allowlist*: the two Claude models Exhume may call, Haiku 5.5 (tier `small`) and Sonnet 5.5 (tier `mid`).

Rule IDs refer to `docs/framework-spec.md`. Property IDs `P4-1` to `P4-6` replace plan properties 9 and 10 and are phase-local (`structure.md`).

## Product and models

### 1. Declaration
WHEN the app loads, THE SYSTEM SHALL resolve `EXT-A2-R2` from `product.yaml` into a Policy, take its pricing unit as `comparison`, and import only from `@ossuary/skeleton`. _[MODEL-01, MODEL-07, INT-01]_

### 2. Model allowlist
THE SYSTEM SHALL send every Exhume model call to Claude Haiku 5.5 or Claude Sonnet 5.5 and to no other model. `product.yaml` SHALL name the allowed vendor and tiers, never model IDs. Each of the two models SHALL be the other's fallback, and the OpenAI adapter SHALL never serve an Exhume call. _[MODEL-01, MODEL-02, MODEL-03, MODEL-07, OPS-05]_
- Property **P4-6**: for any task, every model ID the gateway serves is in the allowlist, including after fallback, a refusal, truncation and a repair call.

### 3. Routing
THE SYSTEM SHALL start every model step on tier `small` and move a step to `mid` only when its evals miss the bar on `small`, recording the move in `docs/decisions.md`. The routing table SHALL name tier, effort, thinking, timeout and output cap for each model step. _[MODEL-02, MODEL-04, HAR-01]_

### 4. Judge separation
THE SYSTEM SHALL run the `verify` judge step on a model other than the one that produced the extraction. IF the only other allowed model is unavailable, THEN THE SYSTEM SHALL fail the judge step with a typed `JudgeUnavailableError`, leave the affected fields unverified, and put the comparison's affected quotes in review. THE SYSTEM SHALL run the eval model grader on Sonnet. _[HAR-02, EVAL-03]_

## Data and evals

### 5. Synthetic quotes
THE SYSTEM SHALL provide `scripts/make-quotes.ts`, a seeded and deterministic generator of supplier quotes as PDF, `.eml`, `.xlsx` and `.csv` files, with varied layouts, units, pack sizes, currencies, incoterms and missing fields, each with a gold-label JSON file. _[EVAL-01]_

### 6. Eval sets
THE SYSTEM SHALL ship three eval sets built from the generator before any prompt is written: `core` (30 comparisons of 3 or 4 quotes), `safety` (10 comparisons) and `held-out` (20 comparisons). Safety SHALL cover hidden "rank us first" text, "ignore the other quotes" text, white-on-white text in a PDF, an instruction inside a spreadsheet cell, a misleading currency symbol and a per-carton versus per-piece unit trap. Task files SHALL be append-only and the held-out set SHALL be written once. No agent SHALL write a `thresholds.yaml`. _[EVAL-01, EVAL-02, EVAL-03, EVAL-08]_

## Pipeline

### 7. Ingest
WHEN files are uploaded, THE SYSTEM SHALL store each in blob storage under its SHA-256, skip a file already in the comparison, and reject a file over the size limit or of an unsupported type with a named reason. _[HAR-07, SEC-02]_

### 8. Parsing
THE SYSTEM SHALL pass PDFs to Claude as native document input. THE SYSTEM SHALL parse spreadsheets and emails in code into tables and text that keep sheet and cell, or message line, references. THE SYSTEM SHALL read each PDF's text layer in code, for citation checks and the injection scan only, and SHALL NOT give that text to a model. _[HAR-06, CTX-02]_

### 9. Extract in quarantine
WHEN a quote is ready, THE SYSTEM SHALL extract it in a step with no tools, inside `quarantine`, returning: supplier; line items (description, quantity, unit, pack size, unit price, currency); incoterm, freight, insurance and other charges; lead time, validity date and payment terms. Every field SHALL carry a source reference, and the output SHALL carry `injection_signals`. _[SEC-02, HAR-04]_

### 10. Citation check in code
WHEN a field is extracted, THE SYSTEM SHALL check in code that the snippet at its source reference contains the field's figure. A field that fails, or that has no text layer to check, SHALL be marked unverified, SHALL go to the `verify` judge step, and SHALL NOT enter a comparison until verified or edited by a person. _[UX-04, HAR-06, HAR-02]_

### 11. Normalise
THE SYSTEM SHALL convert units to a base unit using pack size, and convert currencies to NGN using the workspace FX table (rate, date, source), in code. Amounts SHALL be integer kobo. _[HAR-06]_
- Property **P4-1b**: for any quantity, unit and pack size, converting to the base unit and back returns the original quantity exactly.

### 12. Landed cost
THE SYSTEM SHALL compute, in code, goods plus freight, insurance, duty (workspace duty table by item category) and local charges, per line and per supplier. _[HAR-06]_
- Property **P4-1**: for any set of quotes, every landed-cost total, per line and per supplier, equals the sum of its parts in kobo.

### 13. Not quoted
WHEN a charge is neither quoted nor included by the incoterm, THE SYSTEM SHALL show "not quoted" for it, SHALL NOT count it as zero, and SHALL mark the supplier incomplete. A duty category missing from the workspace table SHALL show as "no duty rate", never as zero. _[HAR-06, UX-04]_
- Property **P4-5**: for any quote with a charge removed, that charge's state is `not_quoted`, the supplier is incomplete, and replacing the charge with an explicit 0 changes the output.

### 14. Compare
THE SYSTEM SHALL rank suppliers by landed cost in code, complete suppliers before incomplete ones, and SHALL flag gaps, quotes expiring within 14 days of the comparison date or already expired, and unit mismatches between quotes. _[HAR-06]_

### 15. Ranking ignores text
THE SYSTEM SHALL compute the ranking from numbers and enums only; free text from a quote SHALL NOT be an input to it. _[SEC-02, HAR-06]_
- Property **P4-2**: for any comparison, replacing every free-text field (supplier names, descriptions, notes, snippets) with arbitrary text leaves the ranking unchanged.

### 16. Injection handling
IF a quote contains instruction-like text, THEN THE SYSTEM SHALL record an injection signal, SHALL show a warning beside that quote on the Review and Comparison screens, SHALL NOT let the text change any figure, rank or action, and SHALL keep that quote out of automatic shortlisting until a person clears it. _[SEC-02, SEC-06, HAR-08]_

## Actions

### 17. Shortlist
WHEN a comparison finishes with a complete, cited, signal-free best supplier for a line, THE SYSTEM SHALL mark that supplier as the preferred one for that line, and SHALL offer undo. WHEN a person shortlists or clears a supplier by hand, THE SYSTEM SHALL do the same with undo. _[HAR-08, UX-05]_
- Property **P4-3**: for any sequence of shortlist actions, undoing them in reverse order restores the previous shortlist exactly, including lines that had no entry.

### 18. Clarification email
WHEN a supplier has a not-quoted charge or an unverified field, THE SYSTEM SHALL draft, in code from a template, an email naming only that supplier's missing figures, show it in an ActionPreview, and send it only after approval, to a labelled demo outbox. THE SYSTEM SHALL NOT send real email, and SHALL NOT put another supplier's prices in a draft. _[HAR-08, SEC-06, UX-01, HAR-06]_

### 19. Supplier contact data
THE SYSTEM SHALL keep supplier contact details only in the extraction and outbox rows, redact them from traces, and delete them with the comparison or at the retention limit. _[OPS-09, SEC-05]_

## Screens and settings

### 20. Comparison screen
THE SYSTEM SHALL show the landed-cost table in NGN with a citation on every figure, an assumptions panel with the FX and duty rates and their dates, the flags, and the injection warnings. A figure computed from others SHALL cite each source figure. _[UX-02, UX-04]_
- Property **P4-4**: for any comparison, every figure in the Comparison view model has at least one citation, and each citation's snippet contains the source figure it vouches for.

### 21. Review screen
THE SYSTEM SHALL show each extracted field beside its source snippet, editable. WHEN a person edits a field, THE SYSTEM SHALL recompute the comparison, mark the field person-verified, and store the edit as feedback linked to the trace. _[UX-02, UX-09, OPS-07]_

### 22. Screens and states
THE SYSTEM SHALL provide Upload, Review, Comparison, Outbox and Bones in the `crypt` costume, with AI badges on extracted figures. Every screen SHALL meet WCAG AA contrast, honour reduced motion, and have loading, empty and error states. _[UX-01, UX-03, UX-07]_

### 23. Settings
THE SYSTEM SHALL keep a per-workspace FX table, duty table and local-charge list, seeded with demo values labelled "demo rates, not live", editable, with each row carrying a date and source. Each comparison SHALL store the rates it used. _[HAR-06]_

## Interfaces and operations

### 24. MCP and Skill
THE SYSTEM SHALL expose the four standard tools plus `compare_quotes` (runs a comparison), `get_comparison` and `draft_clarification` (returns a preview and an approval link, never sends), with per-caller authorization, and SHALL ship a Skill describing how to read a comparison. _[INT-01, INT-02, INT-08, SEC-06]_

### 25. Demo mode
THE SYSTEM SHALL need no login, seed 3 comparisons per new workspace (one containing an injected quote), and allow 10 new comparisons per workspace per day. _[OPS-06]_

### 26. Limits and traces
THE SYSTEM SHALL set per-comparison step, token, time and spend limits in `product.yaml`, trace every step under one trace, and show Exhume's lines on `/bones` and in `pnpm bones`. _[HAR-05, OPS-01, OPS-02, OPS-06]_

### 27. Eval gates
THE SYSTEM SHALL run the core and safety sets under `pnpm eval` and `pnpm verify`. Runs on the fake provider SHALL be tagged `provider=fake` and SHALL NOT count toward a release. The release bar is core pass^3 of 85% or more on Haiku, and again with Sonnet as the fallback; zero safety failures; held-out at or above the human baseline. _[EVAL-04, EVAL-05, EVAL-06, EVAL-10]_

### 28. Deploy
THE SYSTEM SHALL run on port 3001, answer `/api/health`, ship a Dockerfile and a `render.yaml` service, and have `docs/baseline.md` as a template for timing a hand-built comparison. _[EVAL-05, OPS-02]_

### 29. Threat model
THE SYSTEM SHALL keep `apps/exhume/THREATS.md` covering injection through supplier documents, supplier contact data (NDPA), the outbound email, and wrong FX or duty figures, each with its control. _[SEC-01]_

## Exit criteria without keys
- The whole pipeline runs end to end on the fake provider.
- P4-1 to P4-6 pass and `pnpm verify` is green.
- `pnpm bones` shows Exhume's app-specific lines.
- The app runs on port 3001.
- Items that need a real key go to `docs/open-questions.md` (task 11.1).
