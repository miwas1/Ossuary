// Task 3.5: the pipeline's revise-then-drop path, with scripted disagreements. Requirement 8.
import { describe, expect, it } from "vitest";
import { ANGLES, check, cleanOptions, cleanTopic, kindFor, makeTopic, MAX_FAILED_CALLS_IN_A_ROW, nearDuplicate, produce, topicParts, type Agents, type WriteRequest } from "./bank-pipeline.ts";
import { buildBank } from "./bank.ts";
import { keyShares } from "./bank-quality.ts";
import { GatewayError } from "@ossuary/skeleton";
import type { QuestionDraft, StoredQuestion } from "./schemas.ts";

const topic = { code: "WAEC-MATH-01", name: "Number bases", sourceUrl: "https://waecnigeria.org/" };
const req = (over: Partial<WriteRequest> = {}): WriteRequest => ({ exam: "waec", subject: "mathematics", topic, kind: "mcq", difficulty: 1, slot: 0, ...over });
const mcq = (over: Partial<QuestionDraft> = {}): QuestionDraft => ({ kind: "mcq", stem: "What is 3 + 4?", options: ["5", "7", "9", "12"], key: "B", explanation: "Three plus four is seven.", difficulty: 1, ...over });
const now = () => new Date("2026-11-27T10:00:00Z");

/** Scripted agents: `drafts` are returned in order by write(), `answers` by solve(). */
function scripted(drafts: QuestionDraft[], answers: string[]) {
  const calls = { write: [] as WriteRequest[], solve: [] as unknown[] };
  const agents: Agents = {
    write: async (r) => {
      calls.write.push(r);
      return drafts[Math.min(calls.write.length - 1, drafts.length - 1)]!;
    },
    solve: async (v) => {
      calls.solve.push(v);
      return answers[Math.min(calls.solve.length - 1, answers.length - 1)]!;
    },
    gradeShort: async (_q, a) => /cell wall/i.test(a),
  };
  return { agents, calls };
}

describe("produce", () => {
  it("keeps a question when the blind solver agrees, with its record", async () => {
    const { agents, calls } = scripted([mcq()], ["B"]);
    const out = await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", now });
    expect(out).toMatchObject({ ok: true, revised: false });
    if (!out.ok) return;
    expect(out.question).toMatchObject({ verified: true, topicCode: "WAEC-MATH-01", exam: "waec", provenance: { writer: "small", solver: "small", revised: false, provider: "live", generatedAt: "2026-11-27T10:00:00.000Z" } });
    // The solver never sees the key.
    expect(JSON.stringify(calls.solve)).not.toContain('"key"');
    expect(JSON.stringify(calls.solve)).not.toContain("explanation");
  });

  it("revises once on a disagreement, then keeps the question if the solver now agrees", async () => {
    const wrong = mcq({ key: "C" });
    const { agents, calls } = scripted([wrong, mcq()], ["B", "B"]);
    const out = await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", now });
    expect(out).toMatchObject({ ok: true, revised: true });
    if (out.ok) expect(out.question.provenance?.revised).toBe(true);
    expect(calls.write).toHaveLength(2);
    expect(calls.write[1]!.revise?.problem).toMatch(/chose B, the key is C/);
  });

  it("drops a question that still disagrees after one revision, and does not revise twice", async () => {
    const { agents, calls } = scripted([mcq({ key: "C" }), mcq({ key: "D" })], ["B", "B"]);
    const out = await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", now });
    expect(out).toMatchObject({ ok: false, revised: true });
    expect(calls.write).toHaveLength(2);
    expect(calls.solve).toHaveLength(2);
  });

  it("drops a draft the reject hook refuses, before any solving", async () => {
    const { agents, calls } = scripted([mcq()], ["B"]);
    const out = await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", reject: () => "asks for a personal detail" });
    expect(out).toMatchObject({ ok: false, reason: "asks for a personal detail" });
    expect(calls.solve).toHaveLength(0);
  });

  it("drops a duplicate stem", async () => {
    const { agents } = scripted([mcq()], ["B"]);
    const seenStems = new Set<string>();
    expect((await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", seenStems })).ok).toBe(true);
    expect(await produce(agents, req(), { id: "q-waec-math-01-002", provider: "live", seenStems })).toMatchObject({ ok: false, reason: "duplicate stem" });
  });
});

describe("check", () => {
  const num = (over: Partial<QuestionDraft> = {}): QuestionDraft => ({ kind: "numeric", stem: "What is 3 + 4?", key: "7", explanation: "Add them to get seven.", difficulty: 1, ...over });
  const { agents } = scripted([], [""]);
  it("compares numbers exactly in code and recomputes a calc expression", async () => {
    expect(await check(agents, num({ calc: "3 + 4" }), "7")).toEqual({ agree: true, numericCheck: true });
    expect(await check(agents, num({ key: "3/4", calc: "1/2 + 1/4" }), "0.75")).toMatchObject({ agree: true });
    expect(await check(agents, num(), "8")).toMatchObject({ agree: false });
  });
  it("rejects a key that its own expression contradicts, even if the solver agrees with the key", async () => {
    const r = await check(agents, num({ key: "8", calc: "3 + 4" }), "8");
    expect(r).toMatchObject({ agree: false, numericCheck: true });
    expect(r.problem).toMatch(/does not equal the key/);
  });
  it("grades a short answer through the model action", async () => {
    const short: QuestionDraft = { kind: "short", stem: "Name the outer layer of a plant cell.", key: "The cell wall", explanation: "Plant cells have a cell wall.", difficulty: 1 };
    expect((await check(agents, short, "the cell wall")).agree).toBe(true);
    expect((await check(agents, short, "the membrane")).agree).toBe(false);
  });
});

describe("makeTopic", () => {
  it("replaces dropped questions until it has the target, and counts what it dropped and revised", async () => {
    let n = 0;
    const agents: Agents = {
      // Every third draft has the wrong key and can't be fixed; every fourth is fixed on revision.
      write: async (r) => {
        n++;
        const i = r.slot;
        const stem = `What is ${i + 3} + 4 in slot ${i}?`;
        const right = ["A", "B", "C", "D"][i % 4]!;
        const bad = i % 3 === 1;
        return mcq({ stem, key: r.revise ? (i % 2 === 0 ? right : "A") : bad ? ["A", "B", "C", "D"].find((l) => l !== right)! : right, options: ["1", "2", "3", "4"] });
      },
      solve: async (v) => ["A", "B", "C", "D"][Number(/slot (\d+)/.exec(v.stem)![1]) % 4]!,
      gradeShort: async () => true,
    };
    const { questions, report } = await makeTopic(agents, { exam: "waec", subject: "mathematics", topic, n: 6, provider: "fake", now });
    expect(questions).toHaveLength(6);
    expect(report.verified).toBe(6);
    expect(report.dropped).toBeGreaterThan(0);
    expect(report.revised).toBeGreaterThan(0);
    expect(n).toBeGreaterThan(6);
    // Everything that was kept loads as servable.
    expect(buildBank([{ file: "t.json", data: questions }], "fake").questions).toHaveLength(6);
    expect(new Set(questions.map((q) => q.id)).size).toBe(6);
  });

  it("stops after twice the target when nothing agrees", async () => {
    const agents: Agents = { write: async () => mcq({ stem: `What is ${Math.random()}?` }), solve: async () => "A", gradeShort: async () => false };
    const { questions, report } = await makeTopic(agents, { exam: "waec", subject: "mathematics", topic, n: 3, provider: "live" });
    expect(questions).toHaveLength(0);
    expect(report.dropped).toBe(6);
  });
});

describe("kindFor", () => {
  const kinds = (exam: "waec" | "jamb", subject: "mathematics" | "biology", live: boolean) => new Set(Array.from({ length: 15 }, (_, i) => kindFor(exam, subject, i, live)));
  it("uses only code-checked kinds for the fake provider, and short answers only live", () => {
    expect([...kinds("waec", "mathematics", false)].sort()).toEqual(["mcq", "numeric"]);
    expect([...kinds("waec", "biology", false)]).toEqual(["mcq"]);
    expect(kinds("waec", "biology", true).has("short")).toBe(true);
  });
  it("asks only multiple choice for JAMB, whose UTME is all multiple choice (D-174)", () => {
    for (const subject of ["mathematics", "biology"] as const) for (const live of [true, false]) expect([...kinds("jamb", subject, live)]).toEqual(["mcq"]);
  });
});

describe("bank quality (D-172)", () => {
  const stored = (id: string, over: Partial<QuestionDraft> = {}): StoredQuestion => ({
    ...mcq(over),
    id,
    topicCode: "WAEC-MATH-01",
    exam: "waec",
    subject: "mathematics",
    verified: true,
    provenance: { writer: "small", solver: "small", numericCheck: false, revised: false, provider: "live", generatedAt: "2026-11-27T10:00:00.000Z" },
  });

  it("removes letter labels only when every option carries its own letter in order", () => {
    expect(cleanOptions(["A. 202", "B. 217", "C. 227", "D. 302"])).toEqual(["202", "217", "227", "302"]);
    expect(cleanOptions(["(A) Glucose", "(B) Oxygen", "(C) Water", "(D) Starch"])).toEqual(["Glucose", "Oxygen", "Water", "Starch"]);
    expect(cleanOptions(["A cell wall", "B. lymphocytes", "C. 3", "D. 4"])).toEqual(["A cell wall", "B. lymphocytes", "C. 3", "D. 4"]);
    expect(cleanOptions(["B. 1", "A. 2", "C. 3", "D. 4"])).toEqual(["B. 1", "A. 2", "C. 3", "D. 4"]);
  });

  it("calls a restated question with the same answer a near-duplicate, and a new question on the same scene not", () => {
    const kept = [mcq({ stem: "Which of the following is the main product of photosynthesis stored by green plants as starch?", options: ["Oxygen", "Glucose", "Water", "Carbon dioxide"], key: "B" })];
    const restated = mcq({ stem: "Which of the following is the main product of photosynthesis that is stored as starch in plants?", options: ["Glucose", "Oxygen", "Nitrogen", "Water"], key: "A" });
    const different = mcq({ stem: "Which of the following gases is released as a by-product of photosynthesis in green plants?", options: ["Oxygen", "Glucose", "Water", "Carbon dioxide"], key: "A" });
    expect(nearDuplicate(restated, kept)).toBe(true);
    expect(nearDuplicate(different, kept)).toBe(false);
  });

  it("cleans a stored topic: labels removed, the later near-duplicate dropped, the first kept", () => {
    const a = stored("q-1", { stem: "What is 3 + 4 in base ten?", options: ["A. 5", "B. 7", "C. 9", "D. 12"] });
    const b = stored("q-2", { stem: "What is 3 + 4 in base ten, please?", options: ["7", "5", "9", "12"], key: "A" });
    const c = stored("q-3", { stem: "What is 6 times 7?", options: ["42", "36", "48", "49"], key: "A" });
    const out = cleanTopic([a, b, c]);
    expect(out.kept.map((q) => q.id)).toEqual(["q-1", "q-3"]);
    expect([...out.kept[0]!.options!].sort()).toEqual(["12", "5", "7", "9"]);
    expect(out.kept[0]!.options!["ABCD".indexOf(out.kept[0]!.key)]).toBe("7");
    expect(out).toMatchObject({ relabelled: 1, duplicates: 1 });
  });

  it("cleans a stored topic: drops JAMB short and numeric questions and flawed explanations, and spreads the keys (D-174)", () => {
    const jamb = (id: string, over: Partial<StoredQuestion> = {}) => ({ ...stored(id, over), exam: "jamb" as const, topicCode: "JAMB-MATH-01" });
    const mcqs = Array.from({ length: 8 }, (_, i) => jamb(`q-jamb-math-01-00${i + 1}`, { stem: `Convert ${1000 + 7 * i} in base ${i + 2} to word${i} form?`, options: [`v${i}`, `w${i}`, `x${i}`, `y${i}`], key: "B", explanation: `Option B is correct; option A forgets a carry.` }));
    const short = { ...jamb("q-jamb-math-01-010", { stem: "Explain a carry in base two." }), kind: "short" as const, options: undefined, key: "A carry moves one to the next place." };
    const misKeyed = jamb("q-jamb-math-01-011", { stem: "What is 6 times 7 in base ten?", options: ["42", "36", "48", "49"], key: "B", explanation: "6 × 7 = 42, which is option A." });
    const out = cleanTopic([...mcqs, short, misKeyed]);
    expect(out).toMatchObject({ wrongKind: 1, flawed: 1, duplicates: 0 });
    expect(out.kept.map((q) => q.id)).toEqual(mcqs.map((q) => q.id));
    expect(Object.values(keyShares(out.kept))).toEqual([0.25, 0.25, 0.25, 0.25]);
    out.kept.forEach((q, i) => {
      // The keyed text is unchanged, and the explanation names its new letter and still calls the old A's text wrong.
      expect(q.options!["ABCD".indexOf(q.key)]).toBe(`w${i}`);
      expect(q.explanation).toBe(`Option ${q.key} is correct; option ${"ABCD"[q.options!.indexOf(`v${i}`)]} forgets a carry.`);
    });
    expect(cleanTopic(out.kept)).toEqual({ ...out, reordered: 0, wrongKind: 0, flawed: 0 });
  });

  it("revises a draft whose explanation calls another option the answer, without spending a solve on it", async () => {
    const flawed = mcq({ explanation: "Three plus four is seven, which is option A." });
    const { agents, calls } = scripted([flawed, mcq()], ["B"]);
    const out = await produce(agents, req(), { id: "q-waec-math-01-001", provider: "live", now });
    expect(out).toMatchObject({ ok: true, revised: true });
    expect(calls.write[1]!.revise?.problem).toMatch(/calls option A the answer, but the key is B/);
    expect(calls.solve).toHaveLength(1);
  });

  it("drops a JAMB draft that isn't multiple choice", async () => {
    const { agents } = scripted([{ kind: "numeric", stem: "What is 3 + 4?", key: "7", explanation: "Add them to get seven.", difficulty: 1 }], ["7"]);
    const out = await produce(agents, req({ exam: "jamb", topic: { ...topic, code: "JAMB-MATH-01" } }), { id: "q-jamb-math-01-001", provider: "live", now });
    expect(out).toMatchObject({ ok: false, reason: "JAMB does not ask numeric questions" });
  });

  it("tops up a topic: keeps what it has, numbers new questions after it, shows the writer what to avoid, and drops a near-duplicate", async () => {
    const have = [stored("q-waec-math-01-007", { stem: "What is 3 + 4?" })];
    const { agents, calls } = scripted([mcq()], ["B"]);
    let i = 0;
    agents.write = async (r) => {
      calls.write.push(r);
      return i++ === 0 ? mcq({ stem: "What is 3 + 4 exactly?" }) : mcq({ stem: "What is 6 times 7?", options: ["42", "36", "48", "49"], key: "A" });
    };
    agents.solve = async (v) => ((v as { stem: string }).stem.includes("6 times") ? "A" : "B");
    const { questions, report } = await makeTopic(agents, { exam: "waec", subject: "mathematics", topic, n: 2, provider: "live", now, existing: have });
    expect(questions.map((q) => q.id)).toEqual(["q-waec-math-01-007", "q-waec-math-01-009"]);
    expect(calls.write[0]!.avoid).toEqual(["What is 3 + 4?"]);
    expect(report.reasons).toEqual({ "near-duplicate of a kept question": 1 });
  });

  it("loses a slot, not the run, to a failed call, and stops when calls keep failing", async () => {
    let n = 0;
    const flaky: Agents = {
      write: async () => {
        if (n++ === 0) throw new GatewayError("call for step \"bank_write\" failed");
        return mcq();
      },
      solve: async () => "B",
      gradeShort: async () => true,
    };
    const out = await makeTopic(flaky, { exam: "waec", subject: "mathematics", topic, n: 1, provider: "live", now });
    expect(out.questions).toHaveLength(1);
    expect(out.report.reasons).toEqual({ "a call failed": 1 });
    const down: Agents = { ...flaky, write: async () => Promise.reject(new GatewayError("call failed")) };
    await expect(makeTopic(down, { exam: "waec", subject: "mathematics", topic, n: 5, provider: "live", now })).rejects.toThrow(GatewayError);
    expect(MAX_FAILED_CALLS_IN_A_ROW).toBe(3);
  });

  it("steers each attempt to a part of the topic and a kind of question, so a narrow topic still varies", async () => {
    expect(topicParts("Indices, logarithms and surds")).toEqual(["Indices", "logarithms", "surds"]);
    expect(topicParts("Mensuration: perimeter, area and volume")).toEqual(["Mensuration", "perimeter", "area", "volume"]);
    expect(topicParts("Sets")).toEqual(["Sets"]);
    const { agents, calls } = scripted([mcq({ stem: "One?" }), mcq({ stem: "Two different?" }), mcq({ stem: "Three unlike the rest?" })], ["B"]);
    await makeTopic(agents, { exam: "waec", subject: "mathematics", topic: { ...topic, name: "Indices, logarithms and surds" }, n: 3, provider: "live", now });
    expect(calls.write.map((w) => w.focus)).toEqual(["Indices", "logarithms", "surds"]);
    expect(new Set(calls.write.map((w) => w.angle))).toEqual(new Set([ANGLES[0]]));
  });
});
