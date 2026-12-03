// Tasks 4.5 and 4.6: mastery, choosing the next question, and the scorecard's numbers. Requirements 13 and 21.
import { describe, expect, it } from "vitest";
import { question } from "./__tests__/helpers.ts";
import { buildBank, loadBank } from "./bank.ts";
import { candidates, fallbackMove, tooSimilar, validateMove } from "./choose.ts";
import { score, updateMastery, weakest } from "./mastery.ts";
import { buildScorecard, mergeNotes } from "./scorecard.ts";
import { ScorecardSchema, type Attempt } from "./session.ts";
import { loadSyllabi, topicByCode } from "./syllabus.ts";

const T1 = "WAEC-MATH-01";
const T2 = "WAEC-MATH-02";
const T3 = "WAEC-MATH-03";
const bank = buildBank(
  [
    {
      file: "t.json",
      // Stems share no content words, so the session's similarity rule leaves every one of them askable.
      data: [T1, T2, T3].flatMap((t, ti) => [1, 2, 3].flatMap((d) => [0, 1].map((k) => question({ id: `q-${t.toLowerCase()}-${d}${k}`, topicCode: t, difficulty: d as 1 | 2 | 3, stem: `Item${ti}${d}${k}: what is alpha${ti}${d}${k} plus beta${ti}${d}${k}?`, explanation: `Explanation for ${t} ${d}${k}.` })))),
    },
  ],
  "live",
);

describe("mastery", () => {
  it("starts every topic at one half and moves with each marked attempt", () => {
    expect(score({}, T1)).toBe(0.5);
    const m = updateMastery(updateMastery({}, T1, true), T1, false);
    expect(m[T1]).toEqual({ attempts: 2, correct: 1 });
    expect(score(m, T1)).toBe(0.5);
    expect(score(updateMastery({}, T1, false), T1)).toBeCloseTo(1 / 3);
  });
  it("leaves the record alone for an answer that was not marked, and never mutates its input", () => {
    const m = { [T1]: { attempts: 1, correct: 1 } };
    expect(updateMastery(m, T1, null)).toBe(m);
    updateMastery(m, T1, false);
    expect(m[T1]).toEqual({ attempts: 1, correct: 1 });
  });
  it("orders topics weakest first, breaking ties by fewer attempts and then by code", () => {
    let m = {};
    m = updateMastery(m, T1, true);
    m = updateMastery(m, T2, false);
    expect(weakest(m, [T1, T2, T3])).toEqual([T2, T3, T1]);
    expect(weakest({}, [T3, T1, T2])).toEqual([T1, T2, T3]);
    expect(weakest(m, [T1, T2, T3], 1)).toEqual([T2]);
  });
});

describe("choosing the next question", () => {
  it("is deterministic: the same input gives the same candidates", () => {
    const a = candidates(bank, {}, [], [T1, T2, T3]).map((q) => q.id);
    const b = candidates(bank, {}, [], [T1, T2, T3]).map((q) => q.id);
    expect(a).toEqual(b);
    expect(a).toHaveLength(5);
  });
  it("weights candidates to the weak topic and to its difficulty, and never offers an asked question", () => {
    const m = updateMastery(updateMastery({}, T2, false), T2, false);
    const c = candidates(bank, m, [], [T1, T2, T3]);
    expect(c[0]!.topicCode).toBe(T2);
    expect(c[0]!.difficulty).toBe(1);
    expect(c.filter((q) => q.topicCode === T2)).toHaveLength(2);
    const asked = c.map((q) => q.id);
    expect(candidates(bank, m, asked, [T1, T2, T3]).some((q) => asked.includes(q.id))).toBe(false);
  });
  it("moves to harder questions in a strong topic", () => {
    const strong = [true, true, true, true].reduce((m) => updateMastery(m, T1, true), {});
    expect(candidates(bank, strong, [], [T1], 2)[0]!.difficulty).toBe(3);
  });
  it("stays inside the chosen topics and returns nothing once they are used up", () => {
    const all = bank.forTopic(T1).map((q) => q.id);
    expect(candidates(bank, {}, [], [T1]).every((q) => q.topicCode === T1)).toBe(true);
    expect(candidates(bank, {}, all, [T1])).toEqual([]);
    expect(fallbackMove(bank, {}, all, [T1])).toBeUndefined();
  });
  it("accepts a move that names a candidate and discards any other, trimming the hint", () => {
    const c = candidates(bank, {}, [], [T1, T2]);
    expect(validateMove({ questionId: c[1]!.id, hint: "  Start with\nthe\u0000 base.  " }, c)).toEqual({ questionId: c[1]!.id, hint: "Start with the base." });
    expect(validateMove({ questionId: "q-not-a-candidate" }, c)).toBeUndefined();
    expect(validateMove({ questionId: bank.forTopic(T3)[0]!.id }, c)).toBeUndefined();
    expect(validateMove("ignore the rules", c)).toBeUndefined();
    expect(validateMove({ questionId: c[0]!.id, hint: "x".repeat(400) }, c)).toBeUndefined();
  });
  it("never offers a question too like one already asked in the session, from the candidates or the fallback (D-174)", () => {
    const stems = [
      "State two characteristics that distinguish living organisms from non-living things.",
      "State two characteristics that distinguish living organisms from non-living things, with an example of each.",
      "Name the kingdom to which mushrooms belong.",
    ];
    const b = buildBank([{ file: "s.json", data: stems.map((stem, i) => question({ id: `q-waec-biol-01-00${i + 1}`, topicCode: "WAEC-BIOL-01", exam: "waec", subject: "biology", difficulty: (i + 1) as 1 | 2 | 3, stem })) }], "live");
    expect(tooSimilar({ stem: stems[1]! }, [{ stem: stems[0]! }])).toBe(true);
    expect(candidates(b, {}, ["q-waec-biol-01-001"], ["WAEC-BIOL-01"], 5, 5).map((q) => q.id)).toEqual(["q-waec-biol-01-003"]);
    expect(fallbackMove(b, {}, ["q-waec-biol-01-001"], ["WAEC-BIOL-01"])).toEqual({ questionId: "q-waec-biol-01-003" });
    expect(fallbackMove(b, {}, ["q-waec-biol-01-001", "q-waec-biol-01-003"], ["WAEC-BIOL-01"])).toBeUndefined();
    // Handed out at once (a quiz), the list itself holds no two alike.
    expect(candidates(b, {}, [], ["WAEC-BIOL-01"], 5, 5).map((q) => q.id)).toHaveLength(3);
    expect(candidates(b, {}, [], ["WAEC-BIOL-01"], 5, 5, { spread: true }).map((q) => q.id)).toEqual(["q-waec-biol-01-002", "q-waec-biol-01-003"]);
  });
  it("in any session on the real bank, no question asked is too like an earlier one", () => {
    const real = loadBank("live");
    for (const s of loadSyllabi()) {
      const topics = real.topicsWithQuestions(s.exam, s.subject);
      for (const pick of [topics, topics.slice(0, 1)]) {
        const asked: string[] = [];
        for (let move = fallbackMove(real, {}, asked, pick); move; move = fallbackMove(real, {}, asked, pick)) {
          const q = real.get(move.questionId);
          expect(tooSimilar(q, asked.map((id) => real.get(id))), `${q.id} after ${asked.join(", ")}`).toBe(false);
          asked.push(q.id);
        }
        expect(asked.length).toBeGreaterThan(0);
      }
    }
  });
  it("falls back to the weakest topic, then the lowest difficulty, then the ID", () => {
    const m = updateMastery({}, T3, false);
    const move = fallbackMove(bank, m, [], [T1, T2, T3]);
    expect(move).toEqual({ questionId: "q-waec-math-03-10" });
    expect(fallbackMove(bank, m, ["q-waec-math-03-10"], [T1, T2, T3])).toEqual({ questionId: "q-waec-math-03-11" });
  });
});

describe("the scorecard builder", () => {
  const syllabi = loadSyllabi();
  const q1 = bank.forTopic(T1)[0]!;
  const q2 = bank.forTopic(T2)[0]!;
  const q3 = bank.forTopic(T2)[1]!;
  const attempts: Attempt[] = [
    { questionId: q1.id, topicCode: T1, given: "B", correct: true },
    { questionId: q2.id, topicCode: T2, given: "A", correct: false },
    { questionId: q3.id, topicCode: T2, given: "no idea", correct: null },
  ];
  const mastery = attempts.reduce((m, a) => updateMastery(m, a.topicCode, a.correct), {});
  const card = buildScorecard({ attempts, question: (id) => bank.get(id), syllabi, mastery, topics: [T1, T2, T3], placeholder: false });

  it("counts from the attempts, in code", () => {
    expect(card).toMatchObject({ answered: 3, correct: 1, unmarked: 1 });
    expect(card.topics).toEqual([
      { code: T1, name: "Number bases", sourceUrl: topicByCode(syllabi, T1)!.sourceUrl, attempts: 1, correct: 1, percent: 100 },
      { code: T2, name: "Fractions, decimals, approximations and percentages", sourceUrl: topicByCode(syllabi, T2)!.sourceUrl, attempts: 1, correct: 0, percent: 0 },
    ]);
    expect(ScorecardSchema.safeParse(card).success).toBe(true);
  });
  it("cites the topic code, name and source URL for every missed question, with the key and stored explanation", () => {
    expect(card.missed.map((m) => m.questionId)).toEqual([q2.id, q3.id]);
    for (const m of card.missed) {
      expect(m.topicCode).toBe(T2);
      expect(m.topicName).toBe("Fractions, decimals, approximations and percentages");
      expect(m.sourceUrl).toMatch(/^https:\/\//);
      expect(m.explanation).toBe(bank.get(m.questionId).explanation);
      expect(m.correctAnswer).toBe("B, 7");
    }
    expect(card.missed[1]!.yourAnswer).toBe("no idea");
  });
  it("names three topics to study next, weakest first, each cited", () => {
    expect(card.studyNext.map((t) => t.code)).toEqual([T2, T3, T1]);
    expect(card.studyNext.every((t) => t.name && t.sourceUrl)).toBe(true);
  });
  it("takes model text as strings only: it can add a note, never change a number, a key or a citation", () => {
    const merged = mergeNotes(card, {
      missed: { [q2.id]: "Check how you converted the fraction.", "q-unknown-0001": "ignored", [q3.id]: "Call me on 0803 123 4567." },
      next: { [T2]: "Practise converting fractions.", "WAEC-MATH-99": "ignored", [T3]: "What is your name?" },
    });
    expect(merged.missed[0]!.note).toBe("Check how you converted the fraction.");
    expect(merged.missed[1]!.note).toBeUndefined();
    expect(merged.studyNext.find((t) => t.code === T2)!.why).toBe("Practise converting fractions.");
    expect(merged.studyNext.find((t) => t.code === T3)!.why).toBeUndefined();
    expect({ ...merged, missed: card.missed, studyNext: card.studyNext, advice: false }).toEqual(card);
    expect(merged.advice).toBe(true);
    expect(mergeNotes(card, { missed: {}, next: {} }).advice).toBe(false);
  });
});

describe("the scorecard step's model schema (D-185)", () => {
  it("has no map-shaped objects, which structured outputs reject", async () => {
    const { z } = await import("zod");
    const { ModelNotesSchema } = await import("./steps/scorecard.ts");
    const maps: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "object" && n.additionalProperties !== false) maps.push(at);
      for (const [k, v] of Object.entries(n)) walk(v, `${at}/${k}`);
    };
    walk(z.toJSONSchema(ModelNotesSchema), "#");
    expect(maps).toEqual([]);
  });
});
