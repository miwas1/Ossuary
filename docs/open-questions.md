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
## 03-skeleton-hardening: second review fixes (D-126 to D-132)
For you to do, because an agent can't:
- **Revoke the GitHub token in the `origin` remote URL.** `git remote -v` shows a personal access token inside the URL. Revoke it on GitHub, then run `git remote set-url origin https://github.com/miwas1/Ossuary.git` and sign in through a credential helper.
- **Live runs: done for Anthropic on 26 Nov 2026.** `pnpm --filter echo task "a lighthouse keeper"` completed with a verdict from the judge (D-129 holds), and the smoke test recorded 27 token counts, which led to D-133. Still unproven live: a tool loop with thinking blocks (D-127), and anything on OpenAI, because `OPENAI_API_KEY` is not set, so every fallback fails until it is.
Also open, non-blocking:
- **School-subject words in the output filter.** A sentence such as "mother-to-child transmission of sexually transmitted infections" still matches the `csam` rule, because a regex can't tell a biology answer from abuse. Séance (exam practice) will meet this. Letting named subject phrases through would loosen a safety rule, so it needs your decision; the guard classifier (task 8.3) is the planned answer.
- **Eval result files.** `apps/echo/evals/results/` and `examples/epitaph/evals/results/` hold untracked `2026-11-26-421bf94.json` files. `evals.md` says results are committed.
## 03-skeleton-hardening: runtime, voice and first screen (groups 5, 6, 7 and 10)
For you to do, because an agent can't:
- **Set `WORKSPACE_SECRET`** (any long random string) in `.env` and on Render. With a vendor key and no secret, every task route answers 503 (D-120).
- **Open the first screen in a browser once.** Run `pnpm --filter epitaph dev` and try http://localhost:3010. The routes, the stream and the page were checked over HTTP, but no browser is installed here, so the client side (`useTask`) has not been clicked through.
- **Point the voice agent at the endpoint.** Séance mounts `openAiCompatibleHandler(server)` at `/v1/chat/completions`. In ElevenLabs, set the Custom LLM URL and the key (`VOICE_LLM_SECRET`), and pass the session ID from `POST /api/sessions` as `custom_llm_extra_body: { session }`.
Also open, non-blocking:
- **Approvals in eval runs.** The eval runner has no way to decide an approval, so an app whose tasks wait for one can't have `status: completed` eval tasks. Epitaph's `keep` step (Requirement 21.2, D-136) waits on this. Options: an `approvals: approve | reject` field on eval tasks, or evals that expect `waiting`.
- **Not built from spec 03:** the guard classifier (8.3), OTLP export (9), the pack test and `dist` build (11), the README rewrite and rule-ID check (12), hook evidence (13) and the judge review (14).
