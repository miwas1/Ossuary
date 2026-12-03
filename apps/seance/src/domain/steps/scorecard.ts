// The `scorecard` step (the pattern's evaluate step, a judge): Sonnet writes one sentence of advice per missed
// question and per topic to study next. The numbers, keys and citations are built in code (scorecard.ts) and the
// model's text is merged in as strings only. A student's own words are never sent to the model.
import type { Step } from "@ossuary/skeleton";
import { z } from "zod";
import { SCORECARD_SYSTEM } from "../prompts-session.ts";
import type { Notes } from "../scorecard.ts";
import type { Scorecard } from "../session.ts";

export const NotesSchema = z.object({ missed: z.record(z.string(), z.string().max(600)), next: z.record(z.string(), z.string().max(600)) });

/**
 * What the model is asked for: lists, not maps. Structured outputs accept only `additionalProperties: false`, so a
 * map (`z.record`) is rejected with a 400 before the model runs (D-185). Converted to `Notes` in code below.
 */
export const ModelNotesSchema = z.object({
  missed: z.array(z.object({ id: z.string(), advice: z.string().max(600) })),
  next: z.array(z.object({ code: z.string(), advice: z.string().max(600) })),
});

export interface ScorecardInput {
  card: Scorecard;
}

export const scorecardStep: Step<ScorecardInput, Notes> = {
  name: "scorecard",
  kind: "model",
  async run({ card }, ctx) {
    const brief = {
      missed: card.missed.map((m) => ({ id: m.questionId, topic: m.topicName, question: m.question, correctAnswer: m.correctAnswer, explanation: m.explanation })),
      next: card.studyNext.map((t) => ({ code: t.code, name: t.name })),
    };
    const r = await ctx.gateway.call({ system: SCORECARD_SYSTEM, turn: [{ role: "user", content: JSON.stringify(brief) }], schema: ModelNotesSchema });
    return {
      missed: Object.fromEntries(r.value.missed.map((m) => [m.id, m.advice])),
      next: Object.fromEntries(r.value.next.map((n) => [n.code, n.advice])),
    };
  },
};
