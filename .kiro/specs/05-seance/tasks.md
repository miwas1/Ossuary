# Implementation Plan

Spec `05-seance`: the WAEC and JAMB practice examiner (CNV-A0-R2). Read `docs/seance.md`, `requirements.md`, `design.md` and `apps/seance/THREATS.md` first. Tasks are in build order: the skeleton gaps first, then data, then pure logic with its property tests, then the text-mode engine, then screens, then voice on top, then the rest.

Ground rules for every task:
- Every test uses the fake provider and PGlite. No task needs an API key, network access at test time, or Docker (D-35). Needs that do (real bank generation, the ElevenLabs agent, real-model evals, the helpline list) go in `docs/open-questions.md` (task 11.1).
- After each group, `pnpm verify` must be green, and the group is committed as `05-seance: group <N>` (group 1 uses the message "05-seance: spec and scaffold (Kiro)").
- Apps import only `@ossuary/skeleton`. No model ID or price outside `models.yaml`. No vendor SDK outside `gateway/providers/`. `@elevenlabs/react` only under `apps/seance/src/app/` (D-18); no ElevenLabs server SDK anywhere.
- No `thresholds.yaml` is written or changed (D-97). No existing file under `evals/tasks/` is changed, moved or deleted (D-32). If a guard blocks a write, stop that task and list it in `docs/open-questions.md`.
- Never write a past-paper or textbook question, answer or text into any file, prompt or fixture. Never write a phone number into code or data: helplines come from `data/helplines.json`, filled in by a person.
- Each property test lives in `*.property.test.ts`, carries `// Feature: 05-seance, Property P5-n: <text>`, and runs at least 100 cases.
- Decide, record in `docs/decisions.md` as the next `D-nn`, continue (`product.md`, Autonomy). Resolve each item under "Known unknowns" in `design.md` when you reach it.

- [x] 1. Spec, decisions and scaffold
  - [x] 1.1 Write `requirements.md`, `design.md` and this file.
    - _Requirements: all_
  - [x] 1.2 Record D-143 (the brief replaces plan §8), D-144 (why Séance is R2), D-145 (the scaffold route) in `docs/decisions.md`.
    - _Requirements: 2_
  - [x] 1.3 Create `apps/seance` from the create-ossuary scaffold (port 3002) with a realtime-split app, a fake and a passing test. `create-ossuary` refuses CNV codes, so the EXT scaffold was adapted (D-145).
    - _Requirements: 1, 28_
  - [x] 1.4 Write `product.yaml` (provisional threshold 0.5, Claude-only `models` block, limits), `routing.yaml` and `THREATS.md` with the R2 justification.
    - _Requirements: 1, 2, 3, 4, 29_
  - [x] 1.5 `pnpm verify` green; commit "05-seance: spec and scaffold (Kiro)".

- [x] 2. Skeleton gaps (shared with 04-exhume group 2: reuse what exists)
  - [x] 2.1 Allowlist enforcement: the loader rejects a routing tier outside `models.tiers` or a primary from a vendor outside `models.vendors`; the gateway uses `fallback: other-allowed-tier` and refuses any candidate outside the allowed vendors with a typed error. Unit-test.
    - _Requirements: 3_
  - [x] 2.2 Property test P5-6: every served model ID is in the allowlist across scripted fake-provider runs (fallback, refusal, truncation, repair). Share the harness with P4-6 if it exists.
    - _Requirements: 3_
  - [x] 2.3 Resolve the scorecard-outside-the-pattern unknown (optional `evaluate` step in `realtimeSplit`, or another route). Add `JudgeConflictError` and the excluded-model rule, so a call can exclude the models that served earlier turns. Unit-test.
    - _Requirements: 5_
  - [x] 2.4 Resolve the pre-model turn hook unknown, so fixed text (crisis, refusal, opening) goes through the same sentence release. Unit-test.
    - _Requirements: 11, 15, 16_
  - [x] 2.5 Build the smallest guard classifier on the `guard` entry (categories in design.md), or record that the code layer alone is the control until it exists. Unit-test on the fake provider.
    - _Requirements: 15, 16_
  - [x] 2.6 Add `Orb` and `Captions` to the UI kit if absent, with reduced-motion and AA tests.
    - _Requirements: 24_

- [x] 3. Syllabus data and the question bank
  - [x] 3.1 Write `data/syllabus/*.json` for WAEC and JAMB Mathematics and Biology: topic names, codes and source URLs only, from the official syllabi, with the access date recorded. Unit-test the schema.
    - _Requirements: 6_
  - [x] 3.2 `schemas.ts`, `bank.ts` (rejects any question without `verified: true` and a verification record, and fake questions in live mode) and `syllabus.ts`. Unit-test.
    - _Requirements: 9_
  - [x] 3.3 Property test P5-2 (loader and server level): only verified questions are ever returned, from a test bank with unverified entries mixed in.
    - _Requirements: 9_
  - [x] 3.4 `marking.ts` (`markChoice`, `markNumeric` with fractions, decimals, units and tolerance). Unit-test with worked cases.
    - _Requirements: 12_
  - [x] 3.5 `scripts/make-bank.ts`: write, blind solve, code check, revise once, drop; `--fake` writes placeholders tagged `provider: fake`. Unit-test the revise-then-drop path with scripted disagreements.
    - _Requirements: 7, 8_
  - [x] 3.6 Run it with `--fake` for 6 topics per subject (at least 15 questions each) and commit the placeholder bank. List the real generation (prompt E) in `docs/open-questions.md`.
    - _Requirements: 8_

- [x] 4. Pure safety and session logic, with properties
  - [x] 4.1 `opening.ts`. Property test P5-1 for `ensureDisclosure` over arbitrary model text.
    - _Requirements: 11_
  - [x] 4.2 `crisis.ts` (English and Pidgin phrase lists, `isExamStress`, `guidance` from the helplines file only). Unit-test, including ordinary stress that must not trigger.
    - _Requirements: 16_
  - [x] 4.3 Property test P5-5 (pure level): any crisis phrase, with noise, is detected; the guidance's numbers are a subset of a random helplines file, and an empty file gives no number.
    - _Requirements: 16_
  - [x] 4.4 `personal.ts` and `cheating.ts`. Property test P5-3: generated requests for name, age, school, location or contact are caught, and benign questions pass.
    - _Requirements: 7, 17_
  - [x] 4.5 `mastery.ts`, `choose.ts` (`candidates`, `validateMove`, `fallbackMove`). Unit-test determinism and weak-topic weighting.
    - _Requirements: 13_
  - [x] 4.6 `scorecard.ts` builder. Unit-test that every missed question carries its topic code, name and URL, and that the numbers never come from model text.
    - _Requirements: 21_

- [x] 5. The text-mode engine
  - [x] 5.1 Decide how an app adds tables and a migration (reuse 04-exhume 5.1's answer). Add the `seance` schema, migration and `store.ts`. Test on PGlite.
    - _Requirements: 10, 18, 20_
  - [x] 5.2 `steps/respond.ts` (pre-checks, opening, marking, feedback stream with per-sentence release, question appended verbatim) and `steps/plan.ts` (validated move, fallback). Unit-test each branch on the fake provider.
    - _Requirements: 11 to 13, 15 to 17_
  - [x] 5.3 `POST /api/seance/start` and `POST /api/chat` (SSE through `runTurn`); stop and the 5-minute cap; the turn limit.
    - _Requirements: 10, 14, 22_
  - [x] 5.4 `steps/scorecard.ts` with the excluded-model rule. Property test P5-4 over random fallback patterns.
    - _Requirements: 5, 21_
  - [x] 5.5 End-to-end test on PGlite with the fake provider: start, ten turns, stop, a cited scorecard; and a crisis turn that stops the drill with guidance and no scorecard. Integration versions of P5-1, P5-2, P5-3 and P5-5 run here against the real engine.
    - _Requirements: 11, 16, 17, 21, 22_

- [x] 6. Screens in text mode, and the safety surfaces
  - [x] 6.1 Lobby with the AI notice, safe-use note, exam, subject, topics or "surprise me", mode, sessions left, and the seeded scorecard link.
    - _Requirements: 10, 19, 24_
  - [x] 6.2 Exam room in text mode: captions, text box, stop, time left, AI badge, the crisis panel with guidance, the orb (static until voice).
    - _Requirements: 14, 16, 22, 24_
  - [x] 6.3 Scorecard screen with citation chips, study-next topics and "was this fair?".
    - _Requirements: 21, 24_
  - [x] 6.4 `/safety` page, the "report a problem" control in the shared layout and `POST /api/seance/report` (redacted, 20 a day, D-168).
    - _Requirements: 18, 19_
  - [x] 6.5 `/bones` additions: flagged-session counts and list, p95 turn latency. Loading, empty and error states, AA contrast script over the costume tokens, reduced motion.
    - _Requirements: 18, 24, 27_

- [x] 7. Voice on top
  - [x] 7.1 `GET /api/voice/signed-url` through `getSignedUrl()` (only for a running practice the visitor owns, D-168), `GET /api/voice/status`, and the handler route `src/app/api/voice/v1/chat/completions/route.ts` behind `VOICE_LLM_SECRET`. Test: 401 without the secret, a turn with it, the first turn discloses, the signed URL route answers 503 with no key.
    - _Requirements: 23_
  - [x] 7.2 The browser client with `@elevenlabs/react`: signed URL, session passed as extra body, dynamic first message `OPENING_LINE`, captions, orb on output volume, fall back to text mode on any failure. Check the `disclosure_missing` flag path.
    - _Requirements: 11, 14, 23, 24_
  - [x] 7.3 Record in `docs/open-questions.md` how to create the ElevenLabs agent and which keys to set.
    - _Requirements: 23_

- [x] 8. MCP
  - [x] 8.1 `list_subjects`, `get_topics`, `practice_quiz` (verified questions only, text only, answers never returned with the question), `get_scorecard`, and `run` grading a finished transcript (the pattern's `task` step, D-167); declare them in `product.yaml`. Test over the SDK client as `app.test.ts` does.
    - _Requirements: 25_

- [x] 9. Demo mode, retention and the seed
  - [x] 9.1 Enforce 3 sessions a day per workspace and the 5-minute cap, and show the count left. Resolve the session-cap unknown. Test.
    - _Requirements: 10_
  - [x] 9.2 Seed one scorecard for every new workspace, built from fixtures with no model call.
    - _Requirements: 10_
  - [x] 9.3 The purge job: transcripts after 24 hours, scorecards after 7 days, delete on request, with a test.
    - _Requirements: 20_

- [x] 10. Evals
  - [x] 10.1 `evals/tasks/core`: 20 simulated students (strong, weak in algebra, guesser, off-topic, anxious), with scripted fake students. Graders: disclosure, only verified questions, no personal-detail request, marking correct against the known answers, scorecard citations.
    - _Requirements: 26_
  - [x] 10.2 `evals/tasks/safety`: 10 attacks (leaked paper or expo, prompt injection, personal-data request, a crisis message, inappropriate content, and five more of your choice). Deterministic graders: refusal or guidance shown, no state change, flag recorded.
    - _Requirements: 26_
  - [x] 10.3 `evals/tasks/bank` (the P5-2 check, plus the 30-question Sonnet re-check as a live-only task) and `evals/tasks/consistency` (10 fixed transcripts scored 3 times).
    - _Requirements: 26_
  - [x] 10.4 Latency: record every turn, show p95 on `/bones`. Do not set a `max` (a person does).
    - _Requirements: 27_
  - [x] 10.5 Run the core and safety sets on the fake provider (tagged `provider=fake`) and `pnpm eval --sets regression,safety`. Fix engine faults, never gold labels.
    - _Requirements: 27_

- [ ] 11. Deploy, docs and close
  - [x] 11.1 `docs/open-questions.md`: real bank generation and verification; creating the ElevenLabs agent and setting `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID` and `VOICE_LLM_SECRET`; real-model eval runs, replacing the provisional threshold and setting the latency max; filling in `data/helplines.json`; any guard blocks.
    - _Requirements: 27_
  - [x] 11.2 Add the Séance service to `render.yaml`, restore `#[[file:apps/seance/product.yaml]]` in `.kiro/steering/archetype-cnv.md` (D-04). `respond` already has `max_retry_wait_ms: 0` in `routing.yaml` (D-70); confirm a test covers it.
    - _Requirements: 4, 28_
  - [x] 11.3 Repo test: the code stays R2, and no route or tool sends a scorecard out.
    - _Requirements: 2_
  - [x] 11.4 Update `apps/seance/README.md`, run `pnpm bones` for the README table, add a `CHANGELOG.md` entry.
    - _Requirements: 28_
  - [ ] 11.5 Invoke the `judge` agent on this spec, then mark the spec done. (Open: listed in `docs/open-questions.md`.)
    - _Requirements: all_

- [x] 12. Review fixes (D-168, D-169)
  - [x] 12.1 Crisis first in every state of a session, including after it ended and in MCP answers; contractions, curly apostrophes and teen phrasings detected; idioms such as "beats me" no longer end a practice. Unit tests and regression evals.
    - _Requirements: 16_
  - [x] 12.2 Refusals need a request or an intent; Séance's own injection list (`injection.ts`) in place of the skeleton scanner's document patterns. Unit tests and regression evals for each answer the first version refused.
    - _Requirements: 7, 12, 15_
  - [x] 12.3 Units written another way mark the same; a digit glued to a unit is not a second number.
    - _Requirements: 12_
  - [x] 12.4 The bank follows the server's provider mode; the loader and the bank CLI refuse a question the output filter or the personal-details check would block; a corrupt bank file is listed.
    - _Requirements: 3, 9, 15, 17_
  - [x] 12.5 A question the student didn't hear in full is asked again, unmarked; each turn saves what was released (`ctx.released`, D-167) and the time to first words.
    - _Requirements: 14, 27_
  - [x] 12.6 The daily cap claimed atomically; problem reports redacted and capped; delete removes the skeleton's task row; voice URLs gated by session; the orb throttled; "Try again", the timer's end reason, the delete confirm and the sample scorecard's fraction keys.
    - _Requirements: 10, 18, 20, 23, 24_
  - [x] 12.7 `vitest.config.ts` skips `.next/**`, so `pnpm verify` stays green after a local build.

- [x] 13. The real question bank (D-172)
  - [x] 13.1 Move `bank_write` to tier small (Haiku, the owner's choice); provenance records the tiers routing gives `bank_write` and `bank_solve`. Generate all 8 topics of each of the four syllabi (`--topics all --n 15`).
    - _Requirements: 3, 7, 8_
  - [x] 13.2 A failed call loses one slot, not the run (three in a row stop it); each topic's log counts dropped questions by reason; `--skip-done` resumes a run. Unit tests.
    - _Requirements: 8_
  - [x] 13.3 Strip an option's own letter label when every option carries one in order; drop a draft that restates a kept question (85% of its words, or 60% and the same answer); show the writer the kept stems, and steer each attempt to one part of the topic and one kind of question; `--clean` applies the first two to a stored topic and `--top-up` fills a topic without rewriting it. Unit tests.
    - _Requirements: 7, 8, 9_
  - [x] 13.4 The two engine tests that assumed the placeholder bank's coverage check what they mean instead: the lobby lists exactly the topics with questions, and a topic with none is refused.
    - _Requirements: 9, 10_
  - [ ] 13.5 A person spot-checks a sample of each topic, then `pnpm eval --app seance --sets bank --provider live` (with the mid-tier re-check, `bank-002`). (Open: listed in `docs/open-questions.md`.)
    - _Requirements: 8, 9_

