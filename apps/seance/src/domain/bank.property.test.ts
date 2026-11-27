// Feature: 05-seance, Property P5-2: only verified questions are ever returned, from a test bank with unverified entries mixed in.
import fc from "fast-check";
import { describe, it } from "vitest";
import { expect } from "vitest";
import { PROVENANCE, question } from "./__tests__/helpers.ts";
import { buildBank } from "./bank.ts";
import type { StoredQuestion } from "./schemas.ts";

const entry = fc.record({
  verified: fc.boolean(),
  hasRecord: fc.boolean(),
  provider: fc.constantFrom("live", "fake"),
  topic: fc.constantFrom("WAEC-MATH-01", "WAEC-MATH-02", "WAEC-MATH-03"),
});

describe("P5-2 only verified questions are served", () => {
  it("every question a bank returns is verified, has a record, and is live in live mode", () => {
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 40 }), fc.constantFrom("live", "fake"), (entries, mode) => {
        const stored: StoredQuestion[] = entries.map((e, i) =>
          question({ id: `q-prop-${String(i).padStart(4, "0")}`, topicCode: e.topic, verified: e.verified, ...(e.hasRecord ? { provenance: { ...PROVENANCE, provider: e.provider } } : { provenance: undefined }) }),
        );
        const bank = buildBank([{ file: "p.json", data: stored }], mode);
        const expected = stored.filter((s) => s.verified && s.provenance && (mode === "fake" || s.provenance.provider === "live")).map((s) => s.id);
        expect(bank.questions.map((q) => q.id)).toEqual(expected);
        for (const q of bank.questions) {
          expect(q.verified).toBe(true);
          expect(q.provenance).toBeDefined();
          expect(bank.get(q.id)).toBe(q);
          expect(bank.forTopic(q.topicCode)).toContain(q);
        }
        // An unverified question can't be fetched by its ID either.
        for (const s of stored) if (!expected.includes(s.id)) expect(bank.has(s.id)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});
