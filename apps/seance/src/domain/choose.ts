// Choosing the next question (Requirement 13). Pure and deterministic: `plan` (a model) may only pick among the
// candidates this builds, and a pick outside them is thrown away for `fallbackMove`.
import type { Bank } from "./bank.ts";
import { score, weakest } from "./mastery.ts";
import { MoveSchema, type Mastery, type Move } from "./session.ts";
import type { Question } from "./schemas.ts";

const targetDifficulty = (s: number): 1 | 2 | 3 => (s < 0.4 ? 1 : s < 0.7 ? 2 : 3);

/** Verified, unasked questions from the chosen topics, weak topics first, at most `perTopic` from each. */
export function candidates(bank: Pick<Bank, "forTopic">, mastery: Mastery, asked: readonly string[], topics: readonly string[], limit = 5, perTopic = 2): Question[] {
  const done = new Set(asked);
  const out: Question[] = [];
  for (const code of weakest(mastery, topics)) {
    const target = targetDifficulty(score(mastery, code));
    const pool = bank
      .forTopic(code)
      .filter((q) => !done.has(q.id))
      .sort((a, b) => Math.abs(a.difficulty - target) - Math.abs(b.difficulty - target) || a.difficulty - b.difficulty || a.id.localeCompare(b.id));
    out.push(...pool.slice(0, perTopic));
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** Accept a model's move only if it names one of the candidates. The hint is trimmed and has no control characters. */
export function validateMove(move: unknown, cands: readonly Pick<Question, "id">[]): Move | undefined {
  const parsed = MoveSchema.safeParse(move);
  if (!parsed.success || !cands.some((c) => c.id === parsed.data.questionId)) return undefined;
  // eslint-disable-next-line no-control-regex
  const hint = parsed.data.hint?.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return { questionId: parsed.data.questionId, ...(hint ? { hint } : {}) };
}

/** The weakest topic first, then the lowest difficulty not yet asked, then the ID. Same input, same move. */
export function fallbackMove(bank: Pick<Bank, "forTopic">, mastery: Mastery, asked: readonly string[], topics: readonly string[]): Move | undefined {
  const done = new Set(asked);
  for (const code of weakest(mastery, topics)) {
    const next = bank
      .forTopic(code)
      .filter((q) => !done.has(q.id))
      .sort((a, b) => a.difficulty - b.difficulty || a.id.localeCompare(b.id))[0];
    if (next) return { questionId: next.id };
  }
  return undefined;
}
