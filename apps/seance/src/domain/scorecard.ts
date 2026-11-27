// The scorecard's numbers, built in code from the attempts (Requirement 21). A model's text is merged in afterwards
// as strings only and can't change a score, a key or a citation. Pure: no I/O.
import { percent, weakest } from "./mastery.ts";
import { containsContact, asksForPersonalDetails } from "./personal.ts";
import { questionText, type Question, type Syllabus } from "./schemas.ts";
import type { Attempt, Mastery, Scorecard } from "./session.ts";
import { topicByCode } from "./syllabus.ts";

export interface BuildInput {
  attempts: readonly Attempt[];
  /** Looks up a served question by ID; the scorecard shows the stored key and explanation. */
  question(id: string): Question;
  syllabi: readonly Syllabus[];
  mastery: Mastery;
  /** Topic codes the student chose, or all topics with questions. Study-next topics are drawn from these. */
  topics: readonly string[];
  placeholder: boolean;
}

const showKey = (q: Question) => (q.kind === "mcq" ? `${q.key}, ${q.options![q.key.charCodeAt(0) - 65]}` : `${q.key}${q.kind === "numeric" && q.unit ? ` ${q.unit}` : ""}`);

export function buildScorecard(i: BuildInput): Scorecard {
  const cite = (code: string) => {
    const t = topicByCode(i.syllabi, code);
    return { code, name: t?.name ?? code, sourceUrl: t?.sourceUrl ?? "" };
  };
  const answered = i.attempts.length;
  const correct = i.attempts.filter((a) => a.correct === true).length;
  const unmarked = i.attempts.filter((a) => a.correct === null).length;
  const touched = [...new Set(i.attempts.map((a) => a.topicCode))].sort();
  const topics = touched.map((code) => {
    const mine = i.attempts.filter((a) => a.topicCode === code && a.correct !== null);
    const right = mine.filter((a) => a.correct).length;
    return { ...cite(code), attempts: mine.length, correct: right, percent: percent(right, mine.length) };
  });
  const missed = i.attempts
    .filter((a) => a.correct !== true)
    .map((a) => {
      const q = i.question(a.questionId);
      const c = cite(q.topicCode);
      return { ...c, questionId: q.id, topicCode: c.code, topicName: c.name, question: questionText(q), yourAnswer: a.given, correctAnswer: showKey(q), explanation: q.explanation };
    });
  // Three topics to study next: the weakest of the topics the student worked on or chose.
  const pool = [...new Set([...touched, ...i.topics])];
  const studyNext = weakest(i.mastery, pool, 3).map((code) => cite(code));
  return { answered, correct, unmarked, topics, missed, studyNext, placeholder: i.placeholder, advice: false };
}

export interface Notes {
  /** One sentence of advice per missed question ID. */
  missed: Record<string, string>;
  /** One line per topic code. */
  next: Record<string, string>;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 400);
const ok = (s: string) => s.length > 0 && !containsContact(s) && !asksForPersonalDetails(s);

/** Merge a model's advice into the card as strings. A line for an unknown question or topic, or one that fails the screen, is dropped. */
export function mergeNotes(card: Scorecard, notes: Notes): Scorecard {
  let any = false;
  const take = (raw: string | undefined) => {
    const s = clean(raw ?? "");
    if (!ok(s)) return undefined;
    any = true;
    return s;
  };
  const missed = card.missed.map((m) => {
    const note = take(notes.missed[m.questionId]);
    return note ? { ...m, note } : m;
  });
  const studyNext = card.studyNext.map((t) => {
    const why = take(notes.next[t.code]);
    return why ? { ...t, why } : t;
  });
  return { ...card, missed, studyNext, advice: any };
}
