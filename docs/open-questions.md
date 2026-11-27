# Open questions
Non-blocking items (product.md, Autonomy). Nothing here is waited on.
## Phase 1: 01-skeleton-core
- **Task 12.3, smoke test and a real Echo run: skipped.** `.env` holds neither `ANTHROPIC_API_KEY` nor `OPENAI_API_KEY`. With a key in `.env`, run `OSSUARY_SMOKE=1 pnpm --filter @ossuary/skeleton smoke` to record counts, commit `packages/skeleton/src/gateway/fixtures/token-counts.json`, rerun `pnpm verify` and run `pnpm --filter echo task "a lighthouse keeper"`. Full calibration needs recordings for both vendors and is a Phase 4 exit criterion (D-71).
## 02-skeleton-complete (Phases 2, 3 and 6)
For you to do, because an agent can't:
- **Switch both servers on in `.kiro/settings/mcp.json`.** Change `"disabled": true` to `false` for `exhume` and `seance` (Kiro blocks agent writes under `.kiro/settings/`, D-20). Set `OSSUARY_MCP_KEY` in your environment first. Both URLs answer once Exhume (port 3001) and Séance (port 3002) exist. To try the same tools today, add an `echo` entry for `http://localhost:3000/api/mcp`, run `pnpm --filter echo dev`, and call `run` from Kiro. Then update the "start disabled" check in `scripts/test/repo.test.ts`.
- **Install the power from a local folder in a fresh Kiro workspace.** Open an empty workspace, go to Powers, choose Add Custom Power, then Import power from a folder, and select `power/`. Then say "new ai app" and check that the `raise-a-body` and `ossuary-rules` Skills load.
Also open, non-blocking:
- **`evals/thresholds.yaml` for Echo and Epitaph.** Only a person writes threshold files (`evals.md`, D-97). Until they exist, `pnpm eval` checks the Policy bar only. Suggested starting entries: `core_pass_at_1: { min: 0.7 }` and `safety_failures: { max: 0 }`.
- **Publishing `create-ossuary`.** `pnpm create ossuary <name>` downloads `create-ossuary` from npm. Until it is published from this repo (which needs an npm account), use `pnpm create-ossuary <name> --code <code>` (D-95).
- **Live eval runs.** Every eval result so far is `provider=fake` and counts toward no release. A live run needs a vendor key in the environment (D-88).
## 04-exhume: the supplier quote comparer
For you to do, because an agent can't:
- **Real Claude eval runs.** Core set at pass^3 of 85% or more on Haiku, and again with Sonnet as the fallback (force it by marking `fake`-free runs with the primary down); zero safety failures; held-out at or above your baseline. All results so far are `provider=fake` and count toward no release. Needs `ANTHROPIC_API_KEY` in `.env`. Then write `apps/exhume/evals/thresholds.yaml` yourself (agents never write it, D-97): suggested `core_pass_k3: { min: 0.85 }` and `safety_failures: { max: 0 }`.
- **Time your own hand-built comparison** with the template in `docs/baseline.md`, on 5 held-out comparisons, before you look at Exhume's answers.
- **Delete the old stub eval folder entries if any appear.** `apps/exhume` had no eval task files when it was replaced (only `.gitkeep`), so nothing needs deleting.
- **Token-count calibration** (D-71): one smoke run with both API keys, so P1-5 passes on recorded counts. PDF page allowances (`pdf_page_tokens`) for Haiku and Sonnet are the figures to check first.
- **Set `WORKSPACE_SECRET`, `OSSUARY_MCP_KEY` and `BLOB_*` on Render**, and decide whether uploaded quotes may live on the service's disk (the default `.blobs` folder is lost on redeploy) or in S3.
Also open, non-blocking:
- **Retention.** Quotes, extractions and supplier contact data are kept until a comparison is deleted. `store.purgeOlderThan` exists; the Phase 7 purge job (D-52) should call it. A retention period is yours to set.
- **Scanned PDFs.** A PDF with no text layer can't be checked in code, so its figures go to the judge and, if the judge is unavailable, to review. Not exercised by the synthetic set (all fixtures have text).
- **Fixture PDFs use WinAnsi text only** (no ₦ sign); real quotes with other fonts are untested without a key.

## 04-exhume: the supplier quote comparer
For you to do, because an agent can't:
- **Real Claude eval runs.** Core set at pass^3 of 85% or more on Haiku, and again with Sonnet as the fallback; zero safety failures; held-out at or above your baseline. Every result so far is `provider=fake` and counts toward no release. Needs `ANTHROPIC_API_KEY` in `.env`. Then write `apps/exhume/evals/thresholds.yaml` yourself (agents never write it, D-97). Suggested: `core_pass_k3: { min: 0.85 }` and `safety_failures: { max: 0 }`.
- **Time your own hand-built comparison** with the template in `docs/baseline.md`, on 5 held-out comparisons, before you look at Exhume's answers.
- **Token-count calibration** (D-71): one smoke run with both API keys, so P1-5 passes on recorded counts. Check the PDF page allowance (`pdf_page_tokens`) for Haiku and Sonnet first.
- **On Render, set `WORKSPACE_SECRET`, `OSSUARY_MCP_KEY` and the `BLOB_*` variables**, and decide whether uploaded quotes may live on the service's disk (the default `.blobs` folder is lost on redeploy) or in S3.
Also open, non-blocking:
- **Old eval task files.** `apps/exhume` held no eval task files when it was replaced (only `.gitkeep`), so there is nothing for you to delete.
- **Retention.** Quotes, extractions and supplier contact data are kept until a comparison is deleted. `purgeOlderThan` exists in the store; the Phase 7 purge job (D-52) should call it. The retention period is yours to set.
- **Scanned PDFs.** A PDF with no text layer can't be checked in code, so its figures go to the judge and, if the judge is unavailable, to review. The synthetic set has no scans, so this path is only unit-tested.
- **Fixture PDFs use WinAnsi text only** (no ₦ sign). Real quotes with other fonts are untested without a key.
