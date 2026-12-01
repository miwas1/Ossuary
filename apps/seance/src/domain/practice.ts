// Opening a practice and writing its scorecard, shared by the routes (api.ts) and the eval simulator
// (evals/graders/seance.ts), so an eval drives exactly the code a student does. I/O.
import { audit, createSession, JudgeConflictError, runEvaluate, type AppDefinition, type DbHandle, type Gateway, type Pattern } from "@ossuary/skeleton";
import { QuestionBankError, servesPlaceholders } from "./bank.ts";
import { fallbackMove } from "./choose.ts";
import { deps } from "./deps.ts";
import { buildScorecard, mergeNotes } from "./scorecard.ts";
import type { Exam, Subject } from "./schemas.ts";
import type { Scorecard } from "./session.ts";
import { DEMO_SESSION_MS } from "./steps/respond.ts";
import { NotesSchema, type ScorecardInput } from "./steps/scorecard.ts";
import { createSessionRow, listAttempts, saveScorecard, turnModels, type SessionRow } from "./store/index.ts";
import { syllabi, syllabusFor } from "./syllabus.ts";

type Bones = Pick<DbHandle, "execute">;

/** A request the student can fix (an unknown exam, subject or topic). Its message is safe to show. */
export class PracticeRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PracticeRequestError";
  }
}

export interface PracticeChoice {
  exam: Exam;
  subject: Subject;
  topics: readonly string[] | "surprise";
  mode: "text" | "voice";
}

/** Check a choice against the syllabus and the bank, and pick the first question in code. Touches nothing. */
export async function choosePractice(c: PracticeChoice): Promise<{ topics: string[]; firstQuestionId: string }> {
  const bank = (await deps()).bank();
  const syllabus = syllabusFor(syllabi(), c.exam, c.subject);
  if (!syllabus) throw new PracticeRequestError("that exam and subject aren't available");
  const withQuestions = new Set(bank.topicsWithQuestions(c.exam, c.subject));
  const topics = c.topics === "surprise" ? syllabus.topics.map((t) => t.code).filter((t) => withQuestions.has(t)) : [...new Set(c.topics)];
  const known = new Set(syllabus.topics.map((t) => t.code));
  if (topics.some((t) => !known.has(t))) throw new PracticeRequestError("one of those topics isn't in this syllabus");
  if (topics.length === 0 || topics.some((t) => !withQuestions.has(t))) throw new QuestionBankError("there are no verified questions for those topics yet", topics.find((t) => !withQuestions.has(t)));
  const first = fallbackMove(bank, {}, [], topics);
  if (!first) throw new QuestionBankError("there are no verified questions for those topics yet", topics[0]);
  return { topics, firstQuestionId: first.questionId };
}

/** Open a practice: the skeleton's session task, Séance's session row with its first question, and an audit event. */
export async function openPractice(
  app: AppDefinition<Pattern>,
  o: { bones: Bones; gateway: Gateway; workspaceId: string; choice: PracticeChoice; chosen: { topics: string[]; firstQuestionId: string } },
): Promise<{ taskId: string; deadline: Date | null; placeholder: boolean }> {
  const d = await deps();
  const db = await d.db();
  const { taskId } = await createSession(app, { db: o.bones, gateway: o.gateway, workspaceId: o.workspaceId });
  const deadline = d.demo ? new Date(d.now().getTime() + DEMO_SESSION_MS) : null;
  // The placeholder notice follows the questions this session serves, not the provider mode.
  const placeholder = servesPlaceholders(d.bank(), { topics: o.chosen.topics });
  await createSessionRow(db, { taskId, workspaceId: o.workspaceId, exam: o.choice.exam, subject: o.choice.subject, topics: o.chosen.topics, mode: o.choice.mode, currentQuestionId: o.chosen.firstQuestionId, demo: d.demo, placeholder, deadlineAt: deadline });
  await audit(o.bones, { actor: `agent:${app.id}`, onBehalfOf: `workspace:${o.workspaceId}`, event: "session.start", taskId, workspaceId: o.workspaceId, detail: { exam: o.choice.exam, subject: o.choice.subject, mode: o.choice.mode } });
  return { taskId, deadline, placeholder };
}

export type ScorecardOutcome = { ready: true; card: Scorecard; writtenBy: string[] } | { ready: false; card: Scorecard; conflict: boolean; error: unknown };

/**
 * The scorecard of a finished session: numbers, keys and citations from code, then advice from the judge on a model
 * that served none of the session's turns (P5-4). When the advice can't be written the numbers still come back.
 */
export async function writeScorecard(app: AppDefinition<Pattern>, o: { bones: Bones; gateway: Gateway; session: SessionRow }): Promise<ScorecardOutcome> {
  const d = await deps();
  const db = await d.db();
  const s = o.session;
  const bank = d.bank();
  const attempts = await listAttempts(db, s.taskId);
  const card = buildScorecard({ attempts, question: (qid) => bank.get(qid), syllabi: syllabi(), mastery: s.mastery, topics: s.topics, placeholder: s.placeholder });
  const exclude = await turnModels(db, s.taskId);
  try {
    const out = await runEvaluate<ScorecardInput, unknown>(app, { db: o.bones, gateway: o.gateway, taskId: s.taskId, input: { card }, exclude });
    const merged = mergeNotes(card, NotesSchema.parse(out.output));
    await saveScorecard(db, { taskId: s.taskId, workspaceId: s.workspaceId, body: merged, writtenBy: out.served, turnModels: exclude });
    return { ready: true, card: merged, writtenBy: out.served };
  } catch (err) {
    return { ready: false, card, conflict: err instanceof JudgeConflictError, error: err };
  }
}
