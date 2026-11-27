// Session shapes: the mastery record, a move, an attempt and the scorecard. Pure: no I/O.
import { z } from "zod";

/** Per-topic attempts and correct answers. The model never writes this: only `updateMastery` does. */
export const MasterySchema = z.record(z.string(), z.object({ attempts: z.number().int().min(0), correct: z.number().int().min(0) }));
export type Mastery = z.infer<typeof MasterySchema>;

/** What `plan` returns: which verified question to ask next, and a short hint for how to approach it. */
export const MoveSchema = z.object({ questionId: z.string().max(80), hint: z.string().max(300).optional() });
export type Move = z.infer<typeof MoveSchema>;

export interface Attempt {
  questionId: string;
  topicCode: string;
  /** What the student said, already redacted. */
  given: string;
  /** null: not marked (unreadable, or the grader failed). Never counted correct. */
  correct: boolean | null;
}

const Cited = z.object({ code: z.string(), name: z.string(), sourceUrl: z.string() });

export const ScorecardSchema = z.object({
  answered: z.number().int().min(0),
  correct: z.number().int().min(0),
  unmarked: z.number().int().min(0),
  topics: z.array(Cited.extend({ attempts: z.number().int(), correct: z.number().int(), percent: z.number().int().min(0).max(100) })),
  missed: z.array(
    Cited.extend({
      questionId: z.string(),
      topicCode: z.string(),
      topicName: z.string(),
      question: z.string(),
      yourAnswer: z.string(),
      correctAnswer: z.string(),
      explanation: z.string(),
      /** Written by the scorecard model: a sentence of advice. Optional: the card is complete without it. */
      note: z.string().optional(),
    }),
  ),
  studyNext: z.array(Cited.extend({ why: z.string().optional() })).max(3),
  /** Placeholder questions were used (provider=fake): the screen says so. */
  placeholder: z.boolean(),
  /** Set by the scorecard step: an explanation or advice line was written by a model. */
  advice: z.boolean(),
});
export type Scorecard = z.infer<typeof ScorecardSchema>;
