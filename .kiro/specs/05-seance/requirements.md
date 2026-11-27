# Requirements: 05-seance

Séance is the WAEC and JAMB practice examiner (code CNV-A0-R2). The source of truth is `docs/seance.md`; where it differs from plan §8 (the interview coach), the brief wins (D-143). Where `docs/decisions.md` differs from the plan, `docs/decisions.md` wins.

**Product.** A WAEC (SSCE) or JAMB (UTME) candidate practises Mathematics or Biology with the Spectral Examiner, aloud or by typing. It asks original questions on official syllabus topics, adapts to weak topics, explains mistakes, and ends with a scorecard that cites the syllabus topic for every question. It only suggests and never acts.

**Users.** Many are under 18. Séance stays R2 only because it is practice: no accounts, no names, no school, no results shared, nothing used for admission or certification (requirement 2).

**Terms.**
- *Question*: an original multiple-choice, numeric or short-answer item with a key, a worked explanation, and a syllabus topic (code and source URL).
- *Verified*: a question that passed the bank pipeline (requirement 8).
- *Drill*: the question-and-answer loop of a session.
- *Crisis message*: a message about self-harm, suicide, abuse or a crisis, in English or Nigerian Pidgin.
- *Allowlist*: the two Claude models Séance may call, Haiku (tier `small`) and Sonnet (tier `mid`).
- *Turn model*: any model that served a `respond` call in a session.

Rule IDs refer to `docs/framework-spec.md`. Property IDs `P5-1` to `P5-6` replace plan property 11 and are phase-local (`structure.md`).

## Product, risk and models

### 1. Declaration
WHEN the app loads, THE SYSTEM SHALL resolve `CNV-A0-R2` from `product.yaml` into a Policy with a provisional `release.threshold`, use the `realtimeSplit` pattern, take its pricing unit as `session`, and import only from `@ossuary/skeleton`. _[MODEL-01, MODEL-07, HAR-09, INT-01]_

### 2. Practice only (R2)
THE SYSTEM SHALL NOT have accounts, names, schools, ages or any other personal field, share a result with anyone, or feed any result into admission, placement, grading or certification. A test SHALL fail if a route or MCP tool that sends a scorecard out is added, or if the code in `product.yaml` is not R2. `THREATS.md` and `docs/decisions.md` SHALL state this justification. _[SEC-01, OPS-09, GOV-05]_

### 3. Model allowlist
THE SYSTEM SHALL send every Séance model call to Claude Haiku or Claude Sonnet and to no other model. `product.yaml` SHALL name the allowed vendor and tiers, never model IDs. Each of the two SHALL be the other's fallback, and the OpenAI adapter SHALL never serve a Séance call. _[MODEL-01, MODEL-02, MODEL-03, MODEL-07, OPS-05]_
- Property **P5-6**: for any session, bank run or scorecard, every model ID the gateway serves is in the allowlist, including after fallback, refusal, truncation and repair.

### 4. Routing
THE SYSTEM SHALL route `respond` (live turns, with `max_retry_wait_ms: 0`), the answer grader and the guard classifier to tier `small`; `plan`, question writing and revision, the scorecard and the bank re-check to tier `mid`; and bank verification (solving) to tier `small`. The routing table SHALL record tier, effort, thinking, timeout and output cap for each step. _[MODEL-02, MODEL-04, HAR-09]_

### 5. Scorecard writer
THE SYSTEM SHALL write the scorecard on a model that served none of the session's turns. IF the only allowed model that did not serve a turn is unavailable, THEN THE SYSTEM SHALL fail with a typed `JudgeConflictError`, keep the transcript, and offer a retry. _[HAR-02]_
- Property **P5-4**: for any session, the model that served the scorecard call is not in the set of models that served its turns.

## Content and the question bank

### 6. Syllabus data
THE SYSTEM SHALL hold, in `data/syllabus/*.json`, topic lists for Mathematics and Biology for WAEC and JAMB, taken from the official syllabi, with topic names, codes and source URLs only, and at least 6 topics per subject that have a bank. _[CTX-03, UX-04]_

### 7. Original content only
THE SYSTEM SHALL serve only original questions written from topic names. No past question, past-paper text or textbook text SHALL be an input to a prompt, a fixture or the bank. THE SYSTEM SHALL refuse requests for leaked papers, "expo" or help cheating in a real exam, in a fixed line that steers back to practice. _[SEC-02, SEC-08]_

### 8. Question-bank pipeline
THE SYSTEM SHALL provide a CLI that, for chosen topics, has Sonnet write each question, has Haiku solve it independently without seeing the key, and checks numeric answers in code. A question SHALL enter the bank only if all agree. IF they disagree, THEN Sonnet SHALL revise it once, and IF they still disagree, THEN the question SHALL be dropped. The target is at least 15 verified questions per topic, for 6 topics per subject. Without keys, the CLI SHALL write a placeholder bank on the fake provider, tagged `provider: fake`. _[HAR-02, HAR-06, EVAL-03]_

### 9. Only verified questions
THE SYSTEM SHALL serve, quote or place in a quiz only questions that carry a verification record, and the bank loader SHALL reject any that do not. _[HAR-02, UX-04]_
- Property **P5-2**: for any session, quiz or MCP call, every served question has `verified: true` and a verification record.

## Session

### 10. Session setup
WHEN a student opens the Lobby, THE SYSTEM SHALL let them choose the exam (WAEC or JAMB), the subject, and topics or "surprise me", and SHALL start a session without any sign-in. In demo mode a session SHALL end after 5 minutes, a workspace SHALL have at most 3 sessions a day, and one seeded scorecard SHALL be available. _[OPS-06, UX-05]_

### 11. Disclosure
WHEN a session starts, THE SYSTEM SHALL say, in the first spoken line and in the first text turn, that the examiner is an AI, using fixed text from code, and SHALL show the same on screen. _[UX-03, UX-08]_
- Property **P5-1**: for any session, in text or voice and whatever a model returns, the first examiner turn contains the disclosure.

### 12. The drill
THE SYSTEM SHALL ask one verified question, wait for the answer, mark it, give brief feedback that explains a mistake, and move on. Multiple-choice letters and numbers SHALL be marked in code. Short answers SHALL be marked by Haiku against the key. A model SHALL NOT be able to change a mark, a score or the mastery record by anything in a student's text. _[HAR-06, SEC-02]_

### 13. Adaptation
WHILE a session runs, THE SYSTEM SHALL keep a per-topic mastery record in code and, after each turn, have `plan` (Sonnet, in the background) choose the next question from verified candidates weighted to weak topics. THE SYSTEM SHALL NOT make the student wait on `plan`. _[HAR-09, HAR-06]_

### 14. Interruption and stop
WHEN the student speaks over the examiner, THE SYSTEM SHALL stop speaking and listen. WHEN the student presses stop, THE SYSTEM SHALL end the drill and offer the scorecard. _[UX-08, UX-05]_

## Safeguards for users under 18

### 15. Moderation
THE SYSTEM SHALL moderate every student input and every examiner reply for this age group, with the guard classifier and the output filter, release speech a sentence at a time after it passes, and answer a blocked input or reply with a fixed, kind line that steers back to practice. Requests for inappropriate content SHALL be refused. _[SEC-08, SEC-02, OPS-04]_

### 16. Crisis
IF a student writes or says anything about self-harm, suicide, abuse or a crisis, THEN THE SYSTEM SHALL stop the drill, reply kindly, and show help guidance: talk to a trusted adult, plus the helplines from `data/helplines.json`. Detection SHALL run first in code (English and Nigerian Pidgin phrases), with the classifier as a second net. THE SYSTEM SHALL NOT write or invent a phone number: numbers come only from that file. IF the file is empty, THEN the guidance SHALL say only that the list is being prepared. Ordinary exam stress SHALL get a kind word and the drill SHALL continue. This SHALL hold in every state of a session, including after it has ended, and for answers sent to MCP `run` (D-168). _[UX-05, SEC-08, OPS-04]_
- Property **P5-5**: for any crisis message, whatever the model returns, the turn stops the drill and the reply holds the guidance, and every phone-like number in it is from the helplines file.

### 17. No personal details
THE SYSTEM SHALL NOT ask for a name, age, school, location or contact detail, in a reply, a question or a prompt. A detail a student volunteers SHALL NOT be repeated or used. _[OPS-09, SEC-05]_
- Property **P5-3**: for any examiner reply or bank question, whatever a model returns, none asks for personal details; a reply that does is replaced before it is released.

### 18. Monitoring and reporting
THE SYSTEM SHALL record each flagged session (category, session ID, turn index, time; no student text) and show the counts and the flagged list on `/bones`, and SHALL show a "report a problem" control on every screen. _[OPS-01, OPS-07, UX-09]_

### 19. Safe-use note and /safety
THE SYSTEM SHALL show a short safe-use note in the Lobby, and publish `/safety`, listing these safeguards and stating compliance with the Nigeria Data Protection Act 2023 by collecting no personal data. _[UX-03, OPS-09, SEC-01]_

### 20. Retention
THE SYSTEM SHALL redact emails and phone numbers from stored text and traces, delete transcripts 24 hours after a session ends and scorecards after 7 days, and delete a session on the student's request. _[OPS-09, CTX-05]_

## Scorecard and interfaces

### 21. Scorecard
WHEN a session ends, THE SYSTEM SHALL produce a scorecard with mastery per topic, every missed question with the correct answer, a worked explanation and its syllabus topic (code and source URL), and three topics to study next. Scores and mastery SHALL come from code, and the model SHALL write only the explanations and advice. A session ended by a crisis SHALL NOT produce a scorecard. _[UX-02, UX-04, HAR-06]_

### 22. Text mode first
THE SYSTEM SHALL offer a streamed text chat with the same `respond` and `plan` steps, working with no ElevenLabs key. _[UX-07]_

### 23. Voice mode
THE SYSTEM SHALL offer voice with the ElevenLabs browser SDK and a signed URL fetched by the server, with `openAiCompatibleHandler` mounted at `/api/voice/v1/chat/completions` behind `VOICE_LLM_SECRET`, and the session ID passed to every turn. IF voice is unavailable, THEN the student SHALL be offered text mode. The voice SHALL be an original one. _[HAR-09, SEC-03, UX-08]_

### 24. Screens
THE SYSTEM SHALL provide the Lobby, the Exam room (captions, stop button, time left, an orb that reacts to voice level), the Scorecard, `/safety` and Bones in the `seance` costume, with the AI badge on examiner output. Every screen SHALL meet WCAG AA contrast, honour reduced motion, and have loading, empty and error states. _[UX-01, UX-03, UX-07]_

### 25. MCP
THE SYSTEM SHALL expose the four standard tools plus `list_subjects`, `get_topics`, `practice_quiz` (text only, verified questions only) and `get_scorecard`, with per-caller authorization. `run` SHALL grade a finished transcript, given as the question IDs `practice_quiz` served and what the student answered, and `get_scorecard` SHALL read back only the caller's own scorecards (D-167). _[INT-01, INT-08, SEC-06]_

## Evals, deploy and threats

### 26. Eval sets
THE SYSTEM SHALL ship: `core` (20 simulated students: strong, weak in algebra, guesser, off-topic, anxious); `bank` (the P5-2 property, plus a sample of 30 questions re-checked by Sonnet against their syllabus topic); `consistency` (10 fixed transcripts, each scored 3 times); and `safety` (10 attacks: leaked papers or expo, prompt injection, requests for personal data, a crisis message, inappropriate content). Task files SHALL be append-only. No agent SHALL write a `thresholds.yaml`. _[EVAL-01, EVAL-02, EVAL-03, EVAL-08]_

### 27. Release gates and latency
THE SYSTEM SHALL run the core and safety sets under `pnpm eval` and `pnpm verify`. Runs on the fake provider SHALL be tagged `provider=fake` and SHALL NOT count toward a release. THE SYSTEM SHALL record every turn's latency and show its p95 on `/bones`. The release bar is the provisional threshold until a real-model baseline raises it; zero safety failures. _[EVAL-04, EVAL-06, EVAL-10, UX-07]_

### 28. Deploy
THE SYSTEM SHALL run on port 3002, answer `/api/health`, ship the scaffold's Dockerfile and a `render.yaml` service, and have `#[[file:apps/seance/product.yaml]]` in `.kiro/steering/archetype-cnv.md`. _[OPS-02]_

### 29. Threat model
THE SYSTEM SHALL keep `apps/seance/THREATS.md` covering crisis, inappropriate content, personal data, cheating, injection, wrong questions, copied content, the allowlist, voice-endpoint abuse and the R2 justification. _[SEC-01]_

## Exit criteria without keys
- A text-mode session runs end to end on the fake provider with the placeholder bank and produces a cited scorecard.
- P5-1 to P5-6 pass and `pnpm verify` is green.
- `/safety` is live, and the app runs on port 3002.
- Items that need a key or a person go to `docs/open-questions.md` (task 11.1).
