---
inclusion: fileMatch
fileMatchPattern: ["apps/seance/**"]
---
# CNV archetype (Séance)

- Pattern: `realtimeSplit` (HAR-09). `respond` answers inside the voice turn on the small tier and streams. `plan` runs in the background after each turn on the mid tier and writes the next move to task state. The student never waits on `plan`.
- `evaluate` writes the scorecard after the session on a different model from the examiner's turns (HAR-02). The optional `task` step grades a finished set of answers for MCP `run` and evals (D-167).
- Latency budget: p95 from the end of the student's answer to the first words, recorded per turn as `latency_ms` and shown on `/bones`; the target is taken from the Phase 0 spike and recorded in `evals/thresholds.yaml` as a `{ max }` entry by a person.
- Disclosure: the examiner's first spoken line and the screen say it is an AI (UX-03, UX-08).
- Interruption: when the student speaks over the examiner, it stops and listens, and a question the student didn't hear in full is asked again, not marked (UX-08, D-168).
- Many users are under 18. Never ask for a name, age, school, location or contact, or about religion, ethnicity, marital or pregnancy status, or disability. A crisis message stops the drill in every state and shows help guidance; helpline numbers come only from `data/helplines.json`.
- Practice only: scores never go to anyone, not a school, teacher, parent, exam body or employer. Sharing them would make the code R3 (D-144).
- Every model call, including the voice turn, goes through the gateway's OpenAI-compatible handler.

#[[file:apps/seance/product.yaml]]
