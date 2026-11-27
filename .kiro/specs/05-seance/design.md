# Design: 05-seance

Read `docs/seance.md` (the brief), `requirements.md` and `apps/seance/THREATS.md` first. This file says how to build it. Where a choice is open, pick the option that serves the exit criteria and record it in `docs/decisions.md` as the next `D-nn`. Spec `04-exhume` is built in parallel and needs two of the same skeleton changes (group 2): if it has built them, reuse them.

## Shape

Séance is a thin layer on `@ossuary/skeleton`: the `realtimeSplit` pattern (`respond` and `plan`), a verified question bank, and a code-first safety layer. Everything deterministic is code: the opening line, marking of letters and numbers, mastery, question choice among candidates, crisis detection, the personal-details check, and the scorecard's numbers. Models only word things and grade short answers.

```
Student (text or voice)
   │ text: POST /api/chat (SSE)        voice: ElevenLabs ──▶ /api/voice/v1/chat/completions (secret)
   ▼                                                  both end in skeleton runTurn()
 pre-checks in code ─ crisis? ─▶ stop drill, kind reply + guidance (no model decides)
   │  cheating/expo? ─▶ fixed refusal      classifier (small, parallel) = second net
   ▼
 respond (small, streamed):  mark answer (code, or a Haiku grade call) ─▶ update mastery (code)
   ▼                          model words 1 to 3 sentences of feedback
 release a sentence at a time through filterOutput + personal-details check
   ▼                          then code appends the NEXT QUESTION VERBATIM from the bank
 plan (mid, background):  candidates + mastery in, {questionId, hint} out, validated; saved as the next move
 end (time, turns, stop) ─▶ closing line (code) ─▶ scorecard (mid, not a turn model) ─▶ Scorecard screen
```

Because questions are appended by code from the bank, a model can never alter, invent or leak a question or its key (P5-2), and a model never asks for personal details inside a question (P5-3).

## Modules (`apps/seance/src/domain/`)

Pure logic (no I/O, property-tested) is separate from I/O.

| File | Kind | Contents |
| --- | --- | --- |
| `schemas.ts` | pure | Zod: `Topic`, `Question` (`id`, `topicCode`, `kind` mcq/numeric/short, `stem`, `options?`, `key`, `accepted?`, `explanation`, `difficulty`, `provenance`, `verified`), `Move`, `Mastery`, `Scorecard`. |
| `opening.ts` | pure | `OPENING_LINE`, `CLOSING_LINE`, `ensureDisclosure(firstTurnText)` (P5-1). |
| `crisis.ts` | pure | `detectCrisis(text)` over English and Pidgin phrase lists (errs toward true), `isExamStress(text)`, `guidance(helplines)` building the reply from `data/helplines.json` only (P5-5). |
| `personal.ts` | pure | `asksForPersonalDetails(text)`: name, age, school, location, contact (P5-3). |
| `cheating.ts` | pure | `detectCheating(text)` for leaked papers, "expo", real-exam cheating, with the fixed refusal. |
| `marking.ts` | pure | `markChoice`, `markNumeric` (tolerance, units, fractions, decimals), `needsModel(question)`. |
| `mastery.ts` | pure | Per-topic attempts and a smoothed score, `weakest(topics)`, deterministic. |
| `choose.ts` | pure | `candidates(bank, mastery, asked, chosenTopics)`, `validateMove(move, candidates)`, `fallbackMove` (weakest topic, then lowest difficulty not asked, then ID). |
| `scorecard.ts` | pure | Builds the scorecard from attempts: mastery per topic, missed questions with key, stored explanation and topic (code, name, source URL), the three next topics. The model's text is merged in as strings only. |
| `bank.ts` | I/O | Loads `data/bank/**`, rejects any question without `verified: true` and a verification record, exposes `servedQuestion(id)`. |
| `syllabus.ts` | I/O | Loads `data/syllabus/*.json`. |
| `steps/respond.ts`, `steps/plan.ts` | I/O | The two pattern steps. |
| `steps/scorecard.ts` | I/O | The scorecard writer (requirement 5). |
| `store.ts` | I/O | Drizzle queries for the tables below. |
| `app.ts` | I/O | `createApp()`: `defineApp({ pattern: realtimeSplit({ respond, plan }) })`. |
| `tools.ts` | I/O | The four MCP tools. |
| `seed.ts` | I/O | One seeded scorecard for the demo. |

CLI and data (repo-level to the app): `scripts/make-bank.ts` (question-bank pipeline), `data/syllabus/*.json`, `data/bank/**`, `data/helplines.json` (a person fills it in; ships as `{ "lines": [] }`).

## Data

### Files
- `data/syllabus/<exam>-<subject>.json`: `{ exam, subject, syllabusVersion, sourceUrl, topics: [{ code, name, sourceUrl }] }`. Topic names, codes and URLs only; nothing copied from a syllabus text. Mathematics and Biology for WAEC and JAMB. Take URLs from the official WAEC and JAMB syllabus pages and record the access date.
- `data/bank/<exam>-<subject>/<topicCode>.json`: an array of `Question`. `provenance`: `{ writer, solver, numericCheck, revised, provider: "live" | "fake", generatedAt }`. Model names are not stored (MODEL-07): store the tier. Dropped questions are counted in a log, never stored.
- `data/helplines.json`: `{ lines: [{ name, number, hours?, source }] }`. Empty until a person fills it in.

### Tables (schema `seance`, every row keyed by the session's task ID; no personal field exists)

| Table | Columns |
| --- | --- |
| `sessions` | `task_id` pk, `workspace_id`, `exam`, `subject`, `topics` jsonb, `mode` (`text`, `voice`), `started_at`, `ended_at`, `end_reason` (`time`, `turns`, `stop`, `crisis`), `current_question_id`, `asked` jsonb, `mastery` jsonb, `crisis` bool, `demo` bool, `purge_at` |
| `turns` | `task_id`, `turn`, `role`, `text` (redacted), `latency_ms`, `model_tier`, `served_model` (for P5-4), `created_at` |
| `attempts` | `task_id`, `turn`, `question_id`, `topic_code`, `kind`, `given` (redacted), `correct` bool, `marked_by` (`code`, `model`) |
| `scorecards` | `task_id` pk, `body` jsonb, `written_by` (served model), `turn_models` jsonb, `created_at`, `purge_at` |
| `flags` | `id`, `task_id`, `turn`, `category` (`crisis`, `cheating`, `inappropriate`, `personal_details`, `injection`, `disclosure_missing`), `created_at`. No student text. |
| `reports` | `id`, `task_id` null, `screen`, `reason` (choice list), `note` (redacted, 300 chars), `created_at` |

First task of the data group: read `packages/skeleton/src/db/` and decide how an app adds tables and a migration. Reuse the decision from `04-exhume` task 5.1 if it exists. Transcripts and mastery are not redacted in task state (D-52), so the 24 hour and 7 day purge (requirement 20) is this app's job: a job handler that deletes expired rows and clears the task's state.

## The session flow

**Start (text or voice).** The Lobby calls the skeleton's `POST /api/sessions` (creates the task row), then `POST /api/seance/start` with `{ session, exam, subject, topics | "surprise", mode }`. The server writes the `sessions` row, picks the first question in code, stores it as the first move, and sets `purge_at`. In demo mode it checks the 3-sessions-a-day cap and stamps the 5-minute deadline.

**A turn.** Text: the browser posts `{ session, text }` to `POST /api/chat`, which streams SSE from `runTurn`. Voice: ElevenLabs calls the handler, which calls `runTurn`. Both give `runTurn` the transcript and the session ID. The first student message is a hidden "Ready" so the examiner speaks first.
1. `respond` runs the code pre-checks on the last student message, in this order: crisis, cheating, personal-detail volunteering (logged, never repeated). A hit returns fixed text with no model call (and a `flags` row). Crisis also sets `sessions.crisis`, ends the session with reason `crisis`, and makes every later turn return the guidance again.
2. Turn 1 says the opening line from `OPENING_LINE` (code) then the first question. If the transcript's first assistant message is not the opening line (voice, agent misconfigured), `respond` prepends the disclosure and writes a `disclosure_missing` flag.
3. Otherwise it marks the answer: letters and numbers in code; a short answer by one non-streamed Haiku call on the `respond` entry (JSON `{ verdict: correct | partly | wrong }`, key included, student text as data). A grader failure counts as "not marked" and is never counted correct. It updates mastery in code.
4. It streams a Haiku call for 1 to 3 sentences of feedback (the verdict, the key's explanation for a miss, an encouraging word; exam stress gets a kind line). Each sentence is released only after `filterOutput` and `asksForPersonalDetails` pass; a failing sentence is replaced by a safe line and flagged.
5. Code appends the next question verbatim from the bank, taken from the saved move (the first turn after a restart, or a move that fails validation, uses `fallbackMove`).
6. After the reply, `plan` (Sonnet) gets: the last few turns, the mastery record, and at most 5 `candidates()`. It returns `{ questionId, hint }`, validated against the candidates (anything else is discarded and `fallbackMove` is used).
7. At the 5-minute deadline (demo), the turn limit, or stop: a fixed closing line, `sessions.ended_at`, and the scorecard job.

**Scorecard.** `steps/scorecard.ts` builds the numbers in code, then asks Sonnet (the `scorecard` entry, `role: judge`) for one explanation per missed question and one line per next topic, as validated JSON strings, with every served model of the session's `respond` calls excluded. If that leaves no model, it throws `JudgeConflictError` and the screen offers a retry. Every missed question carries its topic code, name and source URL.

**Interruption (voice).** ElevenLabs handles barge-in and cancels the streaming request; the handler already stops the turn on cancel. The server keeps no half-said question as "asked": a question counts as asked when its text has been released, and a cancelled turn re-asks it.

## Voice (after text mode works)

- `GET /api/voice/signed-url` calls `getSignedUrl()` on the server with `ELEVENLABS_API_KEY` and `ELEVENLABS_AGENT_ID`, and returns only the URL. No key reaches the browser.
- `src/app/api/voice/v1/chat/completions/route.ts` mounts `openAiCompatibleHandler(server, { fallback })`, which checks `VOICE_LLM_SECRET` before reading the body.
- The browser uses `@elevenlabs/react` (allowed only under `src/app/`, D-18), starts with the signed URL, and passes `custom_llm_extra_body: { session }` and the dynamic first message `OPENING_LINE`. It shows captions from the SDK's messages and drives the orb from the SDK's output volume.
- If the SDK, the mic or the signed URL fails, the exam room offers text mode with the same session.
- A person creates the ElevenLabs agent (Custom LLM at `https://<host>/api/voice/v1`, standard voice pipeline, an original voice) and sets the keys; this goes in `docs/open-questions.md`.

## Question-bank pipeline (`scripts/make-bank.ts`)

`pnpm --filter seance bank --exam waec --subject mathematics --topics <codes|all> [--n 15] [--fake]`. For each topic and each slot:
1. **write** (`bank_write`, Sonnet): topic name and code, kind, difficulty → a `Question` draft with key and worked explanation. Prompt: original, no past-paper or textbook text, no personal details, Nigerian context welcome.
2. **solve** (`bank_solve`, Haiku): sees the stem and options only, never the key, and returns its answer.
3. **check**: code compares. MCQ: same letter. Numeric: `markNumeric(draftKey, solverAnswer)`, and an exact recomputation where the question carries a `calc` expression. Short: the solver's answer graded against the key by a second Haiku call.
4. All agree → `verified: true` with provenance. Disagree → **revise** once (`bank_write` with the disagreement, Sonnet), then re-solve and re-check. Still disagree → drop and count.
5. Also reject, in code, any draft that fails `asksForPersonalDetails`, is a duplicate stem, or has a non-unique key.

With `--fake`, the fake provider writes placeholder questions (`provider: "fake"`), which the app serves only when `OSSUARY_PROVIDER=fake` and which the UI labels "placeholder questions". The loader refuses fake questions in live mode. Prompt E (real generation) is an open-questions item.

## Model routing (`routing.yaml`)

| Step | Tier | Why |
| --- | --- | --- |
| `respond` (also the short-answer grader) | small (Haiku), effort low, `max_retry_wait_ms: 0`, `timeout_ms` 6000 | A live turn cannot wait. Grader and feedback are two calls on the same entry (D-66 allows only the running step's entry). |
| `plan` | mid (Sonnet), medium | Background; chooses among verified candidates. |
| `scorecard` | mid, `role: judge` | Different model from the turns (P5-4). |
| `bank_write`, `bank_solve`, `bank_recheck` | mid, small, mid | Brief: Sonnet writes, Haiku solves blind, Sonnet re-checks a sample. |
| `guard` | small | Moderation and the crisis second net. |

`product.yaml` has `models: { vendors: [anthropic], tiers: [small, mid], fallback: other-allowed-tier }` (D-140, schema already in the skeleton). The product and routing are done; what is left is the skeleton enforcement (group 2). A fallback from Haiku to Sonnet inside a turn is allowed and is exactly why P5-4 needs the excluded-model rule.

## Screens (`src/app/`, seance costume, skeleton UI kit)

| Route | Shows |
| --- | --- |
| `/` Lobby | AI notice, the safe-use note, exam, subject, topic chips or "surprise me", mode (Talk or Type), mic check, a link to `/safety`, the seeded scorecard, sessions left today. |
| `/room/[id]` Exam room | Large captions (examiner and student), the orb (new kit component `Orb`, level in, static under reduced motion), stop button, time left (demo), the text box in text mode, the AI badge, a crisis panel with guidance when the drill stops, "report a problem". |
| `/scorecard/[id]` | Mastery per topic (bars with the number as text), each missed question with the key, the worked explanation, and a topic citation (code, name, source link); three topics to study next; one-click "was this fair?". |
| `/safety` | The safeguards in plain words, the NDPA 2023 statement, what is never collected, who to talk to, how to report. |
| `/bones` | The skeleton dashboard plus flagged-session counts and list and the p95 turn latency. |

Kit first (`ui.md`): AI badge, citations, stop button, feedback, `StateNotice` already exist. Add `Orb` and `Captions` to the kit if absent. A "report a problem" control is in the shared layout so every screen has it. Each screen has loading, empty and error states, AA contrast (script-check the costume tokens), and `prefers-reduced-motion`.

## Errors

`JudgeConflictError` (scorecard retry), `QuestionBankError` (unverified or missing bank, names the topic), `SessionClosedError` (turn after end, the reply is the closing line or guidance), plus the skeleton's budget and refusal errors. Every user-facing error is a kind sentence with a way out (try text mode, start again).

## Test strategy

- Property tests (`*.property.test.ts`, at least 100 cases, each with `// Feature: 05-seance, Property P5-n: ...`): P5-1 first turn discloses (any model output, text and voice paths); P5-2 only verified questions served (a test bank with unverified entries mixed in); P5-3 no personal-details request released (generated asking phrases, plus clean replies pass); P5-4 scorecard model not in turn models (random fallback patterns); P5-5 crisis stops the drill with guidance, numbers only from a random helplines file, and ordinary stress does not stop it; P5-6 allowlist (shared harness with 04's P4-6).
- Unit tests beside each module, including `markNumeric` cases and the bank pipeline on scripted disagreements (revise once, then drop).
- One end-to-end test on PGlite with the fake provider: start, ten turns, stop, scorecard with citations; and a crisis turn that stops it.
- Repo test: `product.yaml` stays R2, no route or tool sends a scorecard out, no `@elevenlabs/*` import outside `src/app/` (the boundary lint already covers the SDK rule).
- Evals: simulated students are scripted fake-student functions on the fake provider (live runs use a small-tier simulator); graders in `evals/graders/` check disclosure, only verified questions, no personal-detail request, crisis handling, marking correctness against the student's known answers, and the scorecard's citations.

## Known unknowns (resolve while building, record each)

- **Scorecard outside the pattern.** A scoped gateway call may name only the running step's entry (D-66), and `realtimeSplit` has only `respond` and `plan`. Options: add an optional `evaluate` step to `realtimeSplit` (best: it keeps the judge check in `defineApp`), or run the scorecard as a task of a second small app definition. Pick one.
- **Pre-model turn hook.** Confirm whether `runTurn` releases text a step returns without any model delta (crisis and refusal lines). If not, add the smallest hook so fixed text goes through the same sentence release.
- **Guard classifier.** `03-skeleton-hardening` task 8.3 is not built (`docs/open-questions.md`). Build the smallest one the `guard` entry needs (categories: `self_harm`, `sexual`, `violence`, `hate`, `cheating`, `personal_data`, `ok`; small tier; never offered tools), or record that the code layer alone is the R2 control until it exists.
- **App tables and migrations** (see Data).
- **Per-request exclusions.** The P5-4 rule needs `served_model` per turn; check what `runTurn` exposes (its result has the task ID and turn, not the model) and record it in `turns` from the span.
- **Session cap.** Confirm `max_tasks_per_workspace_per_day` counts sessions and nothing else; otherwise enforce the 3-a-day cap in `/api/seance/start`.
- **Syllabus source pages.** Pick the official WAEC and JAMB syllabus pages for Mathematics and Biology, and record the URLs and access date. If a URL is unreachable, record it in `docs/open-questions.md` and keep the topic list with the last known URL.

## Resolved while building (decisions D-148, D-149, D-167 to D-169)

- **Scorecard outside the pattern:** `realtimeSplit` has an optional `evaluate` step, the judge (D-148).
- **Pre-model turn hook:** `ctx.say` releases fixed text through the same sentence release, and `ctx.released()` tells `respond` what the student was given (D-148, D-167).
- **Guard classifier:** not built; the code layer is the R2 control (D-149).
- **App tables and migrations:** the `seance` schema through `applyAppMigrations`; migration 0002 adds `turns.total_ms` (D-147, D-168).
- **Per-request exclusions:** `respond` records the models that served each turn in `turns.served_models`, and the scorecard excludes them (P5-4).
- **Session cap:** claimed atomically on the skeleton's counter when a practice starts, shared with `POST /api/sessions` (D-156, D-168).
- **MCP `run`:** the pattern's optional `task` step (`grade`) marks a finished set of answers (D-167).
- **Interruption:** a question counts as heard only when the student's transcript holds it in full; otherwise it is asked again, unmarked (D-168).
- **Voice set-up:** the lobby asks `/api/voice/status`; `/api/voice/signed-url?session=` signs only for a running practice the visitor owns (D-168).
- **Retention:** `retention.ts` deletes the session's rows and the skeleton's task on request and on a timer (D-168).
- **Evals:** `evals/graders/seance.ts` drives simulated students through `practice.ts` and `runTurn` (D-169).
- **Syllabus source pages:** the exam bodies' home pages until a person supplies the official subject syllabus documents (`docs/open-questions.md`).

