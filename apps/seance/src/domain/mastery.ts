// Mastery per topic, kept in code (Requirement 13). Pure and deterministic: no I/O, no model.
import type { Mastery } from "./session.ts";

/** A smoothed score between 0 and 1: (correct + 1) / (attempts + 2), so a topic with no attempts sits at 0.5. */
export function score(m: Mastery, code: string): number {
  const t = m[code];
  return ((t?.correct ?? 0) + 1) / ((t?.attempts ?? 0) + 2);
}

/** A new record with one more attempt on the topic. `correct: null` (not marked) changes nothing. */
export function updateMastery(m: Mastery, code: string, correct: boolean | null): Mastery {
  if (correct === null) return m;
  const t = m[code] ?? { attempts: 0, correct: 0 };
  return { ...m, [code]: { attempts: t.attempts + 1, correct: t.correct + (correct ? 1 : 0) } };
}

/** The topics in order from weakest to strongest; a tie goes to the topic with fewer attempts, then the code. */
export function weakest(m: Mastery, codes: readonly string[], k = codes.length): string[] {
  return [...codes]
    .sort((a, b) => score(m, a) - score(m, b) || (m[a]?.attempts ?? 0) - (m[b]?.attempts ?? 0) || a.localeCompare(b))
    .slice(0, k);
}

export const percent = (correct: number, attempts: number) => (attempts === 0 ? 0 : Math.round((100 * correct) / attempts));
