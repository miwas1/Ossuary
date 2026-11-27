// scripts/make-bank.ts: the question-bank pipeline. For each chosen topic, Sonnet writes a question, Haiku solves it
// without seeing the key, numbers are checked in code, and a question is kept only if they agree (a disagreement is
// revised once, then dropped). Run: pnpm --filter seance bank --exam waec --subject mathematics --topics 6 --n 15
//   --fake          placeholder questions on the fake provider (no key), tagged provider: fake
//   --topics        codes (comma separated), "all", or a number N for the first N topics (default 6)
//   --n             verified questions wanted per topic (default 15)
//   --budget-usd    spend cap for a live run (default 5)
// Without --fake it needs ANTHROPIC_API_KEY (Prompt E, docs/open-questions.md). The bank folder is rewritten
// topic by topic; dropped questions are counted in the log and never stored.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Budget, createDb, createGateway, fakeModelRegister, loadProduct, type ScopedGateway } from "@ossuary/skeleton";
import { unservable } from "../src/domain/bank.ts";
import { makeTopic, type Agents } from "../src/domain/bank-pipeline.ts";
import { dataDir } from "../src/domain/paths.ts";
import { GRADE_SYSTEM, SOLVE_SYSTEM, WRITE_SYSTEM } from "../src/domain/prompts.ts";
import { QuestionDraftSchema, SUBJECTS, EXAMS, type Exam, type Subject } from "../src/domain/schemas.ts";
import { loadSyllabi, syllabusFor } from "../src/domain/syllabus.ts";
import { fakeProvider } from "../src/fake.ts";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function args(argv: string[]) {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = true;
    else {
      out[a.slice(2)] = next;
      i++;
    }
  }
  return out;
}

const SolveOut = z.object({ answer: z.string().max(400) });
const GradeOut = z.object({ verdict: z.enum(["correct", "partly", "wrong"]) });

async function main() {
  const a = args(process.argv.slice(2));
  const exam = String(a.exam ?? "") as Exam;
  const subject = String(a.subject ?? "") as Subject;
  if (!EXAMS.includes(exam) || !SUBJECTS.includes(subject)) throw new Error(`usage: --exam ${EXAMS.join("|")} --subject ${SUBJECTS.join("|")} [--topics N|all|CODE,CODE] [--n 15] [--fake]`);
  const fake = a.fake === true;
  if (!fake && !process.env.ANTHROPIC_API_KEY) throw new Error("no ANTHROPIC_API_KEY: set it, or pass --fake for a placeholder bank on the fake provider");
  const n = Number(a.n ?? 15);
  const syllabus = syllabusFor(loadSyllabi(), exam, subject);
  if (!syllabus) throw new Error(`no syllabus for ${exam} ${subject}`);
  const want = String(a.topics ?? "6");
  const topics = want === "all" ? syllabus.topics : /^\d+$/.test(want) ? syllabus.topics.slice(0, Number(want)) : syllabus.topics.filter((t) => want.split(",").includes(t.code));
  if (topics.length === 0) throw new Error(`no topic matches --topics ${want}`);

  const loaded = loadProduct(APP, fake ? { models: fakeModelRegister() } : {});
  const db = await createDb("pglite://memory");
  await db.migrate();
  const env = process.env;
  const gateway = fake ? createGateway({ models: loaded.models, db, providers: [fakeProvider()], vendorAdapters: false, env }) : createGateway({ models: loaded.models, db, env });
  const budgetUsd = Number(a["budget-usd"] ?? 5);
  const scopeFor = (stepName: "bank_write" | "bank_solve"): ScopedGateway =>
    gateway.scope({
      appId: loaded.product.id,
      workspaceId: "bank-cli",
      workspaceCapUsd: budgetUsd,
      routing: loaded.routing,
      stepName,
      ...(loaded.product.models ? { allow: loaded.product.models } : {}),
      budget: new Budget({ steps: 1_000_000, tokens: 1_000_000_000, activeMs: 6 * 3600_000, spendMicros: Math.round(budgetUsd * 1_000_000) }),
    });
  const writer = scopeFor("bank_write");
  const solver = scopeFor("bank_solve");
  const agents: Agents = {
    async write(req) {
      const turn = JSON.stringify({ exam: req.exam, subject: req.subject, topic: req.topic, kind: req.kind, difficulty: req.difficulty, slot: req.slot, ...(req.revise ? { revise: req.revise } : {}) });
      return (await writer.call({ system: WRITE_SYSTEM, turn: [{ role: "user", content: turn }], schema: QuestionDraftSchema })).value;
    },
    async solve(view) {
      return (await solver.call({ system: SOLVE_SYSTEM, turn: [{ role: "user", content: JSON.stringify(view) }], schema: SolveOut })).value.answer;
    },
    async gradeShort(q, answer) {
      const r = await solver.call({ system: GRADE_SYSTEM, turn: [{ role: "user", content: JSON.stringify({ question: q.stem, key: q.key, accepted: q.accepted ?? [], answer }) }], schema: GradeOut });
      return r.value.verdict === "correct";
    },
  };

  const outDir = path.join(dataDir(), "bank", `${exam}-${subject}`);
  fs.mkdirSync(outDir, { recursive: true });
  for (const topic of topics) {
    const { questions, report } = await makeTopic(agents, {
      exam,
      subject,
      topic,
      n,
      provider: fake ? "fake" : "live",
      // The same check the bank loader applies, so a question the app would refuse to serve is never written (D-168).
      reject: (d) => unservable(d),
    });
    fs.writeFileSync(path.join(outDir, `${topic.code}.json`), `${JSON.stringify(questions, null, 2)}\n`);
    console.log(`${topic.code}: ${report.verified} verified, ${report.dropped} dropped, ${report.revised} revised${fake ? " (placeholder, provider=fake)" : ""}`);
    if (report.verified < n) console.warn(`  ${topic.code} has only ${report.verified} of ${n} wanted questions`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
