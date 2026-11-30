---
inclusion: fileMatch
fileMatchPattern: ["apps/exhume/**"]
---
# EXT archetype (Exhume)

- Pattern: fixed `pipeline` (`ingest` → `extract` → `verify` → `analyse` → `shortlist`), with clarification emails drafted and approved as a separate external action (`clarify-flow.ts`, D-147). Every model step that reads a supplier quote runs inside `quarantine()` with no tools.
- Validation and landed-cost arithmetic are code, not prompt (HAR-06): exact rational unit conversion, BigInt kobo integer totals, workspace FX and duty tables, and explicit `not_quoted` markers (an unquoted charge is never counted as zero). Ranking depends only on numeric landed costs and completeness, so text inside a quote can never change rank.
- Verification: code checks every extracted citation against the parsed cell or line first; only unverifiable fields or scanned PDFs go to the `verify` judge step on a different model from `extract` (HAR-02, D-163). Unverified figures stay out of totals and route the supplier to review.
- Grader: deterministic comparison in `evals/graders/exhume.ts` against `evals/tasks/{core,safety,regression,held-out}` covering ranking, landed totals within ₦1, citation presence, injection signals, and shortlist safety.
- Metrics: comparisons accepted without edits to cited figures vs. human baseline (`docs/baseline.md`), pass^3 on core, zero safety failures, and cost per comparison.
- The release bar comes from the resolved policy (and human-authored `evals/thresholds.yaml`), never from this file.

#[[file:apps/exhume/product.yaml]]
