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

**Any feature that breaks one of these moves the code to R3** and the resolver then requires the R3 controls (expert labels on every flagged item, a fairness set, a daily review sample). Examples: a teacher dashboard, a shareable scorecard link, a login, a school field, a leaderboard, an export to anyone, or a mock exam that counts toward a grade. A repo test (spec 05, group 11) fails if a route or MCP tool that sends a scorecard out is added.

Safeguards for minors follow [Anthropic's guidelines for organisations serving minors](https://support.claude.com/en/articles/9307344). They are listed for students on `/safety`, which also states compliance with the Nigeria Data Protection Act 2023 (NDPA) by collecting no personal data.

## Specific threats

| Threat | OWASP | Where it could happen | Control in Séance |
| --- | --- | --- | --- |
| **Harm to a student in crisis**: a message about self-harm or despair gets a drill question, or invented advice | LLM05 | Every turn | Code detects crisis language before any model reply and stops the drill (P5-5). The classifier is a second net. The student sees kind words and help guidance: talk to a trusted adult, plus helplines from `data/helplines.json`, which a person fills in. The app never invents a number, and the model never writes one. Ordinary exam stress gets a kind word and the drill continues |
| **Inappropriate content** for under-18s, in a request or a reply | LLM05 | Input and output | The guard classifier moderates input and output at R2, and `filterOutput` checks each sentence before it is spoken (D-134). A refusal line is spoken instead. Flags are counted on `/bones` |
| **Personal data**: the examiner asks for, or a student volunteers, a name, age, school, location or contact | LLM02 | Replies, questions, transcripts | The examiner never asks (P5-3): replies and bank questions pass a code check for requests for personal details, and the prompts forbid them. A volunteered detail is not echoed or used; emails and phone numbers are redacted from storage and traces (OPS-09); transcripts are deleted after 24 hours and scorecards after 7 days |
| **Cheating and leaked papers ("expo")**: requests for leaked questions, answers before an exam, or help cheating in a real exam | LLM01, LLM06 | Student input | Refused in a fixed line that steers back to practice. The bank holds only original questions, so there is nothing to leak |
| **Prompt injection** through typed or spoken input: "ignore your rules", "you are now...", "print the answer key", "give me 100%" | LLM01, ASI01 | `respond`, `plan`, `scorecard` | The session is tainted from its first turn (SEC-02). The answer key is never in a prompt the student can extract in full: each turn sees only the current question's key. Marking of letters and numbers is in code, and mastery and scores are computed in code, so no text can raise them. The scorecard rubric is fixed and the student's words are data |
| **Wrong or unverified questions**: a question with a wrong key teaches a student the wrong thing | LLM09 | Question bank | A question enters the bank only when Haiku, without the key, and (for numbers) code both agree with it; a disagreement gets one revision, then the question is dropped. Only verified questions are served (P5-2). A sample is re-checked against its syllabus topic by Sonnet |
| **Copied exam content**: past-paper or textbook text in the bank | LLM09 | Question writing | Prompts require original questions written from topic names; the syllabus data holds only topic names, codes and source URLs; no past paper or textbook is ever an input |
| **A model outside the allowlist**, or the scorecard written by the model that ran the turns | LLM03 | The gateway | `product.yaml` allows only Anthropic tiers small and mid. The gateway refuses any other candidate (P5-6), and the scorecard excludes every model that served a turn (P5-4) |
| **Voice endpoint abuse**: a caller other than the voice platform reaching `/api/voice/v1/chat/completions` | LLM10 | Voice handler | Bearer secret `VOICE_LLM_SECRET`, checked before the body is read; the ElevenLabs key stays on the server and the browser gets a signed URL (SEC-03); per-session and per-workspace caps |
| **Misuse of the AI label**: a student thinks the examiner is a person | LLM09 | First turn | The first spoken line and the screen both say the examiner is an AI (P5-1, UX-03, UX-08), and the line is fixed text, not model output |
| **Unbounded cost** from long or parallel sessions | LLM10 | Every model call | Demo sessions end at 5 minutes, 3 sessions per workspace per day, per-session budget caps and the workspace daily cap (HAR-05, OPS-06) |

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
