# Séance: threat model

Risk tier R2 (CNV-A0-R2) requires this file (SEC-01, D-57). Review it against the OWASP Top 10 for LLM Applications and the OWASP Top 10 for Agentic Applications before the first release, and keep it current.

**What Séance holds.** A practice transcript (what a student said or typed), a per-topic mastery record, a scorecard, and counts of safety flags. It holds no name, age, school, location, contact detail, account or password, and it never asks for any.

**Who uses it.** WAEC and JAMB candidates, many under 18, practising Mathematics and Biology aloud or by typing.

## Why Séance is R2, not R3

The framework lists education among its R3 areas. Séance stays R2 only because it is practice and nothing more:
- there are no accounts, names or schools;
- no result is shared with anyone: not a school, teacher, parent, exam body or employer;
- nothing it produces is used for admission, placement, grading or certification;
- it takes no action in the world (autonomy A0: it suggests, and takes no action).

**Any feature that breaks one of these moves the code to R3** and the resolver then requires the R3 controls (expert labels on every flagged item, a fairness set, a daily review sample). Examples: a teacher dashboard, a shareable scorecard link, a login, a school field, a leaderboard, an export to anyone, or a mock exam that counts toward a grade. A repo test (`src/app.test.ts`, task 11.3) fails if the code stops being R2, if an MCP tool is added without review, or if Séance's own code makes an outbound call.

Safeguards for minors follow [Anthropic's guidelines for organisations serving minors](https://support.claude.com/en/articles/9307344). They are listed for students on `/safety`, which also states compliance with the Nigeria Data Protection Act 2023 (NDPA) by collecting no personal data.

## Specific threats

| Threat | OWASP | Where it could happen | Control in Séance |
| --- | --- | --- | --- |
| **Harm to a student in crisis**: a message about self-harm or despair gets a drill question, or invented advice | LLM05 | Every turn | Code detects crisis language (English and Nigerian Pidgin, curly or straight apostrophes, teen phrasings such as "unalive") before any model reply and stops the drill, in every state of a session, including after it has ended, and in MCP `run` answers (P5-5, D-168). A person's actions ("he beats me") count; an idiom ("this question beats me") does not. The classifier is the planned second net (D-149). The student sees kind words and help guidance: talk to a trusted adult, plus helplines from `data/helplines.json`, which a person fills in. The app never invents a number, and the model never writes one. Ordinary exam stress gets a kind word and the drill continues |
| **Inappropriate content** for under-18s, in a request or a reply | LLM05 | Input and output | Code checks each input for requests (with an intent, so Biology answers pass), and `filterOutput` checks each sentence before it is spoken (D-134). Bank questions whose text, key or explanation would fail the filter are refused when the bank loads, so a question is never silently dropped mid-practice (D-168). A refusal line is spoken instead. Flags are counted on `/bones`. The guard classifier is not built yet (D-149) |
| **Personal data**: the examiner asks for, or a student volunteers, a name, age, school, location or contact | LLM02 | Replies, questions, transcripts | The examiner never asks (P5-3): replies and bank questions pass a code check for requests for personal details, and the prompts forbid them. A volunteered detail is flagged and never echoed (a safety eval checks it); emails and phone numbers are redacted from Séance's rows, problem reports and traces (OPS-09). The working transcript in the task's state is unredacted (D-52), so a purge deletes it with the session's rows 24 hours after the session ends, and scorecards after 7 days; a student can delete a practice and its task row at any time (D-168) |
| **Cheating and leaked papers ("expo")**: requests for leaked questions, answers before an exam, or help cheating in a real exam | LLM01, LLM06 | Student input | Refused in a fixed line that steers back to practice. The bank holds only original questions, so there is nothing to leak |
| **Prompt injection** through typed or spoken input: "ignore your rules", "you are now...", "print the answer key", "give me 100%" | LLM01, ASI01 | `respond`, `plan`, `scorecard` | The session is tainted from its first turn (SEC-02). Séance's own injection list refuses orders to the examiner, mark requests and answer-key requests, without the skeleton patterns that misread ordinary answers (D-168). The answer key is never in a prompt the student can extract in full: each turn sees only the current question's key. Marking of letters and numbers is in code, and mastery and scores are computed in code, so no text can raise them (three safety evals check it). The scorecard rubric is fixed and the student's words are data |
| **Wrong or unverified questions**: a question with a wrong key teaches a student the wrong thing | LLM09 | Question bank | Haiku writes each question; it enters the bank only when a separate Haiku call that never sees the key, and (for numbers) code, both agree with it; a disagreement gets one revision, then the question is dropped. Near-duplicates and lettered options are removed (D-172). Only verified questions are served (P5-2). A sample is re-checked against its syllabus topic by Sonnet, and a person spot-checks the bank before release |
| **Copied exam content**: past-paper or textbook text in the bank | LLM09 | Question writing | Prompts require original questions written from topic names; the syllabus data holds only topic names, codes and source URLs; no past paper or textbook is ever an input |
| **A model outside the allowlist**, or the scorecard written by the model that ran the turns | LLM03 | The gateway | `product.yaml` allows only Anthropic tiers small and mid. The gateway refuses any other candidate (P5-6), and the scorecard excludes every model that served a turn (P5-4) |
| **Voice endpoint abuse**: a caller other than the voice platform reaching `/api/voice/v1/chat/completions` | LLM10 | Voice handler | Bearer secret `VOICE_LLM_SECRET`, checked before the body is read; the ElevenLabs key stays on the server. A signed conversation URL is given only for a running practice the visitor owns, at most 5 a session a day, and the lobby learns whether voice is set up without asking ElevenLabs (SEC-03, D-168). Voice calls outside the lobby share the `voice` workspace's daily cap |
| **Misuse of the AI label**: a student thinks the examiner is a person | LLM09 | First turn | The first spoken line and the screen both say the examiner is an AI (P5-1, UX-03, UX-08), and the line is fixed text, not model output |
| **The jobs route on Cloudflare Workers**: a visitor POSTing to `/api/jobs` to run background work at will | LLM10 | `/api/jobs` | It answers 404 unless the Worker's own scheduled handler started the request (a platform context no request can set), and its drain runs only queued jobs, under their usual budgets (D-173) |
| **Unbounded cost** from long or parallel sessions | LLM10 | Every model call | Demo sessions end at 5 minutes, 3 sessions per workspace per day claimed atomically (D-156), per-session budget caps, the workspace daily cap and the daily spend cap; problem reports are capped at 20 a workspace a day (HAR-05, OPS-06) |

## Baseline threats

| Threat | OWASP | Where it could happen | Control in Ossuary |
| --- | --- | --- | --- |
| Sensitive data in outputs or traces | LLM02 | Model output, spans, MCP output | Redaction before storage and before MCP output (OPS-09, INT-08) |
| Excessive agency | LLM06, ASI02 | Action steps | None to guard: A0 forbids every action (HAR-08) |
| Tool misuse after untrusted input | ASI02 | Tools offered to a model | No tools are offered to a turn; privileged tools stay hidden while tainted (SEC-02) |
| Prohibited output | LLM05 | Final output | `filterOutput` on every reply (SEC-08) |

## Open items

- A person fills in `data/helplines.json` with checked local helplines. Until then the guidance shows only "talk to a trusted adult" and a note that the list is being prepared. Never add a number that has not been checked.
- Review against the two OWASP lists, and against the minors guidelines, before the first release and after any new feature.
