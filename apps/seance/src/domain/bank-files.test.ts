// D-172, D-174: the stored bank in data/bank, checked the way `make-bank --clean` checks it. A failure here names the
// question; fix it with `pnpm --filter seance bank --exam <exam> --subject <subject> --clean` (and --top-up).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildBank } from "./bank.ts";
import { bankProblems, KEY_SHARE, keyShares, OPTION_LETTERS } from "./bank-quality.ts";
import { dataDir } from "./paths.ts";
import { StoredQuestionSchema, type StoredQuestion } from "./schemas.ts";
import { loadSyllabi } from "./syllabus.ts";

const root = path.join(dataDir(), "bank");
const stored: { file: string; data: unknown }[] = fs
  .readdirSync(root)
  .flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => path.join(d, f)))
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((file) => ({ file, data: JSON.parse(fs.readFileSync(path.join(root, file), "utf8")) as unknown }));
const questions: StoredQuestion[] = stored.flatMap((s) => (s.data as unknown[]).map((q) => StoredQuestionSchema.parse(q)));

/** Questions a topic needs (Requirement 8). */
const PER_TOPIC = 15;

describe("the stored bank", () => {
  it("passes the bank check: explanations, kinds, near-duplicates and the spread of keys", () => {
    expect(bankProblems(questions)).toEqual([]);
  });

  it("asks JAMB only multiple choice", () => {
    const jamb = questions.filter((q) => q.exam === "jamb");
    expect(jamb.length).toBeGreaterThan(0);
    expect(jamb.filter((q) => q.kind !== "mcq").map((q) => q.id)).toEqual([]);
  });

  it("spreads the keys over A to D", () => {
    const shares = keyShares(questions);
    for (const l of OPTION_LETTERS) {
      expect(shares[l], l).toBeGreaterThanOrEqual(KEY_SHARE.min);
      expect(shares[l], l).toBeLessThanOrEqual(KEY_SHARE.max);
    }
  });

  it(`holds at least ${PER_TOPIC} questions on every syllabus topic`, () => {
    const short = loadSyllabi()
      .flatMap((s) => s.topics)
      .map((t) => ({ code: t.code, n: questions.filter((q) => q.topicCode === t.code).length }))
      .filter((t) => t.n < PER_TOPIC);
    expect(short).toEqual([]);
  });

  it("serves every stored question in live mode", () => {
    const bank = buildBank(stored, "live");
    expect(bank.rejected).toEqual([]);
    expect(bank.questions).toHaveLength(questions.length);
  });
});
