// Shared test helpers (not shipped; the bone count skips __tests__/). Questions here are invented placeholders.
import type { StoredQuestion } from "../schemas.ts";

export const PROVENANCE = { writer: "mid", solver: "small", numericCheck: true, revised: false, provider: "live", generatedAt: "2026-11-27T10:00:00.000Z" } as const;

let n = 0;
export function question(over: Partial<StoredQuestion> = {}): StoredQuestion {
  n += 1;
  const id = over.id ?? `q-test-${String(n).padStart(4, "0")}`;
  return {
    id,
    topicCode: "WAEC-MATH-01",
    exam: "waec",
    subject: "mathematics",
    kind: "mcq",
    stem: `Test question ${id}: what is 3 + 4?`,
    options: ["5", "7", "9", "12"],
    key: "B",
    explanation: "Three plus four is seven.",
    difficulty: 1,
    verified: true,
    provenance: { ...PROVENANCE },
    ...over,
  };
}

export function numeric(over: Partial<StoredQuestion> = {}): StoredQuestion {
  const { options: _options, ...rest } = question({ kind: "numeric", key: "7", stem: "Test numeric question: what is 3 + 4?", ...over });
  return rest as StoredQuestion;
}
