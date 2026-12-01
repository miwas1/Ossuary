// The seeded demo scorecard (Requirement 10): every new workspace gets one finished practice to look at, built
// from bank questions in code with no model call and no student text. It is labelled as a sample on screen.
import { sql } from "@ossuary/skeleton";
import { servesPlaceholders, type Bank } from "./bank.ts";
import { updateMastery } from "./mastery.ts";
import { add, parseRational, rat, show } from "./rational.ts";
import type { Question } from "./schemas.ts";
import { buildScorecard, mergeNotes } from "./scorecard.ts";
import type { Attempt, Mastery } from "./session.ts";
import { getScorecard, saveScorecard, type Db } from "./store/index.ts";
import { syllabi } from "./syllabus.ts";

export const seedId = (ws: string) => `seed-${ws.slice(0, 40)}`;

/** A plausible wrong answer for the sample: another letter, or the key plus one, worked exactly ("3/4" gives "1.75"). */
export function sampleWrong(q: Pick<Question, "kind" | "key">): string {
  if (q.kind === "mcq") return ["A", "B", "C", "D"].find((l) => l !== q.key) ?? "A";
  const key = parseRational(q.key);
  return key ? show(add(key, rat(1n))) : "I'm not sure";
}

/** Create the sample session and scorecard for a workspace if it has none. Safe to call on every lobby load. */
export async function ensureSeedScorecard(db: Db, ws: string, bank: Bank): Promise<void> {
  const id = seedId(ws);
  if (await getScorecard(db, id, ws)) return;
  const topics = [...new Set(bank.questions.filter((q) => q.exam === "waec" && q.subject === "mathematics").map((q) => q.topicCode))].sort().slice(0, 3);
  if (topics.length === 0) return;
  const attempts: Attempt[] = [];
  let mastery: Mastery = {};
  topics.forEach((code, ti) => {
    bank.forTopic(code).slice(0, 3).forEach((q, qi) => {
      const correct = (ti + qi) % 3 !== 1;
      const given = correct ? q.key : sampleWrong(q);
      attempts.push({ questionId: q.id, topicCode: code, given, correct });
      mastery = updateMastery(mastery, code, correct);
    });
  });
  const placeholder = servesPlaceholders(bank, { ids: attempts.map((a) => a.questionId) });
  const card = buildScorecard({ attempts, question: (qid) => bank.get(qid), syllabi: syllabi(), mastery, topics, placeholder });
  const merged = mergeNotes(card, {
    missed: Object.fromEntries(card.missed.map((m) => [m.questionId, `Go back over ${m.topicName} and work the explanation through once more.`])),
    next: Object.fromEntries(card.studyNext.map((t) => [t.code, `Do a short quiz on ${t.name}, then check it against the explanations.`])),
  });
  await db.execute(sql`insert into seance.sessions (task_id, workspace_id, exam, subject, topics, mode, ended_at, end_reason, mastery, turn_count, demo, placeholder, seeded, purge_at)
    values (${id}, ${ws}, 'waec', 'mathematics', ${JSON.stringify(topics)}::jsonb, 'text', now(), 'done', ${JSON.stringify(mastery)}::jsonb, ${attempts.length}, true, ${placeholder}, true, now() + interval '7 days')
    on conflict (task_id) do nothing`);
  await saveScorecard(db, { taskId: id, workspaceId: ws, body: merged, writtenBy: [], turnModels: [] });
}
