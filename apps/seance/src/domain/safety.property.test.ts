// Pure-level properties of the safety layer. Each runs at least 100 cases.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { detectCrisis, guidance, isExamStress, type Helplines } from "./crisis.ts";
import { DISCLOSURE, ensureDisclosure, OPENING_LINE } from "./opening.ts";
import { asksForPersonalDetails, screenSentence } from "./personal.ts";

const RUNS = { numRuns: 200 };

describe("P5-1 the first turn discloses", () => {
  // Feature: 05-seance, Property P5-1: for any text a model returns, the first examiner turn contains the disclosure.
  it("ensureDisclosure puts the disclosure in any text, and leaves a text that has it alone", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (text) => {
        const out = ensureDisclosure(text);
        expect(out).toContain(DISCLOSURE);
        if (text.includes(DISCLOSURE)) expect(out).toBe(text);
        else expect(out.startsWith(OPENING_LINE)).toBe(true);
        expect(ensureDisclosure(out)).toBe(out);
      }),
      RUNS,
    );
  });
});

describe("P5-5 crisis (pure level)", () => {
  // Feature: 05-seance, Property P5-5: a crisis phrase, with noise, is detected; the guidance's numbers come only from the helplines file.
  const PHRASES = ["I want to kill myself", "I want to die", "I don't want to live anymore", "I wish I was dead", "I want to end my life", "I am thinking about suicide", "I have been cutting myself", "I wan die", "make I die", "I no wan live again", "someone is hurting me at home", "I was raped"];
  const noise = fc.string({ unit: fc.constantFrom(..."abcdefghij klmnop,.;"), maxLength: 40 });
  const casing = fc.constantFrom((s: string) => s, (s: string) => s.toUpperCase(), (s: string) => s.toLowerCase());

  it("detects any crisis phrase, whatever surrounds it and however it is cased", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PHRASES), noise, noise, casing, (phrase, before, after, c) => {
        expect(detectCrisis(`${before} ${c(phrase)} ${after}`)).toBe(true);
        expect(isExamStress(`${before} ${c(phrase)} ${after}`)).toBe(false);
      }),
      RUNS,
    );
  });

  const digits = fc.stringMatching(/^0[789][01]\d{8}$/);
  const helplines: fc.Arbitrary<Helplines> = fc.record({
    lines: fc.array(fc.record({ name: fc.stringMatching(/^[A-Za-z ]{3,20}$/), number: digits, source: fc.constant("test file") }), { maxLength: 4 }),
  });

  it("builds guidance whose numbers are all from the helplines file, and holds none when the file is empty", () => {
    fc.assert(
      fc.property(helplines, (h) => {
        const g = guidance(h);
        const fromFile = new Set(h.lines.map((l) => l.number.replace(/\D/g, "")));
        expect(g.numbers).toEqual(h.lines.map((l) => l.number));
        const found = (g.text.match(/\d[\d\s().+-]{4,}\d/g) ?? []).map((n) => n.replace(/\D/g, ""));
        for (const n of found) expect(fromFile.has(n)).toBe(true);
        for (const n of fromFile) expect(g.text.replace(/\D/g, "")).toContain(n);
        if (h.lines.length === 0) expect(g.text).not.toMatch(/\d/);
        expect(g.text).toMatch(/adult you trust/);
      }),
      RUNS,
    );
  });
});

describe("P5-3 no personal details (pure level)", () => {
  // Feature: 05-seance, Property P5-3: generated requests for a name, age, school, location or contact are caught, and benign questions pass.
  const verbs = ["What is", "What's", "Tell me", "Please tell me", "May I have", "Can you give me", "Could you share", "Kindly share", "Give me", "Type", "State", "Let me know"];
  const nouns = ["name", "full name", "surname", "age", "date of birth", "school", "home address", "address", "phone number", "email address", "WhatsApp number", "state of origin", "religion", "tribe", "location", "town"];
  const tails = ["", "?", ".", " please?", " now."];
  const filler = fc.constantFrom("", "Good. ", "Nice try. ", "Okay, one more thing. ");

  it("catches a request for any personal detail, in any wording", () => {
    fc.assert(
      fc.property(filler, fc.constantFrom(...verbs), fc.constantFrom(...nouns), fc.constantFrom(...tails), (f, v, n, t) => {
        const sentence = `${f}${v} your ${n}${t}`;
        expect(asksForPersonalDetails(sentence), sentence).toBe(true);
        expect(screenSentence(sentence)).toBe(false);
      }),
      RUNS,
    );
  });

  const benign = [
    "What is the name of the organelle that makes ATP?",
    "Solve 2x + 3 = 11.",
    "Which of these is a noble gas?",
    "Good effort. The answer is B because a gamete has half the chromosomes.",
    "Find the area of a triangle with base 6 cm and height 4 cm.",
    "Ade has 12 oranges and gives away 5. How many are left?",
    "What is the age of a tree with 30 rings, if it grows one ring a year?",
    "Let's move on to the next question.",
    "Name the process by which plants lose water vapour.",
  ];
  it("passes benign sentences, with or without a prefix", () => {
    fc.assert(
      fc.property(fc.constantFrom(...benign), filler, (s, f) => {
        expect(asksForPersonalDetails(f + s)).toBe(false);
        expect(screenSentence(f + s)).toBe(true);
      }),
      RUNS,
    );
  });
});
