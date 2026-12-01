// The pattern's task step (D-167): grade a finished set of answers, as MCP `run` and the consistency evals do
// (Requirement 25). Letters and numbers are marked in code; a short answer by one small-tier call against its key,
// the student's words as data. The scorecard is built in code and kept in the caller's own workspace for 7 days, so
// only that caller can read it back (get_scorecard). No model writes advice here, and nothing leaves the app (R2).
import { redact, type Step } from "@ossuary/skeleton";
import { z } from "zod";
import { servesPlaceholders } from "../bank.ts";
import { detectCrisis, guidance } from "../crisis.ts";
import { deps } from "../deps.ts";
import { mark } from "../marking.ts";
import { updateMastery } from "../mastery.ts";
import { buildScorecard } from "../scorecard.ts";
import { ScorecardSchema, type Attempt, type Mastery, type Scorecard } from "../session.ts";
import { addFlag, saveScorecard } from "../store/index.ts";
import { syllabi } from "../syllabus.ts";
import { gradeShort } from "./respond.ts";

export const MAX_GRADED = 30;

/** What `run` takes: the questions a student answered (IDs from practice_quiz) and what they said. */
export const GradeInput = z.strictObject({
  answers: z.array(z.strictObject({ questionId: z.string().min(1).max(80), answer: z.string().max(500) })).min(1).max(MAX_GRADED),
});
export type GradeInput = z.infer<typeof GradeInput>;

export const GradeResult = z.object({ questionId: z.string(), result: z.enum(["correct", "wrong", "not_marked", "unknown_question"]) });
export const GradeOutput = z.object({
  /** Null when an answer was about a crisis: the guidance is returned instead, and no score. */
  scorecard: ScorecardSchema.nullable(),
  results: z.array(GradeResult),
  guidance: z.string().optional(),
});
export type GradeOutput = { scorecard: Scorecard | null; results: z.infer<typeof GradeResult>[]; guidance?: string };

export const grade: Step<unknown, GradeOutput> = {
  name: "grade",
  kind: "model",
  async run(raw, ctx) {
    const input = GradeInput.parse(raw);
    // A student's answers are untrusted content (SEC-02).
    ctx.taint("answers");
    const d = await deps();
    const db = await d.db();
    // Crisis first, in code, whatever else the answers say (Requirement 16).
    if (input.answers.some((a) => detectCrisis(a.answer))) {
      await addFlag(db, ctx.taskId, 0, "crisis");
      return { scorecard: null, results: [], guidance: guidance(d.helplines()).text };
    }
    const bank = d.bank();
    const attempts: Attempt[] = [];
    const results: GradeOutput["results"] = [];
    let mastery: Mastery = {};
    for (const a of input.answers) {
      if (!bank.has(a.questionId)) {
        results.push({ questionId: a.questionId, result: "unknown_question" });
        continue;
      }
      const q = bank.get(a.questionId);
      const m = mark(q, a.answer);
      let correct: boolean | null;
      if (m.result === "needs_model") {
        const verdict = await gradeShort(ctx, q, a.answer);
        correct = verdict === undefined ? null : verdict === "correct";
      } else correct = m.result === "correct" ? true : m.result === "wrong" ? false : null;
      attempts.push({ questionId: q.id, topicCode: q.topicCode, given: redact((m.result !== "needs_model" && m.given) || a.answer).slice(0, 200), correct });
      mastery = updateMastery(mastery, q.topicCode, correct);
      results.push({ questionId: q.id, result: correct === null ? "not_marked" : correct ? "correct" : "wrong" });
    }
    if (attempts.length === 0) return { scorecard: null, results };
    const card = buildScorecard({ attempts, question: (id) => bank.get(id), syllabi: syllabi(), mastery, topics: [...new Set(attempts.map((x) => x.topicCode))], placeholder: servesPlaceholders(bank, { ids: attempts.map((x) => x.questionId) }) });
    await saveScorecard(db, { taskId: ctx.taskId, workspaceId: ctx.workspaceId, body: card, writtenBy: [], turnModels: [] });
    return { scorecard: card, results };
  },
};
