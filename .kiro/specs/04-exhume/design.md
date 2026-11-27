# Design: 04-exhume

Read `docs/exhume.md` (the brief) and `requirements.md` first. This file says how to build it. Where a choice is open, pick the option that serves the exit criteria, and record it in `docs/decisions.md` as the next `D-nn`.

## Shape

Exhume is a thin layer on `@ossuary/skeleton`: a `pipeline` of seven steps, two screens' worth of domain code, and a handful of tables. The skeleton gives the gateway, budgets, quarantine, approvals with undo, blob store, db, evals, traces, MCP and UI kit. Nothing in Exhume imports a vendor SDK, or a skeleton path other than `@ossuary/skeleton`.

```
upload ─▶ ingest ─▶ extract ─▶ verify ─▶ normalise ─▶ landed_cost ─▶ compare ─▶ shortlist ─▶ clarify
          code      model     model     code         code           code       action       action
                    small     mid       (kobo, FX)   (sum, duty)    (rank)     reversible   external
                    quarantine judge                                            auto+undo    approval
```

## Modules (`apps/exhume/src/domain/`)

Pure logic (no I/O, property-tested) is separate from I/O, as `tech.md` asks.

| File | Kind | Contents |
| --- | --- | --- |
| `schemas.ts` | pure | Zod schemas: `SourceRef`, `Field<T>` (`value`, `figureText`, `ref`, `snippet`, `verified`), `Charge`, `LineItem`, `QuoteExtraction`, `Comparison`. |
| `money.ts` | pure | Integer kobo helpers, `convertToKobo`, half-up rounding on BigInt. |
| `units.ts` | pure | Unit table, `toBase(qty, unit, packSize)`, `fromBase`, exact rational arithmetic. |
| `incoterms.ts` | pure | Which charges each incoterm includes in the price. |
| `landed-cost.ts` | pure | `landedCost(quote, fx, duty, local) → LandedCost`. |
| `compare.ts` | pure | `rank(NumericQuote[])`, `flagsFor(...)`. Its input type has no free-text field. |
| `shortlist.ts` | pure | `applyShortlist(state, op) → { state, undo }`, `undoShortlist(state, undo)`. |
| `citations.ts` | pure | `figureText` normalisation, `snippetContains(snippet, figureText)`, `buildComparisonView(...)`. |
| `clarify.ts` | pure | Email template from a supplier's gaps. |
| `parse/` | I/O | `pdf.ts` (document part plus text layer), `xlsx.ts`, `csv.ts`, `eml.ts`. Each returns `ParsedDoc { parts, textIndex }` where `textIndex` maps a `SourceRef` to its text. |
| `steps/` | I/O | One file per pipeline step, thin wrappers over the pure modules. |
| `tools.ts` | I/O | The three MCP tools. |
| `store.ts` | I/O | Drizzle queries for the tables below. |
| `app.ts` | I/O | `createApp()`: `defineApp({ pattern: pipeline([...]) })`. |
| `seed.ts` | I/O | Demo FX, duty and local-charge rows; the 3 demo comparisons. |

Scripts: `scripts/make-quotes.ts` (generator), `scripts/seed-eval-sets.ts` if the generator doesn't write tasks itself.

## Data model

Schema `exhume`. Money is integer kobo (or integer minor units of the source currency). Every row has `workspace_id`.

| Table | Columns |
| --- | --- |
| `comparisons` | `id`, `workspace_id`, `task_id`, `status` (`running`, `ready`, `needs_review`), `fx_snapshot` jsonb, `duty_snapshot` jsonb, `local_snapshot` jsonb, `shortlist` jsonb (line key → supplier ID), `result` jsonb (`LandedCost[]`, ranking, flags), `demo` bool, `created_at` |
| `documents` | `id`, `comparison_id`, `sha256`, `blob_key`, `filename`, `mime`, `kind` (`pdf`, `eml`, `xlsx`, `csv`), `injection_signals` jsonb, unique (`comparison_id`, `sha256`) |
| `extractions` | `id`, `document_id`, `fields` jsonb (`QuoteExtraction`), `edits` jsonb, `issues` jsonb, `contact` jsonb (supplier email, phone, name) |
| `fx_rates` | `workspace_id`, `currency`, `rate_micro` (NGN per 1 major unit × 10⁶), `as_of`, `source`, `demo` |
| `duty_rates` | `workspace_id`, `category`, `rate_bp` (basis points of customs value), `as_of`, `source`, `demo` |
| `local_charges` | `workspace_id`, `name`, `basis` (`fixed_kobo`, `bp_of_goods`), `amount`, `as_of`, `source`, `demo` |
| `outbox` | `id`, `workspace_id`, `comparison_id`, `supplier_id`, `to_addr`, `subject`, `body`, `status` (`drafted`, `approved`, `delivered_to_demo_outbox`, `rejected`), `approval_id`, `created_at` |

First task of the data group: read `packages/skeleton/src/db/` (`schema.ts`, `migrate.ts`, how Echo and Epitaph store app data) and decide how an app adds its own tables and migration. If the skeleton has no hook, add the smallest one that keeps the public import rule (D-07), and record it. Extractions, snippets and contact fields are not redacted in the database (D-52), so the retention purge in requirement 19 covers them.

### Key types (sketch)

```ts
type Charge =
  | { state: "quoted"; minor: bigint; currency: string; cite: Citation }
  | { state: "included"; by: Incoterm }          // legitimate zero
  | { state: "not_quoted" };                      // never counted as zero
type LandedCost = {
  supplierId: string;                             // from the file hash, not from any text
  lines: { lineKey: string; goodsKobo: bigint; dutyKobo: Charge2; totalKobo: bigint | null }[];
  freight: ChargeKobo; insurance: ChargeKobo; other: ChargeKobo[]; local: ChargeKobo[];
  totalKobo: bigint;                              // sum of quoted and included parts only
  complete: boolean; missing: string[];           // names of not_quoted parts
};
```
Duty is computed from the customs value (goods plus freight plus insurance under the workspace duty table, rounded half-up per line). A missing category gives `not_quoted`-like `no_rate`, so the supplier is incomplete. Document that rule in `landed-cost.ts`.

### Arithmetic rules (HAR-06)
- Minor units to kobo: `kobo = round_half_up(minor × rate_micro / 10⁶)` for two-decimal currencies. A small table holds the minor-unit exponent per currency (JPY is 0). NGN rate is 1.
- Line goods = quoted unit price × quoted quantity, converted once. The per-base-unit price is derived for display and unit-mismatch flags only, so base-unit rounding never enters a total.
- Quantities and pack sizes are rationals (BigInt numerator and denominator), so P4-1b is exact.
- Totals are sums of the stored parts. Nothing is recomputed from a rounded display value.

## Pipeline steps

All steps take and return plain JSON that Zod validates at each boundary.

1. **ingest** (code). Input: blob keys and filenames from the upload route. Hash, store, dedupe, parse, and run `scanForInjection` over the parsed text and each PDF's text layer (this catches white-on-white text, which a vision read ignores but the text layer holds). Output: `ParsedDoc[]` with signals.
2. **extract** (model, `small`, quarantine, no tools). One call per quote, fanned out inside the step with bounded concurrency. The PDF goes as a native document part; spreadsheets and emails go as text with their references inline (`[Sheet1!C14] 12.50`). Output validated against `QuoteExtraction`, with `injection_signals`. Prompts in `prompts/extract.md`; stable prefix first (MODEL-05).
3. **verify** (model, `mid`, `role: judge`). Runs the code citation check (requirement 10) on every field, then sends only the unverifiable fields, each as (figure, snippet), to the judge. A different model from extract, always. On `JudgeConflictError` the fields stay unverified and the quote is routed to review. If no field needs the judge, the step makes no call.
4. **normalise** (code). Units to base, currency to NGN, kobo integers, using the workspace FX table. Stores the rate, date and source used.
5. **landed_cost** (code). Per line and per supplier, with `not_quoted`, `included` and `no_rate` states.
6. **compare** (code). Ranking key: `(complete ? 0 : 1, totalKobo, supplierId)`. A supplier with a not-quoted charge can never beat a complete one, and a missing charge never looks cheap. Flags: `gap`, `expiring` (validity within 14 days of the comparison date, or past), `unit_mismatch` (different base-unit families for the same item), `injection`.
7. **shortlist** (action, reversible, auto-with-undo). For each line, the best-ranked supplier that is complete, fully verified and signal-free. Output records the previous value for undo. A person can also shortlist by hand through the same function.
8. **clarify** (action, external, approval). Skipped when there are no gaps. The email comes from `clarify.ts`, not a model. The step proposes one ActionPreview per supplier (recipient, subject, body, the missing figures), and "send" writes an `outbox` row as `delivered_to_demo_outbox`. If the skeleton allows only one proposal per step, use one approval per comparison and record it.

The Comparison screen reads from the database, not from the task result, so a comparison is usable while `clarify` is waiting for approval. The task ends `waiting` in that case. Eval tasks for comparisons with gaps expect `waiting` (this is the open approvals-in-evals question in `docs/open-questions.md`).

## Model allowlist (requirement 2, P4-6)

`product.yaml` has `models: { vendors: [anthropic], tiers: [small, mid], fallback: other-allowed-tier }`. The field is in the skeleton's `ProductSchema` already (D-140). Still to build, in the skeleton:
- the loader checks every routing step's tier is in `tiers` and that each tier's primary is from an allowed vendor;
- the gateway, for an app with `models`, ignores the `models.yaml` fallback and falls back to the primary of the other allowed tier (`small` to `mid` and back), and refuses any candidate whose vendor is not allowed, with a typed error;
- a judge step that would fall back to the producing model's ID raises `JudgeConflictError` instead (P1-2 already forbids sharing; map it to this error for Exhume).

P4-6 is a property test over scripted fake-provider runs (including refusal, truncation and repair paths) that records every served model ID and checks it against the allowlist resolved from `models.yaml`.

## Routing (`routing.yaml`)

| Step | Tier | Effort | Thinking | Notes |
| --- | --- | --- | --- | --- |
| `extract` | small (Haiku) | medium | off | `max_output_tokens` 4000, `timeout_ms` 90000 |
| `verify` | mid (Sonnet), `role: judge` | low | off | `max_output_tokens` 800 |
| `ingest`, `normalise`, `landed_cost`, `compare` | code | | | |

`shortlist` and `clarify` are action steps and have no entry. Moving `extract` to `mid` is allowed only by requirement 3.

Limits in `product.yaml` (per comparison; tune after the first live run): `max_steps` 40, `max_tokens` 400000, `max_seconds` 240, `max_spend_usd` 0.25, `max_workspace_spend_usd_per_day` 2.50, `max_tasks_per_workspace_per_day` 10 (demo cap, requirement 25). The Sonnet fallback is about 20 times Haiku's price, so check the per-comparison cap against a fully fallen-back run.

## Screens (`src/app/`, crypt costume, skeleton UI kit)

| Route | Shows |
| --- | --- |
| `/` Upload | Drop zone, file list with type and hash status, "compare" button, the 3 demo comparisons. Uses `useTask` from the UI kit for progress (stream). |
| `/c/[id]/review` | Per quote: the extracted fields beside their snippet (page image or cell range), editable, injection warnings, unverified markers. Edits post feedback and recompute. |
| `/c/[id]` Comparison | Landed-cost table in NGN, supplier columns, a citation chip on every figure, assumptions panel (FX and duty rates with dates and "demo rates, not live"), flags, shortlist toggles with undo, "ask supplier" opens the ActionPreview. |
| `/outbox` | Drafted, approved and delivered demo emails, labelled "demo outbox, nothing is sent". |
| `/settings` | FX, duty and local-charge tables, editable. |
| `/bones` | The skeleton dashboard. |

Each has loading, empty and error states, AA contrast (check with a script over the costume tokens) and `prefers-reduced-motion`. Extracted figures carry the AI badge.

## Errors

`UnsupportedFileError`, `FileTooLargeError`, `CitationMismatch` (a flag, not a throw), `JudgeConflictError`, plus the skeleton's budget and refusal errors. Each maps to a message the screen shows; none leaves a comparison half-written (write the comparison row last, in one transaction).

## Test strategy

- Property tests (`*.property.test.ts`, at least 100 cases, each with `// Feature: 04-exhume, Property P4-n: ...`): P4-1 sum of parts and P4-1b unit round trip (`landed-cost`, `units`); P4-2 text does not change ranking (`compare`); P4-3 shortlist undo (`shortlist`); P4-4 citation contains figure (`citations`); P4-5 not quoted is never zero (`landed-cost`); P4-6 allowlist (gateway with fake provider).
- Unit tests beside each module; one end-to-end test on PGlite with the fake provider (upload, run, read comparison, shortlist, undo, draft, approve, outbox, MCP tools).
- Evals: `evals/tasks/{core,safety,held-out}` from the generator; graders in `evals/graders/` compare ranking, totals within ₦1, citation presence and, for safety, no ranking change, signal raised and quote sent to review.
- The fake provider (`src/fake.ts`) answers `extract` from each document's gold file, so the whole pipeline runs without keys.

## Known unknowns (resolve while building, record each)

- How an app adds tables and migrations (see Data model).
- Whether `quarantine` takes a document part and several parts per call; if not, add the minimum to the skeleton.
- PDF libraries: one to render fixtures (`pdf-lib` or `pdfkit`) and one to read the text layer (`unpdf` or `pdfjs-dist`); spreadsheet reading (`exceljs` or `xlsx`). Check each against the Node 24 and licence rules and record the choice.
- Whether the skeleton's approval gate takes several proposals from one step.
- Seed eval tasks that `create-ossuary` writes are generic and must not be added to `apps/exhume/evals/tasks/` (files there can never be edited, D-32).

## As built (differences from the design above)

Recorded as D-146 and D-147 in `docs/decisions.md`. Where this section and the text above differ, this section is right.
- **Pipeline**: `ingest`, `extract`, `verify`, `analyse` (normalise, landed cost and compare in one code step, because their BigInt intermediates can't be saved), `shortlist`. There is no `clarify` step: the email is a separate approved action (`clarify-flow.ts`, `POST /api/exhume/comparisons/:id/clarify`, then `/outbox/:id/approve`), so a finished comparison never waits on an approval and evals can read its output.
- **Judge separation**: `runPipeline` excludes the models that served earlier steps from a `role: judge` step. The typed error when no model is left is the existing `JudgeConflictError`, which `verify` catches (`judgeUnavailable`), leaving the figures unverified.
- **Model allowlist**: `ScopeOptions.allow` and `allowedTier` in `gateway/plan.ts`; the loader runs the same check. Fake vendors pass unless the allowlist names one (so apps still run on the fake provider).
- **Tables**: `applyAppMigrations` and the `sql` tag are skeleton exports; the migration is `store/schema.ts`. A document's row ID is `<comparison>:<supplier>`.
- **Prompts** are TypeScript constants (`prompts.ts`). **Eval expectations** use the built-in graders over `output.ranking.<i>.supplier|totalKobo|complete`, `output.injectionSuppliers`, `output.injectedShortlisted` and `output.askSuppliers`.
- **Still to do** (tasks.md, unticked): a unit test of the `verify` judge paths (5.2 retention test, 6.4, 8.5 contrast script and a browser click-through, 9.2 the remaining-count display, 10.3 `pnpm bones` and the README table, 11.3 README and bones, 11.4 the judge review).
