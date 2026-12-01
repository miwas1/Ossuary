// Feature: 05-seance, Property P5-7: reordering a question's options keeps its keyed option's text, and every letter
// its explanation uses for an option still points at the same option text; only those letters change.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { question } from "./__tests__/helpers.ts";
import { balanceKeys, explanationProblems, fixedOrder, keyShares, moveKey, reorder, scanLetters } from "./bank-quality.ts";

const L = fc.constantFrom("A", "B", "C", "D");
const WORDS = ["osmosis", "diffusion", "glucose", "starch", "xylem", "phloem", "mitosis", "meiosis", "pollen", "enzyme", "kidney", "nephron"];

/** Explanation pieces that name options the ways the bank does, mixed with prose that has an article "A" and a vitamin. */
const piece = fc.oneof(
  L.map((l) => `Option ${l} is wrong.`),
  L.map((l) => `${l} swaps the two stages.`),
  L.map((l) => `So the answer is ${l}.`),
  L.map((l) => `It is not found in the kidney (${l}).`),
  fc.tuple(L, L, L).map(([a, b, c]) => `So options ${a}, ${b} and ${c} are incorrect.`),
  fc.tuple(L, L).map(([a, b]) => `Option ${a} describes diffusion, and ${b} wrongly names osmosis.`),
  fc.constant("A memory aid helps here."),
  fc.constant("Vitamin A is not involved."),
  fc.constant("The cell takes in water."),
);

const mcq = fc.record({
  options: fc.uniqueArray(fc.constantFrom(...WORDS), { minLength: 4, maxLength: 4 }),
  key: L,
  explanation: fc.array(piece, { minLength: 1, maxLength: 6 }).map((p) => p.join(" ")),
  id: fc.integer({ min: 1, max: 999 }).map((n) => `q-waec-biol-04-${String(n).padStart(3, "0")}`),
});

const optionAt = (options: readonly string[], letter: string) => options["ABCD".indexOf(letter)];
const withoutLetters = (text: string, idx: readonly number[]) => [...text].map((c, i) => (idx.includes(i) ? "_" : c)).join("");

describe("P5-7 reordering options keeps every reference pointing at the same option", () => {
  it("any permutation keeps the keyed text and the text each reference points at", () => {
    fc.assert(
      fc.property(mcq, fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 }), (m, order) => {
        const q = question({ ...m, stem: "Which process moves water into root hair cells?" });
        expect(fixedOrder(q)).toBeUndefined();
        const before = scanLetters(q.explanation, q);
        const r = reorder(q, order);
        const after = scanLetters(r.explanation, r);
        expect(optionAt(r.options!, r.key)).toBe(optionAt(q.options!, q.key));
        expect(after.refs.map((x) => x.index)).toEqual(before.refs.map((x) => x.index));
        before.refs.forEach((ref, i) => expect(optionAt(r.options!, after.refs[i]!.letter)).toBe(optionAt(q.options!, ref.letter)));
        // Nothing but those letters changed: the article "A" and "vitamin A" are untouched.
        const idx = before.refs.map((x) => x.index);
        expect(withoutLetters(r.explanation, idx)).toBe(withoutLetters(q.explanation, idx));
        // The explanation check reads the same before and after.
        expect(explanationProblems(r).length).toBe(explanationProblems(q).length);
      }),
      { numRuns: 300 },
    );
  });

  it("moving the key to any letter lands it there, and doing it again changes nothing", () => {
    fc.assert(
      fc.property(mcq, fc.integer({ min: 0, max: 3 }), (m, target) => {
        const q = question({ ...m, stem: "Which process moves water into root hair cells?" });
        const moved = moveKey(q, target);
        expect(moved.key).toBe("ABCD"[target]);
        expect(optionAt(moved.options!, moved.key)).toBe(optionAt(q.options!, q.key));
        expect(new Set(moved.options)).toEqual(new Set(q.options));
        expect(moveKey(moved, target)).toEqual(moved);
      }),
      { numRuns: 300 },
    );
  });

  it("a balanced topic has no letter on more than a quarter of its keys plus one", () => {
    fc.assert(
      fc.property(fc.uniqueArray(mcq, { minLength: 4, maxLength: 24, selector: (m) => m.id }), (ms) => {
        const qs = ms.map((m) => question({ ...m, stem: "Which process moves water into root hair cells?" }));
        const out = balanceKeys(qs, "WAEC-BIOL-04");
        const shares = keyShares(out);
        for (const l of ["A", "B", "C", "D"] as const) expect(shares[l] * out.length).toBeLessThanOrEqual(Math.ceil(out.length / 4));
        out.forEach((o, i) => expect(optionAt(o.options!, o.key)).toBe(optionAt(qs[i]!.options!, qs[i]!.key)));
      }),
      { numRuns: 100 },
    );
  });
});
