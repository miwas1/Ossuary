# Séance
Séance (CNV-A0-R2) is a WAEC and JAMB practice examiner. A student practises Mathematics or Biology with the Spectral Examiner, aloud or by typing, and ends with a scorecard that cites the syllabus topic for every question. It is practice only: no accounts, no personal data, nothing shared. Brief: `docs/seance.md`. Spec: `.kiro/specs/05-seance/`.
## Run it
```bash
pnpm install
pnpm --filter seance dev        # http://localhost:3002
pnpm --filter seance test
```
Without a vendor key in the environment, the app runs on the scripted fake model (`provider=fake`), and those results never count toward release. Text mode needs no ElevenLabs key.
## What's here
- `product.yaml`: the code, limits, the provisional release threshold and the Claude-only model block. `routing.yaml`: each step's tier.
- `THREATS.md`: the threat model, including why Séance is R2 and not R3.
- `src/domain/app.ts`: the only code that is this app's own. It is a scaffold until spec 05 groups 2 to 10 are built.
- `skills/seance-style/SKILL.md`: the examiner's know-how.
## Before the first release
- Add `evals/thresholds.yaml` yourself (agents never write it), raise `release.threshold` after the first real-model baseline, and set the latency `max`.
- Fill in `data/helplines.json` with checked local helplines.
