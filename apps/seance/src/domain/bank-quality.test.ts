// D-174: letters in explanations, reordering options to spread the keys, the explanation check, kinds per exam, and
// how alike two questions are. Examples here are invented, in the style of the bank.
import { describe, expect, it } from "vitest";
import { balanceKeys, bankProblems, explanationProblems, fixedOrder, keyShares, kindAllowed, moveKey, nearDuplicate, optionOrder, reorder, scanLetters, similarity } from "./bank-quality.ts";
import { question } from "./__tests__/helpers.ts";
import type { StoredQuestion } from "./schemas.ts";

const marked = (text: string, stem = "", options?: string[]) => {
  const s = scanLetters(text, { stem, ...(options ? { options } : {}) });
  return { refs: s.refs.map((r) => `${r.letter}:${r.claim}`), unclear: s.unclear.length };
};

describe("finding the letters an explanation uses for options", () => {
  it("finds option letters in the forms the bank uses, and leaves the article and names alone", () => {
    expect(marked("A memory aid is 'King Philip'. Option B swaps Class and Phylum, C places Kingdom after Phylum, and D puts Species last, so only A is correct.")).toEqual({
      refs: ["B:neutral", "C:neutral", "D:neutral", "A:correct"],
      unclear: 0,
    });
    expect(marked("Pepsin acts on proteins, so options B, C and D are incorrect.").refs).toEqual(["B:wrong", "C:wrong", "D:wrong"]);
    expect(marked("Carbohydrates give energy (A), fats store it (C and D), so B is correct.").refs).toEqual(["A:neutral", "C:neutral", "D:neutral", "B:correct"]);
    expect(marked("So the answer is B.").refs).toEqual(["B:correct"]);
    expect(marked("Night blindness is a vitamin A deficiency and rickets is linked to vitamin D.").refs).toEqual([]);
    expect(marked("A turgid cell is pressed against the wall. A hypertonic solution has a lower water potential.")).toEqual({ refs: [], unclear: 0 });
  });

  it("treats letters as set names when the question names sets with them", () => {
    const stem = "If set A = {1, 2, 3, 4, 5} and set B = {2, 4, 6, 8}, find A ∩ B.";
    expect(marked("A ∩ B contains the elements in both A and B. Option B lists elements only in A, option C is B alone, and option D is A ∪ B.", stem).refs).toEqual(["B:neutral", "C:neutral", "D:neutral"]);
  });

  it("reports a letter it can't place, so the question keeps its order", () => {
    const q = { kind: "mcq" as const, stem: "Which is right?", options: ["one", "two", "three", "four"], key: "A", explanation: "Both work, but D. looks odd and C? is unclear." };
    expect(scanLetters(q.explanation, q).unclear.length).toBeGreaterThan(0);
    expect(fixedOrder(q)).toMatch(/may name an option/);
  });
});

describe("reordering options", () => {
  const q = (over: Partial<StoredQuestion> = {}) =>
    question({
      id: "q-waec-biol-01-001",
      stem: "Which of the following is the correct order of taxonomic ranks?",
      options: ["Kingdom, Phylum, Class", "Kingdom, Class, Phylum", "Phylum, Kingdom, Class", "Class, Phylum, Kingdom"],
      key: "A",
      explanation: "A memory aid is 'King Philip'. Option B swaps Class and Phylum, option C places Kingdom after Phylum, and option D reverses it, so only option A is correct.",
      ...over,
    });

  it("moves the key, remaps every letter in the explanation, and leaves the article alone", () => {
    const moved = moveKey(q(), 2);
    expect(moved.key).toBe("C");
    expect(moved.options![2]).toBe("Kingdom, Phylum, Class");
    expect(moved.explanation.startsWith("A memory aid is")).toBe(true);
    const letterOf = (text: string) => "ABCD"[moved.options!.indexOf(text)];
    expect(moved.explanation).toContain(`Option ${letterOf("Kingdom, Class, Phylum")} swaps Class and Phylum`);
    expect(moved.explanation).toContain(`option ${letterOf("Phylum, Kingdom, Class")} places Kingdom after Phylum`);
    expect(moved.explanation).toContain(`option ${letterOf("Class, Phylum, Kingdom")} reverses it`);
    expect(moved.explanation).toContain("so only option C is correct");
    expect(explanationProblems(moved)).toEqual([]);
  });

  it("gives the same order whatever order the options came in, so running it again changes nothing", () => {
    const once = moveKey(q(), 3);
    expect(moveKey(once, 3)).toEqual(once);
    const shuffled = reorder(q(), [3, 1, 0, 2]);
    expect(moveKey(shuffled, 3).options).toEqual(once.options);
  });

  it("keeps the order of a question whose options name other options, and keeps 'All of the above' in place", () => {
    const both = q({ options: ["Oxygen", "Glucose", "Both A and B", "Neither"], key: "C", explanation: "Photosynthesis makes glucose and releases oxygen." });
    expect(fixedOrder(both)).toMatch(/names another option/);
    expect(moveKey(both, 0)).toEqual(both);
    const above = q({ options: ["Oxygen", "Glucose", "Water", "All of the above"], key: "B", explanation: "Photosynthesis makes glucose; oxygen is a by-product." });
    for (const target of [0, 1, 2]) {
      const m = moveKey(above, target);
      expect(m.options![3]).toBe("All of the above");
      expect(m.options![target]).toBe("Glucose");
    }
    // The key can't move onto the fixed option's slot.
    expect(optionOrder(above.options!, "B", above.id, 3)).toEqual([0, 1, 2, 3]);
  });

  it("spreads a topic's keys evenly, keeps short and numeric questions as they are, and is idempotent", () => {
    const qs = Array.from({ length: 16 }, (_, i) =>
      question({ id: `q-waec-biol-01-${String(i + 1).padStart(3, "0")}`, stem: `Stem ${i} about cells and tissues?`, options: [`right ${i}`, `wrong a${i}`, `wrong b${i}`, `wrong c${i}`], key: "A", explanation: `The answer is right ${i} because it fits.` }),
    );
    const numeric = question({ id: "q-waec-biol-01-099", kind: "numeric", options: undefined, key: "7", stem: "How many cells is that?" });
    const out = balanceKeys([...qs, numeric], "WAEC-BIOL-01");
    expect(out[16]).toBe(numeric);
    expect(Object.values(keyShares(out))).toEqual([0.25, 0.25, 0.25, 0.25]);
    out.slice(0, 16).forEach((m, i) => expect(m.options![m.key.charCodeAt(0) - 65]).toBe(`right ${i}`));
    expect(balanceKeys(out, "WAEC-BIOL-01")).toEqual(out);
  });
});

describe("checking an explanation", () => {
  const mcq = (explanation: string, key = "B", options = ["202", "217", "227", "302"]) => question({ options, key, explanation });
  it("passes one that agrees with its key", () => {
    expect(explanationProblems(mcq("Expand by place value: 217. So the answer is option B (217); option A (202) forgets a carry."))).toEqual([]);
  });
  it("catches an option called the answer that isn't the key, and the keyed option called wrong", () => {
    expect(explanationProblems(mcq("1×125 + 3×25 + 2 = 202, which is option A."))).toEqual(expect.arrayContaining([expect.stringMatching(/calls option A the answer, but the key is B/)]));
    expect(explanationProblems(mcq("Option B is wrong because it adds instead."))).toEqual([expect.stringMatching(/calls option B wrong/)]);
  });
  it("catches a value given for an option that another option holds", () => {
    expect(explanationProblems(mcq("The value is 217. Option C (202) forgets a carry."))).toEqual([expect.stringMatching(/option C is "202"/)]);
  });
  it("catches a worked answer that is another option, with no letter at all", () => {
    expect(explanationProblems(mcq("1×125 + 3×25 + 2 = 202. So the answer is 202."))).toEqual([expect.stringMatching(/works out "202", which is option A/)]);
  });
  it("catches notes from writing the question that leaked into it, for every kind", () => {
    expect(explanationProblems(mcq("217 is option B. Recheck: the key should be B."))).toEqual([expect.stringMatching(/keeps a note/)]);
    expect(explanationProblems(question({ kind: "numeric", options: undefined, key: "7", explanation: "Add them. The draft's answer was right." }))).toEqual([expect.stringMatching(/keeps a note/)]);
    expect(explanationProblems(question({ kind: "numeric", options: undefined, key: "16", explanation: "A solver who gets 8 has subtracted instead of added." }))).toEqual([]);
  });
});

describe("kinds per exam", () => {
  it("lets JAMB ask only multiple choice, and WAEC all three", () => {
    expect(kindAllowed("jamb", "mcq")).toBe(true);
    expect(kindAllowed("jamb", "short")).toBe(false);
    expect(kindAllowed("jamb", "numeric")).toBe(false);
    for (const k of ["mcq", "short", "numeric"] as const) expect(kindAllowed("waec", k)).toBe(true);
  });
});

describe("how alike two questions are", () => {
  it("ignores filler, so a restatement scores high and a different question low", () => {
    expect(similarity("State two characteristics that distinguish living organisms from non-living things.", "State two characteristics that distinguish living organisms from non-living things, and give an example of each.")).toBeGreaterThanOrEqual(0.6);
    expect(similarity("Which organelle releases energy in respiration?", "Which organelle makes proteins for export?")).toBeLessThan(0.3);
  });
  it("calls a restatement a near-duplicate and a new question on the same scene not", () => {
    const kept = [question({ stem: "Which of the following is the main product of photosynthesis stored by green plants as starch?", options: ["Oxygen", "Glucose", "Water", "Carbon dioxide"], key: "B" })];
    expect(nearDuplicate(question({ stem: "Which of the following is the main product of photosynthesis that is stored as starch in plants?", options: ["Glucose", "Oxygen", "Nitrogen", "Water"], key: "A" }), kept)).toBe(true);
    expect(nearDuplicate(question({ stem: "Which gas do green plants release as a by-product when they make food in sunlight?", options: ["Oxygen", "Glucose", "Water", "Carbon dioxide"], key: "A" }), kept)).toBe(false);
  });
});

describe("the bank check", () => {
  it("names a JAMB short answer, a flawed explanation, a near-duplicate and keys piled on one letter", () => {
    const qs = [
      question({ id: "q-jamb-biol-01-001", exam: "jamb", subject: "biology", topicCode: "JAMB-BIOL-01", kind: "short", options: undefined, key: "The cell wall" }),
      question({ id: "q-waec-math-01-001", stem: "Convert 1011 in base two to base ten.", explanation: "It is 11, which is option A." }),
      question({ id: "q-waec-math-01-002", stem: "Convert 1011 in base two to base ten, please." }),
    ];
    const problems = bankProblems(qs);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/q-jamb-biol-01-001: JAMB does not ask short/),
        expect.stringMatching(/q-waec-math-01-001: the explanation calls option A the answer/),
        expect.stringMatching(/q-waec-math-01-002: a near-duplicate/),
        expect.stringMatching(/the bank: 100% of the keys are B/),
      ]),
    );
  });
});
