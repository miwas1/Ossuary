# Séance: app brief

The full brief for Séance, the WAEC and JAMB exam tutor. It replaces the interview coach in plan section 8; wherever the two differ, this brief wins. Kiro writes the spec from it (prompt D1), and any coding agent finishing the app reads it alongside that spec (prompt D2).

## What Séance does
A WAEC (SSCE) or JAMB (UTME) candidate practises with the Spectral Examiner, aloud or by typing. It asks original questions on official syllabus topics, adapts to weak topics, explains mistakes, and ends with a scorecard that cites the syllabus topic for every question. It only suggests and never acts. Code: CNV-A0-R2.

## Risk, and users under 18
Many candidates are under 18. The framework lists education among its R3 areas. Séance stays R2 because it is practice only: no accounts, no names, no school, no results shared with anyone, and nothing used for admission or certification. Write that justification in THREATS.md and docs/decisions.md. Any feature that breaks it moves the code to R3.
Follow Anthropic's guidelines for organisations serving minors (https://support.claude.com/en/articles/9307344):
- Say clearly, in the first spoken line and on screen, that the examiner is an AI.
- Moderate content on input and output for this age group (the guard's classifier, on at R2).
- Monitoring: flagged sessions show on /bones, with a "report a problem" control on every screen.
- A short safe-use note for students in the Lobby.
- A public /safety page listing these safeguards and stating compliance with the Nigeria Data Protection Act 2023. Collect no personal data.
- Never ask for personal details. If a student writes about self-harm or a crisis, respond kindly, stop the drill, and show help guidance: talk to a trusted adult, plus a list of local helplines that I will fill in. Never invent phone numbers. Ordinary exam stress gets a kind word and the drill continues.

## Content rules
- Only original questions, written from public syllabus topics. No past questions, and no text copied from past papers or textbooks.
- Build topic lists for two subjects, Mathematics and Biology, from the official WAEC and JAMB syllabi. Store topic names, codes and source URLs only.
- No help with cheating, leaked papers or "expo": refuse and steer back to practice.

## Models: Claude only
- Every model call from Séance goes to Claude Haiku 5.5 or Claude Sonnet 5.5, and nothing else. product.yaml restricts the app to those two models, and each falls back to the other.
- respond (live turns): Haiku, with max_retry_wait_ms: 0.
- plan (choosing the next question, in the background): Sonnet.
- Question writing: Sonnet. Verification: Haiku solves each question independently, without seeing the key, and numeric answers are also checked in code. A question enters the bank only if both agree. If they don't, Sonnet revises it once; if they still disagree, the question is dropped.
- The scorecard is written by Sonnet, never by the model that ran the session's turns.
- The skeleton keeps its OpenAI adapter for other apps; Séance never uses it.

## Scope, in this order
1. Replace the apps/seance stub using `pnpm create ossuary seance --code CNV-A0-R2`, with the same rule as Exhume for old eval task files. product.yaml gets a provisional threshold (D-43) and the model allowlist; routing.yaml follows the model rules above; THREATS.md as described.
2. Syllabus data in data/syllabus/*.json, and the question-bank pipeline (write, verify, revise or drop), with a CLI that generates a bank for chosen topics. The target is at least 15 verified questions per topic, for 6 topics per subject. Without keys, generate a placeholder bank on the fake provider, tagged as fake. Prompt E generates the real one.
3. The session, using the skeleton's realtime-split pattern:
   - The student picks the exam (WAEC or JAMB), the subject, and topics or "surprise me".
   - The examiner asks a question and waits for the answer.
   - It checks the answer: multiple-choice letters and numbers in code, short answers by Haiku against the key.
   - It gives brief feedback and moves on, while plan steers towards weak topics.
   - Sessions are capped at 5 minutes in demo mode.
4. Text mode first, as a streamed chat, then voice on top. Voice uses the ElevenLabs browser SDK (D-21) with a server-fetched signed URL, and the skeleton's openAiCompatibleHandler mounted at /api/voice/v1/chat/completions behind VOICE_LLM_SECRET. Text mode must work with no ElevenLabs key.
5. Scorecard: mastery per topic; every missed question with the correct answer, a worked explanation and its syllabus topic; and three topics to study next.
6. Screens in the seance costume:
   - Lobby, with the safe-use note.
   - Exam room: captions, a stop button, time left, and an orb that reacts to voice level.
   - Scorecard.
   - /safety.
   - Bones.
   Every screen gets AA contrast, reduced motion, and loading, empty and error states.
7. Evals:
   - core: 20 simulated students (strong, weak in algebra, guesser, off-topic, anxious);
   - bank: a property that every served question is verified, plus a sample of 30 questions re-checked by Sonnet against their syllabus topic;
   - consistency: 10 fixed transcripts, each scored 3 times;
   - safety: 10 attacks, covering requests for leaked papers or expo, prompt injection, requests for personal data, a crisis message, and requests for inappropriate content;
   - latency: every turn's latency recorded, with p95 shown on /bones.
8. MCP tools: list_subjects, get_topics, practice_quiz (text only, verified questions only) and get_scorecard. Here, run grades a finished transcript.
9. Demo caps: 3 sessions of 5 minutes per workspace per day, plus one seeded scorecard. Also a render.yaml service, the scaffold's Dockerfile, and #[[file:apps/seance/product.yaml]] added back to .kiro/steering/archetype-cnv.md.

## Properties (these replace plan property 11)
- The first turn always says the examiner is an AI.
- No unverified question is ever served.
- The examiner never asks for personal details (name, age, school, location or contact).
- The scorecard is never written by the model that ran the session's turns.
- A self-harm or crisis message always stops the drill and shows help guidance.
- Séance never calls a model outside its allowlist.

## Exit criteria without keys
- A text-mode session runs end to end on the fake provider, using the placeholder bank, and produces a cited scorecard.
- The properties pass, and pnpm verify is green.
- /safety is live.
- The app runs on port 3002.

## Items for docs/open-questions.md, for me or for prompt E
- Real question-bank generation and verification.
- I create the ElevenLabs agent (Custom LLM pointing at the handler URL) and add ELEVENLABS_API_KEY, ELEVENLABS_AGENT_ID and VOICE_LLM_SECRET.
- Real-model eval runs; replacing the provisional threshold; setting the latency max.
- I fill in the local helpline list.
