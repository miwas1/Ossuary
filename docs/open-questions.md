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
