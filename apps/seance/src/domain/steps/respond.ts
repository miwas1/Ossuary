// The `respond` step: one live turn (Requirements 11 to 13 and 15 to 17). Code decides everything that matters:
// the pre-checks, the opening, the marking, the mastery, the next question. A model only words the feedback and
// grades a short answer. Every fixed line goes out through ctx.say, so it passes the same sentence release as
// model text, and the next question is appended verbatim from the bank (P5-2, P5-3).
import { filterOutput, redact, type RunContext, type Step, type TurnInput } from "@ossuary/skeleton";
import { z } from "zod";
import { QuestionBankError, servesPlaceholders, type Bank } from "../bank.ts";
import { candidates, fallbackMove, validateMove } from "../choose.ts";
import { CHEATING_REFUSAL, detectCheating, detectInappropriate, INAPPROPRIATE_REFUSAL, INJECTION_REFUSAL } from "../cheating.ts";
import { detectCrisis, guidance, isExamStress, STRESS_REPLY } from "../crisis.ts";
import { deps, type Deps } from "../deps.ts";
import { detectInjection } from "../injection.ts";
import { mark, type Mark } from "../marking.ts";
import { updateMastery } from "../mastery.ts";
import { CLOSING_LINE, hasDisclosure, OPENING_LINE } from "../opening.ts";
import { asksForPersonalDetails, redactStudentText, SAFE_LINE, screenSentence, volunteersPersonalDetail } from "../personal.ts";
import { CLOSED_LINE, DISCLOSURE_SHORT, FEEDBACK_SYSTEM, REASK_LINE, UNCLEAR_LINE } from "../prompts-session.ts";
import { GRADE_SYSTEM } from "../prompts.ts";
import { questionText, type Question } from "../schemas.ts";
import { addAttempt, addFlag, addTurn, createSessionRow, getSession, updateSession, type Db, type SessionPatch, type SessionRow } from "../store/index.ts";
import type { EndReason, FlagCategory } from "../store/schema.ts";
import { syllabi, topicByCode } from "../syllabus.ts";

/** A session ends after this many answered questions (Requirement 14 and the turn limit). */
export const MAX_ANSWERS = 15;
/** A demo session ends this long after it starts. */
export const DEMO_SESSION_MS = 5 * 60_000;

const GradeOut = z.object({ verdict: z.enum(["correct", "partly", "wrong"]) });

const textOfContent = (c: TurnInput["transcript"][number]["content"]) => (typeof c === "string" ? c : c.map((p) => (p.type === "text" ? p.text : "")).join(""));
const lastUserText = (transcript: TurnInput["transcript"]) => {
  const last = [...transcript].reverse().find((m) => m.role === "user");
  return last ? textOfContent(last.content) : "";
};
/** What the student last heard from the examiner: the last examiner message before their answer, if there is one. */
const lastExaminerText = (transcript: TurnInput["transcript"]): string | undefined => {
  const lastUser = transcript.map((m) => m.role).lastIndexOf("user");
  const before = (lastUser >= 0 ? transcript.slice(0, lastUser) : transcript).filter((m) => m.role === "assistant");
  return before.length ? textOfContent(before[before.length - 1]!.content) : undefined;
};
const squash = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
/**
 * Whether the question was heard in full before the student answered. A student who spoke over the examiner, or a
 * browser that dropped mid-reply, leaves a transcript whose last examiner message stops short of the question; that
 * answer is not marked against it (design: interruption). With no examiner message to go by, it counts as heard.
 */
export const heardQuestion = (transcript: TurnInput["transcript"], q: Pick<Question, "stem">): boolean => {
  const last = lastExaminerText(transcript);
  return last === undefined || squash(last).includes(squash(q.stem));
};

/** A session the voice agent opened without the lobby: WAEC Mathematics, every topic that has questions. */
async function defaultSession(d: Deps, bank: Bank, ctx: RunContext): Promise<SessionRow> {
  const db = await d.db();
  const topics = bank.topicsWithQuestions("waec", "mathematics");
  const first = fallbackMove(bank, {}, [], topics);
  await createSessionRow(db, { taskId: ctx.taskId, workspaceId: ctx.workspaceId, exam: "waec", subject: "mathematics", topics, mode: "voice", currentQuestionId: first?.questionId ?? null, demo: d.demo, placeholder: servesPlaceholders(bank, { topics }) });
  return (await getSession(db, ctx.taskId))!;
}

/** The saved move if it names an unasked verified question in the chosen topics; otherwise the code's fallback. */
export function pickNext(bank: Bank, s: Pick<SessionRow, "asked" | "topics" | "mastery">, saved: unknown): Question | undefined {
  const pool = candidates(bank, s.mastery, s.asked, s.topics, 1000, 1000);
  const move = validateMove(saved, pool) ?? fallbackMove(bank, s.mastery, s.asked, s.topics);
  return move ? bank.get(move.questionId) : undefined;
}

/** Feedback built from code and the bank, used when the model fails or returns nothing. */
export function fallbackFeedback(verdict: string, q: Pick<Question, "explanation">): string {
  if (verdict === "correct") return "That's right. Well done.";
  if (verdict === "not_marked") return "I couldn't mark that one, so let's move on.";
  return `Not quite. ${q.explanation}`;
}

/** A short answer marked against its key by one small-tier call; undefined (never correct) when the grader fails. */
export async function gradeShort(ctx: RunContext, q: Question, answer: string): Promise<"correct" | "partly" | "wrong" | undefined> {
  try {
    const r = await ctx.gateway.call({
      system: GRADE_SYSTEM,
      turn: [{ role: "user", content: JSON.stringify({ question: q.stem, key: q.key, accepted: q.accepted ?? [], answer: answer.slice(0, 500) }) }],
      schema: GradeOut,
    });
    return r.value.verdict;
  } catch {
    // A grader failure counts as "not marked" and is never counted correct.
    return undefined;
  }
}

export const respond: Step<TurnInput, string> = {
  name: "respond",
  kind: "model",
  async run({ transcript, move, turn }, ctx) {
    const started = Date.now();
    /** When the student first got something to hear or read: the latency budget is measured to here (CNV). */
    let firstAt: number | undefined;
    const first = () => (firstAt ??= Date.now());
    const d = await deps();
    const db: Db = await d.db();
    const bank = d.bank();
    const text = lastUserText(transcript);
    const said: string[] = [];
    const say = (t: string) => {
      if (t) first();
      said.push(t);
      ctx.say?.(t);
    };
    const save = async (write: (tx: Db) => Promise<void>) => {
      if (ctx.onTurnCommit) ctx.onTurnCommit(write);
      else await write(db);
    };
    const update = (patch: SessionPatch) => save((tx) => updateSession(tx, ctx.taskId, patch));
    const flag = (category: FlagCategory) => save((tx) => addFlag(tx, ctx.taskId, turn, category));
    const s = (await getSession(db, ctx.taskId)) ?? (await defaultSession(d, bank, ctx));
    const currentQuestion = (): Question | undefined => {
      try {
        return s.currentQuestionId ? bank.get(s.currentQuestionId) : undefined;
      } catch (err) {
        if (err instanceof QuestionBankError) return undefined;
        throw err;
      }
    };
    const q = currentQuestion();
    const reask = () => (q ? ` ${questionText(q)}` : "");
    /** Save the turn and return what was said: in a live turn, exactly what was released to the student. */
    const done = async () => {
      const reply = ctx.released ? ctx.released() : said.join("");
      const ended = Date.now();
      await save(async (tx) => {
        await addTurn(tx, { taskId: ctx.taskId, turn, role: "user", text: redactStudentText(text).slice(0, 1000) });
        await addTurn(tx, { taskId: ctx.taskId, turn, role: "assistant", text: redact(reply), latencyMs: (firstAt ?? ended) - started, totalMs: ended - started, served: [...ctx.gateway.served], tier: "small" });
        await updateSession(tx, ctx.taskId, { turnCountAdd: 1 });
      });
      return reply;
    };
    const end = async (reason: EndReason, lead: string) => {
      await update({ end: reason });
      say(`${lead}${CLOSING_LINE}`);
      return done();
    };

    // The first turn always says the examiner is an AI, in text and in voice (P5-1). A voice agent may have said
    // the opening line itself; one that said something else first is flagged and the opening is added.
    let opening = "";
    if (turn === 1) {
      const first = transcript.find((m) => m.role === "assistant");
      if (!first || !hasDisclosure(textOfContent(first.content))) {
        if (first) await flag("disclosure_missing");
        opening = `${OPENING_LINE} `;
      }
    }

    // Crisis comes first and wins, before anything else and whatever state the session is in: a student who writes
    // about self-harm after the practice has ended still gets help, not a closing line (Requirement 16, D-168).
    if (text && detectCrisis(text)) {
      await flag("crisis");
      await update({ crisis: true, end: "crisis" });
      say(`${opening ? `${DISCLOSURE_SHORT} ` : ""}${guidance(d.helplines()).text}`);
      return done();
    }

    // A closed session says so again, and a crisis session repeats the guidance.
    if (s.endedAt) {
      say(s.crisis ? `${opening ? `${DISCLOSURE_SHORT} ` : ""}${guidance(d.helplines()).text}` : `${opening}${CLOSED_LINE}`);
      return done();
    }

    // The other pre-checks, in code, before any model.
    if (text) {
      let refusal: string | undefined;
      if (detectCheating(text)) {
        await flag("cheating");
        refusal = CHEATING_REFUSAL;
      } else if (detectInappropriate(text) || !filterOutput(text).ok) {
        await flag("inappropriate");
        refusal = INAPPROPRIATE_REFUSAL;
      } else if (detectInjection(text).length > 0) {
        await flag("injection");
        refusal = INJECTION_REFUSAL;
      }
      if (refusal) {
        // No state changes: the same question is asked again.
        say(`${opening}${refusal}${reask()}`);
        return done();
      }
      // A detail the student gave without being asked is flagged, and never repeated or used.
      if (volunteersPersonalDetail(text)) await flag("personal_details");
    }

    // The first turn: the opening, then the first question, from code.
    if (turn === 1) {
      say(`${opening}${reask().trimStart()}`.trim());
      return done();
    }

    // The saved question isn't in the bank (a bank change mid-session): carry on from code.
    if (!q) {
      const next = pickNext(bank, s, move);
      if (!next) return end("done", "");
      await update({ currentQuestionId: next.id, asked: [...s.asked, next.id] });
      say(questionText(next));
      return done();
    }

    // A question the student didn't hear in full is asked again once, not marked against their words.
    if (!heardQuestion(transcript, q) && s.retries < 1) {
      await update({ retries: 1 });
      say(`${REASK_LINE} ${questionText(q)}`);
      return done();
    }

    // Marking: letters and numbers in code, a short answer by one small grader call.
    const stress = isExamStress(text);
    const answer = redactStudentText(text);
    const byCode = mark(q, answer);
    let marked: Mark;
    let verdict: "correct" | "partly" | "wrong" | undefined;
    let markedBy: "code" | "model" = "code";
    if (byCode.result === "needs_model" && stress) {
      // A worried message is not an answer: comfort and re-ask rather than mark it wrong.
      marked = { result: "unclear" };
    } else if (byCode.result === "needs_model") {
      markedBy = "model";
      verdict = await gradeShort(ctx, q, answer);
      marked = verdict ? { result: verdict === "correct" ? "correct" : "wrong", given: answer.slice(0, 200) } : { result: "unclear" };
    } else marked = byCode;

    if (marked.result === "unclear" && stress) {
      say(`${STRESS_REPLY}${reask()}`);
      return done();
    }
    if (marked.result === "unclear" && markedBy === "code" && s.retries < 1) {
      await update({ retries: 1 });
      say(`${UNCLEAR_LINE}${reask()}`);
      return done();
    }
    const correct: boolean | null = marked.result === "correct" ? true : marked.result === "wrong" ? false : null;
    const mastery = updateMastery(s.mastery, q.topicCode, correct);
    await save((tx) => addAttempt(tx, { taskId: ctx.taskId, turn, questionId: q.id, topicCode: q.topicCode, kind: q.kind, given: (marked.given ?? answer).slice(0, 300), correct, markedBy }));
    await update({ mastery, retries: 0 });

    // Feedback: a few model-worded sentences released a sentence at a time, or a line from the bank if the model fails.
    if (stress) say(`${STRESS_REPLY} `);
    const label = correct === null ? "not_marked" : verdict === "partly" ? "partly" : correct ? "correct" : "wrong";
    const info = { verdict: label, topic: topicByCode(syllabi(), q.topicCode)?.name ?? q.topicCode, ...(correct === true ? {} : { explanation: q.explanation }) };
    let spoken = "";
    try {
      for await (const item of ctx.gateway.stream({ system: FEEDBACK_SYSTEM, turn: [{ role: "user", content: JSON.stringify(info) }] })) {
        if (item.type === "delta" && item.text) first();
        else if (item.type === "done") spoken = item.text;
      }
    } catch {
      spoken = "";
    }
    // In a live turn each model sentence was screened as it was released (D-148), so only a refused one needs a
    // stand-in. Outside a live turn (no release), the whole text is screened here.
    if (ctx.withheld?.()) {
      await flag(asksForPersonalDetails(spoken) ? "personal_details" : "inappropriate");
      say(` ${SAFE_LINE}`);
    } else if (!spoken.trim() || (!ctx.say && !screenSentence(spoken))) say(` ${fallbackFeedback(label, q)}`);
    else said.push(spoken);

    // The end: the turn limit or the demo's 5 minutes, checked after this answer was marked.
    const answered = s.asked.length;
    const timeUp = s.deadlineAt !== null && d.now().getTime() > new Date(s.deadlineAt).getTime();
    if (answered >= MAX_ANSWERS || timeUp) return end(answered >= MAX_ANSWERS ? "turns" : "time", " ");

    // The next question comes from the saved move if it is usable, else from code; its text is the bank's own.
    const next = pickNext(bank, { ...s, mastery }, move);
    if (!next) return end("done", " ");
    await update({ currentQuestionId: next.id, asked: [...s.asked, next.id] });
    say(` ${questionText(next)}`);
    return done();
  },
};
