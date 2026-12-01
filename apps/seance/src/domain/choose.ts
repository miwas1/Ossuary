// Choosing the next question (Requirement 13). Pure and deterministic: `plan` (a model) may only pick among the
// candidates this builds, and a pick outside them is thrown away for `fallbackMove`.
import type { Bank } from "./bank.ts";
import { similarity } from "./bank-quality.ts";
import { score, weakest } from "./mastery.ts";
import { MoveSchema, type Mastery, type Move } from "./session.ts";
import type { Question } from "./schemas.ts";

const targetDifficulty = (s: number): 1 | 2 | 3 => (s < 0.4 ? 1 : s < 0.7 ? 2 : 3);

/**
 * A question whose stem shares at least this much of its content words with one already asked in the session is
 * never asked in it (D-174): the bank drops near-duplicates at 0.6 within a topic, and a session holds a little
 * tighter, so a student is not asked the same thing twice in other words or with new numbers.
 */
export const SESSION_SIMILAR = 0.5;

/** True when `q` is too like one of `asked` to ask in the same session. */
export const tooSimilar = (q: Pick<Question, "stem">, asked: readonly Pick<Question, "stem">[]): boolean => asked.some((a) => similarity(q.stem, a.stem) >= SESSION_SIMILAR);

/** The asked questions the bank still has, from the chosen topics. */
const askedIn = (bank: Pick<Bank, "forTopic">, topics: readonly string[], done: ReadonlySet<string>): Question[] => topics.flatMap((t) => bank.forTopic(t).filter((q) => done.has(q.id)));

/**
 * Verified, unasked questions from the chosen topics, weak topics first, at most `perTopic` from each, none too like a
 * question already asked. With `spread`, none too like another in the list either (a quiz handed out at once).
 */
export function candidates(bank: Pick<Bank, "forTopic">, mastery: Mastery, asked: readonly string[], topics: readonly string[], limit = 5, perTopic = 2, o: { spread?: boolean } = {}): Question[] {
  const done = new Set(asked);
  const seen = askedIn(bank, topics, done);
  const out: Question[] = [];
  for (const code of weakest(mastery, topics)) {
    const target = targetDifficulty(score(mastery, code));
    const pool = bank
      .forTopic(code)
      .filter((q) => !done.has(q.id) && !tooSimilar(q, seen))
      .sort((a, b) => Math.abs(a.difficulty - target) - Math.abs(b.difficulty - target) || a.difficulty - b.difficulty || a.id.localeCompare(b.id));
    let taken = 0;
    for (const q of pool) {
      if (taken >= perTopic) break;
      if (o.spread && tooSimilar(q, out)) continue;
      out.push(q);
      taken++;
    }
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

/**
 * The weakest topic first, then the lowest difficulty not yet asked, then the ID, skipping any question too like one
 * already asked. Same input, same move. Undefined when nothing is left to ask.
 */
export function fallbackMove(bank: Pick<Bank, "forTopic">, mastery: Mastery, asked: readonly string[], topics: readonly string[]): Move | undefined {
  const done = new Set(asked);
  const seen = askedIn(bank, topics, done);
  for (const code of weakest(mastery, topics)) {
    const next = bank
      .forTopic(code)
      .filter((q) => !done.has(q.id) && !tooSimilar(q, seen))
      .sort((a, b) => a.difficulty - b.difficulty || a.id.localeCompare(b.id))[0];
    if (next) return { questionId: next.id };
  }
  return undefined;
}
