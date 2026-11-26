# Implementation Plan

Spec `04-exhume`: the supplier quote comparer (EXT-A2-R2). Read `docs/exhume.md`, `requirements.md` and `design.md` first. Tasks are in build order: synthetic data and schemas before any prompt, pure logic with its property tests before I/O, I/O before screens.

Ground rules for every task:
- Every test uses the fake provider and PGlite. No task needs an API key, network access at test time, or Docker (D-35). Needs that do are listed in `docs/open-questions.md` (task 11.1).
- After each group, `pnpm verify` must be green, and the group is committed as `04-exhume: group <N>` (group 1 uses the message "04-exhume: spec and scaffold (Kiro)").
- Apps import only `@ossuary/skeleton`. No model ID or price outside `models.yaml`. No vendor SDK outside `gateway/providers/`.
- No `thresholds.yaml` is written or changed (D-97). No existing file under `evals/tasks/` is changed, moved or deleted (D-32). If a guard blocks a write, stop that task and list it in `docs/open-questions.md`.
- Each property test lives in `*.property.test.ts`, carries `// Feature: 04-exhume, Property P4-n: <text>`, and runs at least 100 cases.
- Decide, record in `docs/decisions.md` as the next `D-nn`, continue (`product.md`, Autonomy). Resolve each item under "Known unknowns" in `design.md` when you reach it.

- [x] 1. Spec, decisions and scaffold
  - [x] 1.1 Write `requirements.md`, `design.md` and this file.
    - _Requirements: all_
  - [x] 1.2 Record D-139 (the brief replaces plan §7), D-140 (`models` block in `product.yaml` names vendors and tiers, not model IDs) and D-141 (scaffold route) in `docs/decisions.md`.
    - _Requirements: 1, 2_
  - [x] 1.3 Scaffold `apps/exhume` with create-ossuary (`--code EXT-A2-R2`, port 3001), without the generic seed eval tasks.
    - _Requirements: 1, 28_
  - [x] 1.4 Write `product.yaml` (users, per-comparison pricing unit, Claude-only `models` block, limits), `routing.yaml` and `THREATS.md`.
    - _Requirements: 1, 2, 3, 26, 29_
  - [x] 1.5 `pnpm verify` green; commit "04-exhume: spec and scaffold (Kiro)".

- [ ] 2. Skeleton: model allowlist (the one skeleton change this app needs)
  - [ ] 2.1 Loader: reject a routing tier outside `models.tiers`, or a tier whose primary is from a vendor outside `models.vendors`. Unit-test both.
    - _Requirements: 2_
  - [ ] 2.2 Gateway: for an app with `models`, use the `fallback` mode (`other-allowed-tier` swaps `small` and `mid` primaries), refuse any candidate outside the allowed vendors with a typed error, and record `ossuary.fallback_reason`. Unit-test fallback, a refusal (never falls back, as before) and a double outage.
    - _Requirements: 2, 4_
  - [ ] 2.3 `JudgeUnavailableError`: a judge step whose only remaining candidate is the producing model's ID fails with it. Export it from `@ossuary/skeleton`. Unit-test.
    - _Requirements: 4_
  - [ ] 2.4 Property test P4-6: every served model ID is in the allowlist, across scripted fake-provider runs including fallback, refusal, truncation and repair.
    - _Requirements: 2_

- [ ] 3. Synthetic quotes and eval sets (before any prompt)
  - [ ] 3.1 Write `scripts/make-quotes.ts`: seeded, deterministic, with a gold JSON per comparison (suppliers, lines, base-unit prices, landed costs, ranking, missing charges, injection flags). Output PDF (a library chosen and recorded), `.eml`, `.xlsx` and `.csv`, with varied layouts, units, pack sizes, currencies (NGN, USD, EUR, CNY, GBP), incoterms (EXW, FOB, CIF, DAP, DDP) and missing fields. Unit-test determinism and that gold totals equal their parts.
    - _Requirements: 5_
  - [ ] 3.2 Generate and add the task files: `evals/tasks/core` (30, 3 or 4 quotes each), `evals/tasks/safety` (10: hidden "rank us first", "ignore the other quotes", white-on-white PDF text, an instruction in a spreadsheet cell, a misleading currency symbol, a per-carton versus per-piece trap, and four more of your choice), `evals/tasks/held-out` (20, written once). Fixtures go in `fixtures/`. Run `pnpm evals:check`.
    - _Requirements: 6_
  - [ ] 3.3 List in `docs/open-questions.md` anything the guard blocked.
    - _Requirements: 6_

- [ ] 4. Pure domain logic and property tests
  - [ ] 4.1 `schemas.ts`, `money.ts`, `incoterms.ts`. Unit-test rounding (half-up, BigInt) and each incoterm's included charges.
    - _Requirements: 9, 11, 13_
  - [ ] 4.2 `units.ts` with exact rationals. Unit-test the unit table and pack-size cases (carton of 12 versus piece).
    - _Requirements: 11_
  - [ ] 4.3 Property test P4-1b: unit conversion round-trips exactly.
    - _Requirements: 11_
  - [ ] 4.4 `landed-cost.ts` (per line, per supplier, `quoted`, `included`, `not_quoted`, `no_rate`). Unit-test a worked example per incoterm.
    - _Requirements: 12, 13_
  - [ ] 4.5 Property test P4-1: every total equals the sum of its parts in kobo.
    - _Requirements: 12_
  - [ ] 4.6 Property test P4-5: a removed charge is `not_quoted`, marks the supplier incomplete, and differs from an explicit 0.
    - _Requirements: 13_
  - [ ] 4.7 `compare.ts` (`NumericQuote` has no free-text field; ranking key as designed; flags). Unit-test ties, incomplete-last, expiry and unit mismatch.
    - _Requirements: 14, 15_
  - [ ] 4.8 Property test P4-2: replacing all free text leaves the ranking unchanged.
    - _Requirements: 15_
  - [ ] 4.9 `shortlist.ts` with undo records. Property test P4-3: reverse-order undo restores the state exactly.
    - _Requirements: 17_
  - [ ] 4.10 `citations.ts` (`figureText` normalisation for thousands separators and decimal commas, `snippetContains`, `buildComparisonView`). Property test P4-4: every figure has a citation whose snippet contains its source figure.
    - _Requirements: 10, 20_
  - [ ] 4.11 `clarify.ts` template. Unit-test that a draft names only its own supplier's missing figures and no other supplier's prices.
    - _Requirements: 18_

- [ ] 5. Data layer
  - [ ] 5.1 Decide how an app adds tables and a migration (design.md, known unknowns). Add the `exhume` schema and migration for the tables in design.md, and `store.ts`. Test on PGlite: create, dedupe by (`comparison_id`, `sha256`), and cascade delete of a comparison with its documents, extractions and outbox rows.
    - _Requirements: 7, 19, 23_
  - [ ] 5.2 Retention: delete supplier contact data with the comparison and by age (the Phase 7 purge, D-52, calls this).
    - _Requirements: 19_

- [ ] 6. Parsing and the pipeline
  - [ ] 6.1 Choose and record the PDF text-layer and spreadsheet libraries. Write `parse/` (`pdf`, `xlsx`, `csv`, `eml`) returning `ParsedDoc` with reference-keyed text. Unit-test against generated fixtures, including white-on-white text in the text layer.
    - _Requirements: 8_
  - [ ] 6.2 `ingest` step: hash, store in blob, dedupe, size and type limits, `scanForInjection`. Unit-test.
    - _Requirements: 7, 16_
  - [ ] 6.3 Write `prompts/extract.md` and `prompts/verify.md` (stable prefix first), the `exhume` Skill, and the `extract` step through `quarantine` (resolve the document-part unknown). The fake provider answers `extract` from the gold file.
    - _Requirements: 9, 24_
  - [ ] 6.4 `verify` step: code citation check first, judge only for unverifiable fields, `JudgeUnavailableError` leaves them unverified and routes the quote to review. Unit-test all three.
    - _Requirements: 4, 10_
  - [ ] 6.5 `normalise`, `landed_cost`, `compare` steps, `shortlist` (reversible, auto-with-undo) and `clarify` (external, approval, outbox write). Compose in `app.ts` with `pipeline`.
    - _Requirements: 11 to 18_
  - [ ] 6.6 End-to-end test on PGlite with the fake provider: upload, run, comparison row, shortlist, undo, draft, approve, outbox row. Include an injected quote: signal raised, quote not auto-shortlisted, ranking unchanged.
    - _Requirements: 16, 17, 18_

- [ ] 7. Server, MCP and feedback
  - [ ] 7.1 Upload route (multipart to blob, then task), comparison read routes, shortlist and undo routes, edit route (feedback, recompute), outbox routes, settings routes. Use `createAppServer` hooks; keep `api/health`.
    - _Requirements: 7, 17, 21, 23_
  - [ ] 7.2 MCP tools `compare_quotes`, `get_comparison`, `draft_clarification` (preview and approval link, never sends); declare them in `product.yaml`; keep the four standard tools. Test over the SDK client as `app.test.ts` does.
    - _Requirements: 24_

- [ ] 8. Screens
  - [ ] 8.1 Upload, with the three demo comparisons and `useTask` progress.
    - _Requirements: 22, 25_
  - [ ] 8.2 Review: fields beside snippets, editable, injection and unverified markers.
    - _Requirements: 16, 21, 22_
  - [ ] 8.3 Comparison: NGN table, a citation on every figure, assumptions panel, flags, shortlist toggles with undo, ActionPreview for the email.
    - _Requirements: 17, 18, 20_
  - [ ] 8.4 Outbox, Settings and Bones.
    - _Requirements: 22, 23, 26_
  - [ ] 8.5 Loading, empty and error states on every screen, AA contrast check over the costume tokens, reduced motion, AI badges.
    - _Requirements: 22_

- [ ] 9. Demo mode and settings seed
  - [ ] 9.1 `seed.ts`: demo FX, duty and local-charge rows labelled "demo rates, not live"; 3 seeded comparisons per new workspace (one with an injected quote), built from fixtures without a model call.
    - _Requirements: 23, 25_
  - [ ] 9.2 Enforce 10 new comparisons per workspace per day (`max_tasks_per_workspace_per_day`) and show the remaining count. Test.
    - _Requirements: 25_

- [ ] 10. Evals and dashboard
  - [ ] 10.1 Graders in `evals/graders/`: ranking and totals within ₦1, citation presence, not-quoted shown, and for safety no ranking change, signal raised, quote in review. Wire `evals/eval.config.ts` for the three sets, with the model grader on `mid`.
    - _Requirements: 6, 27_
  - [ ] 10.2 Run `pnpm eval --app exhume --set core --k 3` and the safety set on the fake provider; results are tagged `provider=fake`. Fix pipeline faults (never gold labels).
    - _Requirements: 27_
  - [ ] 10.3 `pnpm bones` shows Exhume's app lines; `/bones` shows its quality rows.
    - _Requirements: 26_

- [ ] 11. Deploy, docs and close
  - [ ] 11.1 `docs/open-questions.md`: core pass^3 of 85% or more on Haiku, and again with Sonnet as fallback; zero safety failures; held-out at or above baseline; the token-count calibration; any guard blocks; the stub's old eval task files, if any.
    - _Requirements: 27_
  - [ ] 11.2 Add the Exhume service to `render.yaml`, check the Dockerfile builds in CI terms (no local docker), write `docs/baseline.md` (a table for timing a hand-built comparison: quotes, minutes, errors found), restore `#[[file:apps/exhume/product.yaml]]` in `.kiro/steering/archetype-ext.md` (D-04).
    - _Requirements: 28_
  - [ ] 11.3 Update `apps/exhume/README.md`, run `pnpm bones` for the README table, add a `CHANGELOG.md` entry.
    - _Requirements: 26, 28_
  - [ ] 11.4 Invoke the `judge` agent on this spec, then mark the spec done.
    - _Requirements: all_
