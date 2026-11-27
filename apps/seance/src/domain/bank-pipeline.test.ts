// Task 3.5: the pipeline's revise-then-drop path, with scripted disagreements. Requirement 8.
import { describe, expect, it } from "vitest";
import { check, kindFor, makeTopic, produce, type Agents, type WriteRequest } from "./bank-pipeline.ts";
import { buildBank } from "./bank.ts";
import type { QuestionDraft } from "./schemas.ts";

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
    expect(out.question).toMatchObject({ verified: true, topicCode: "WAEC-MATH-01", exam: "waec", provenance: { writer: "mid", solver: "small", revised: false, provider: "live", generatedAt: "2026-11-27T10:00:00.000Z" } });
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
  it("uses only code-checked kinds for the fake provider, and short answers only live", () => {
    const kinds = (subject: "mathematics" | "biology", live: boolean) => new Set(Array.from({ length: 15 }, (_, i) => kindFor(subject, i, live)));
    expect([...kinds("mathematics", false)].sort()).toEqual(["mcq", "numeric"]);
    expect([...kinds("biology", false)]).toEqual(["mcq"]);
    expect(kinds("biology", true).has("short")).toBe(true);
  });
});
