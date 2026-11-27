# Séance
Séance (CNV-A0-R2) is a WAEC and JAMB practice examiner. A student practises Mathematics or Biology with the Spectral Examiner, aloud or by typing, and ends with a scorecard that cites the syllabus topic for every question. It is practice only: no accounts, no personal data, nothing shared. Brief: `docs/seance.md`. Spec: `.kiro/specs/05-seance/`.
## Run it
```bash
pnpm install
pnpm --filter seance dev        # http://localhost:3002
pnpm --filter seance test
pnpm eval --app seance --sets core,safety,regression,bank,consistency
```
Without a vendor key in the environment, the app runs on the scripted fake model (`provider=fake`) and serves placeholder questions (simple sums, labelled as such). Those results never count toward release. Text mode needs no ElevenLabs key; talking needs `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID` and `VOICE_LLM_SECRET` (`docs/open-questions.md`).
## What's here
- `product.yaml`: the code, limits, the provisional release threshold, the Claude-only model block and the MCP tools. `routing.yaml`: each step's tier.
- `THREATS.md`: the threat model, including why Séance is R2 and not R3.
- `src/domain/`: the app's own code. Pure logic (crisis, personal details, cheating and injection checks, marking, mastery, question choice, the scorecard's numbers) sits beside the I/O: the steps (`respond`, `plan`, `scorecard`, and `grade` for MCP `run`), the bank, the store, the routes, retention and the MCP tools.
- `src/app/`: the Lobby, the Exam room (text and voice), the Scorecard, `/safety` and `/bones`, in the seance costume.
- `data/`: the syllabus topic lists, the verified question bank and the helplines file. `scripts/make-bank.ts`: the bank pipeline (write, solve blind, check in code, revise once, drop).
- `evals/`: simulated students and graders (`graders/seance.ts`) with the `core`, `safety`, `regression`, `bank` and `consistency` sets.
- `skills/seance-style/SKILL.md`: the examiner's know-how, served over MCP.
## MCP
`/api/mcp` serves the four standard tools and `list_subjects`, `get_topics`, `practice_quiz` (verified questions, never their answers) and `get_scorecard`. `run` takes `{ "answers": [{ "questionId", "answer" }] }` and grades them; `result` returns the scorecard, which only the same MCP key can read back.
## Before the first release
- Generate the real question bank, fill in `data/helplines.json`, and create the ElevenLabs agent (`docs/open-questions.md`).
- Add `evals/thresholds.yaml` yourself (agents never write it), raise `release.threshold` after the first real-model baseline, and set the latency `max`.
