// Tasks 3.1 and 3.2: the syllabus files and the bank loader. Requirements 6 and 9.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { question, numeric, PROVENANCE } from "./__tests__/helpers.ts";
import { bankMode, buildBank, loadBank, QuestionBankError, servesPlaceholders, unservable } from "./bank.ts";
import { sampleWrong } from "./seed.ts";
import { loadSyllabi, SyllabusError, syllabusFor, topicByCode } from "./syllabus.ts";
import { publicView, questionText, QuestionDraftSchema } from "./schemas.ts";

describe("the syllabus files", () => {
  const all = loadSyllabi();
  it("cover Mathematics and Biology for WAEC and JAMB, with at least 6 topics each", () => {
    for (const exam of ["waec", "jamb"] as const) {
      for (const subject of ["mathematics", "biology"] as const) {
        const s = syllabusFor(all, exam, subject);
        expect(s, `${exam} ${subject}`).toBeDefined();
        expect(s!.topics.length).toBeGreaterThanOrEqual(6);
      }
    }
  });
  it("hold names, codes and source URLs only, and every code is unique", () => {
    const codes = all.flatMap((s) => s.topics.map((t) => t.code));
    expect(new Set(codes).size).toBe(codes.length);
    for (const t of all.flatMap((s) => s.topics)) expect(Object.keys(t).sort()).toEqual(["code", "name", "sourceUrl"]);
    expect(topicByCode(all, "WAEC-MATH-01")?.name).toBe("Number bases");
  });
  it("record when they were accessed", () => {
    for (const s of all) expect(s.accessedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("refuse a malformed file, naming it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seance-syl-"));
    fs.mkdirSync(path.join(dir, "syllabus"));
    fs.writeFileSync(path.join(dir, "syllabus", "waec-mathematics.json"), JSON.stringify({ exam: "waec", subject: "mathematics", topics: [] }));
    expect(() => loadSyllabi(dir)).toThrow(SyllabusError);
    expect(() => loadSyllabi(dir)).toThrow(/waec-mathematics\.json/);
  });
});

describe("the bank loader", () => {
  it("serves a verified question and refuses an unverified one, with the reason", () => {
    const good = question();
    const bank = buildBank([{ file: "a.json", data: [good, question({ verified: false }), question({ provenance: undefined })] }], "live");
    expect(bank.questions.map((q) => q.id)).toEqual([good.id]);
    expect(bank.rejected.map((r) => r.reason)).toEqual(["not verified", "not verified"]);
    expect(bank.get(good.id).id).toBe(good.id);
    expect(() => bank.get("q-missing-0001")).toThrow(QuestionBankError);
  });

  it("refuses placeholder questions in live mode and serves them in fake mode", () => {
    const fake = question({ provenance: { ...PROVENANCE, provider: "fake" } });
    expect(buildBank([{ file: "a.json", data: [fake] }], "live").rejected[0]?.reason).toMatch(/placeholder/);
    expect(buildBank([{ file: "a.json", data: [fake] }], "fake").questions).toHaveLength(1);
  });

  it("never serves a JAMB short or numeric question, since the UTME is all multiple choice, and serves WAEC's (D-174)", () => {
    const jamb = { exam: "jamb" as const, topicCode: "JAMB-MATH-01" };
    const bank = buildBank(
      [{ file: "a.json", data: [question({ ...jamb, id: "q-jamb-math-01-001" }), numeric({ ...jamb, id: "q-jamb-math-01-002" }), numeric({ id: "q-waec-math-01-002" }), question({ ...jamb, id: "q-jamb-math-01-003", kind: "short", options: undefined, key: "eleven" })] }],
      "live",
    );
    expect(bank.questions.map((q) => q.id)).toEqual(["q-jamb-math-01-001", "q-waec-math-01-002"]);
    expect(bank.rejected.map((r) => r.reason)).toEqual(["JAMB does not ask numeric questions", "JAMB does not ask short questions"]);
  });

  it("says it serves placeholders only when the questions it serves are placeholders, not because the provider is fake", () => {
    const real = question({ id: "q-waec-math-01-001" });
    const fake = question({ id: "q-waec-math-02-001", topicCode: "WAEC-MATH-02", provenance: { ...PROVENANCE, provider: "fake" } });
    // Fake mode with only real questions in the bank: the real questions are served, with no placeholder notice.
    const realOnly = buildBank([{ file: "a.json", data: [real] }], "fake");
    expect(realOnly.placeholder).toBe(false);
    expect(servesPlaceholders(realOnly, { topics: ["WAEC-MATH-01"] })).toBe(false);
    const mixed = buildBank([{ file: "a.json", data: [real, fake] }], "fake");
    expect(mixed.placeholder).toBe(true);
    expect(servesPlaceholders(mixed, { topics: ["WAEC-MATH-01"] })).toBe(false);
    expect(servesPlaceholders(mixed, { topics: ["WAEC-MATH-01", "WAEC-MATH-02"] })).toBe(true);
    expect(servesPlaceholders(mixed, { ids: [real.id] })).toBe(false);
    expect(servesPlaceholders(mixed, { ids: [real.id, fake.id, "q-missing-0001"] })).toBe(true);
    // Live mode never serves a placeholder at all.
    expect(buildBank([{ file: "a.json", data: [real, fake] }], "live").placeholder).toBe(false);
  });

  it("refuses an invalid question, a duplicate ID, and a key that is not one of the options", () => {
    const a = question();
    const bank = buildBank([{ file: "a.json", data: [a, { ...a }, question({ key: "E" }), question({ options: ["1", "1", "2", "3"] }), { nonsense: true }] }], "live");
    expect(bank.questions).toHaveLength(1);
    expect(bank.rejected).toHaveLength(4);
  });

  it("looks questions up by topic and lists the topics that have any", () => {
    const bank = buildBank([{ file: "a.json", data: [question(), question({ topicCode: "WAEC-MATH-02" }), question({ topicCode: "JAMB-MATH-01", exam: "jamb" })] }], "live");
    expect(bank.forTopic("WAEC-MATH-02")).toHaveLength(1);
    expect(bank.topicsWithQuestions("waec", "mathematics")).toEqual(["WAEC-MATH-01", "WAEC-MATH-02"]);
  });

  it("reads a folder and skips an unreadable file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seance-bank-"));
    fs.mkdirSync(path.join(dir, "bank", "waec-mathematics"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bank", "waec-mathematics", "WAEC-MATH-01.json"), JSON.stringify([question()]));
    fs.writeFileSync(path.join(dir, "bank", "waec-mathematics", "broken.json"), "{not json");
    expect(loadBank("live", dir).questions).toHaveLength(1);
    expect(loadBank("live", path.join(dir, "empty")).questions).toHaveLength(0);
  });
});

describe("questions as the student sees them", () => {
  it("never carry the key or the explanation", () => {
    const q = buildBank([{ file: "a.json", data: [question()] }], "live").questions[0]!;
    const view = publicView(q);
    expect(JSON.stringify(view)).not.toContain(q.explanation);
    expect(view).not.toHaveProperty("key");
    expect(view).not.toHaveProperty("explanation");
  });
  it("are said from the stem and options, in code", () => {
    const q = buildBank([{ file: "a.json", data: [question({ stem: "What is 3 + 4?" })] }], "live").questions[0]!;
    expect(questionText(q)).toBe("What is 3 + 4? A, 5. B, 7. C, 9. D, 12.");
    const n = buildBank([{ file: "a.json", data: [numeric({ unit: "cm" })] }], "live").questions[0]!;
    expect(questionText(n)).toMatch(/Give your answer in cm\.$/);
  });
});

describe("question drafts", () => {
  const base = { kind: "numeric", stem: "What is 3 + 4?", key: "7", explanation: "Add them: seven.", difficulty: 1 };
  it("accept a valid numeric draft and reject a bad key, calc or unit placement", () => {
    expect(QuestionDraftSchema.safeParse(base).success).toBe(true);
    expect(QuestionDraftSchema.safeParse({ ...base, key: "seven" }).success).toBe(false);
    expect(QuestionDraftSchema.safeParse({ ...base, calc: "3 +" }).success).toBe(false);
    expect(QuestionDraftSchema.safeParse({ ...base, kind: "short", unit: "cm" }).success).toBe(false);
    expect(QuestionDraftSchema.safeParse({ ...base, kind: "mcq", key: "B" }).success).toBe(false);
  });
});

describe("the bank after the review (D-168)", () => {
  it("lists an unreadable file and a file that isn't a list, instead of dropping them quietly", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seance-bank-"));
    fs.mkdirSync(path.join(dir, "bank", "waec-mathematics"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bank", "waec-mathematics", "broken.json"), "{not json");
    fs.writeFileSync(path.join(dir, "bank", "waec-mathematics", "object.json"), JSON.stringify({ id: "x" }));
    const bank = loadBank("live", dir);
    expect(bank.rejected.map((r) => [r.file, r.reason])).toEqual([
      ["waec-mathematics/broken.json", "not a JSON list of questions"],
      ["waec-mathematics/object.json", "not a JSON list of questions"],
    ]);
  });

  it("never serves a question the output filter would silence, or one that asks for a personal detail", () => {
    const filtered = question({ stem: "Which hormone triggers secondary sexual characteristics in children at puberty?", options: ["Insulin", "Testosterone", "Thyroxine", "Adrenaline"] });
    const asking = question({ stem: "Before we start, what is your name and which school do you attend?" });
    const fine = question({ stem: "Which hormone triggers secondary sexual characteristics at puberty?", options: ["Insulin", "Testosterone", "Thyroxine", "Adrenaline"] });
    const bank = buildBank([{ file: "t.json", data: [filtered, asking, fine] }], "live");
    expect(bank.questions.map((q) => q.id)).toEqual([fine.id]);
    expect(bank.rejected.map((r) => r.reason)).toEqual(["fails the output filter", "asks for a personal detail"]);
    expect(unservable(filtered)).toBe("fails the output filter");
  });

  it("is fake or live by the server's rule: a key for a vendor Séance may not use leaves it fake", () => {
    expect(bankMode({ OPENAI_API_KEY: "sk-test" } as unknown as NodeJS.ProcessEnv)).toBe("fake");
    expect(bankMode({ ANTHROPIC_API_KEY: "sk-ant-test" } as unknown as NodeJS.ProcessEnv)).toBe("live");
    expect(bankMode({ ANTHROPIC_API_KEY: "sk-ant-test", OSSUARY_PROVIDER: "fake" } as unknown as NodeJS.ProcessEnv)).toBe("fake");
    expect(bankMode({ OSSUARY_PROVIDER: "live" } as unknown as NodeJS.ProcessEnv)).toBe("live");
    expect(bankMode({} as unknown as NodeJS.ProcessEnv)).toBe("fake");
  });
});

describe("the sample scorecard's wrong answers", () => {
  it("work a fraction or decimal key exactly, never NaN", () => {
    expect(sampleWrong({ kind: "numeric", key: "3/4" })).toBe("1.75");
    expect(sampleWrong({ kind: "numeric", key: "12" })).toBe("13");
    expect(sampleWrong({ kind: "mcq", key: "A" })).toBe("B");
    expect(sampleWrong({ kind: "short", key: "photosynthesis" })).toBe("I'm not sure");
  });
});
