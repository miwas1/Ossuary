// scripts/make-bank.ts: the question-bank pipeline. For each chosen topic, Haiku writes a question, Haiku solves it in a separate call
// without seeing the key, numbers are checked in code, and a question is kept only if they agree (a disagreement is
// revised once, then dropped). Run: pnpm --filter seance bank --exam waec --subject mathematics --topics 6 --n 15
//   --fake          placeholder questions on the fake provider (no key), tagged provider: fake
//   --topics        codes (comma separated), "all", or a number N for the first N topics (default 6)
//   --n             verified questions wanted per topic (default 15)
//   --budget-usd    spend cap for a live run (default 5)
//   --skip-done     leave a topic alone when its file already has --n live questions
//   --top-up        keep a topic's live questions and write only the ones it is short of
//   --clean         no model calls: remove letter labels from options and drop near-duplicates in place (D-172)
// Without --fake or --clean it needs ANTHROPIC_API_KEY (Prompt E, docs/open-questions.md). The bank folder is
// rewritten topic by topic; dropped questions are counted in the log, with why, and never stored.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Budget, createDb, createGateway, fakeModelRegister, loadProduct, type ScopedGateway } from "@ossuary/skeleton";
import { unservable } from "../src/domain/bank.ts";
import { cleanTopic, makeTopic, type Agents } from "../src/domain/bank-pipeline.ts";
import { dataDir } from "../src/domain/paths.ts";
import { GRADE_SYSTEM, SOLVE_SYSTEM, WRITE_SYSTEM } from "../src/domain/prompts.ts";
import { QuestionDraftSchema, StoredQuestionSchema, SUBJECTS, EXAMS, type Exam, type StoredQuestion, type Subject } from "../src/domain/schemas.ts";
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

/** A bank file's questions that still read as stored questions; none when it is missing or unreadable. */
function readTopic(file: string): StoredQuestion[] {
  try {
    const rows = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return Array.isArray(rows) ? rows.flatMap((r) => (StoredQuestionSchema.safeParse(r).success ? [StoredQuestionSchema.parse(r)] : [])) : [];
  } catch {
    return [];
  }
}
const live = (qs: readonly StoredQuestion[]) => qs.filter((q) => q.provenance?.provider === "live");
/** How many live (not placeholder) questions a bank file holds; 0 when it is missing or unreadable. */
const liveCount = (file: string) => live(readTopic(file)).length;
const write = (file: string, qs: readonly StoredQuestion[]) => fs.writeFileSync(file, `${JSON.stringify(qs, null, 2)}\n`);

const SolveOut = z.object({ answer: z.string().max(400) });
const GradeOut = z.object({ verdict: z.enum(["correct", "partly", "wrong"]) });

async function main() {
  const a = args(process.argv.slice(2));
  const exam = String(a.exam ?? "") as Exam;
  const subject = String(a.subject ?? "") as Subject;
  if (!EXAMS.includes(exam) || !SUBJECTS.includes(subject)) throw new Error(`usage: --exam ${EXAMS.join("|")} --subject ${SUBJECTS.join("|")} [--topics N|all|CODE,CODE] [--n 15] [--fake]`);
  const fake = a.fake === true;
  if (a.clean === true) {
    // No model calls: tidy what is stored. Marking is by position, so removing labels changes no answer.
    const outDir = path.join(dataDir(), "bank", `${exam}-${subject}`);
    for (const file of fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => f.endsWith(".json")).sort() : []) {
      const { kept, relabelled, duplicates } = cleanTopic(readTopic(path.join(outDir, file)));
      write(path.join(outDir, file), kept);
      console.log(`${file.replace(/\.json$/, "")}: ${kept.length} kept, ${relabelled} relabelled, ${duplicates} near-duplicates dropped`);
    }
    return;
  }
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

  // Provenance records the tiers routing.yaml gives the two steps, never a model name (MODEL-07).
  const tierOf = (step: "bank_write" | "bank_solve") => {
    const entry = loaded.routing.steps[step];
    const tier = entry && "tier" in entry ? entry.tier : undefined;
    if (tier !== "small" && tier !== "mid") throw new Error(`routing.yaml: ${step} must be on tier small or mid`);
    return tier;
  };
  const tiers = { writer: tierOf("bank_write"), solver: tierOf("bank_solve") };

  const outDir = path.join(dataDir(), "bank", `${exam}-${subject}`);
  fs.mkdirSync(outDir, { recursive: true });
  for (const topic of topics) {
    const file = path.join(outDir, `${topic.code}.json`);
    if (a["skip-done"] === true && liveCount(file) >= n) {
      console.log(`${topic.code}: already has ${n} live questions, skipped`);
      continue;
    }
    const existing = a["top-up"] === true && !fake ? cleanTopic(live(readTopic(file))).kept : [];
    const { questions, report } = await makeTopic(agents, {
      exam,
      subject,
      topic,
      n,
      provider: fake ? "fake" : "live",
      // The same check the bank loader applies, so a question the app would refuse to serve is never written (D-168).
      reject: (d) => unservable(d),
      tiers,
      existing,
    });
    // A live topic that came out short never replaces a fuller live file from an earlier run.
    if (!fake && liveCount(file) > questions.length) console.warn(`  ${topic.code}: kept the earlier file, which has more live questions`);
    else write(file, questions);
    const why = Object.entries(report.reasons).map(([r, c]) => `${c} ${r}`).join("; ");
    console.log(`${topic.code}: ${report.verified} verified, ${report.dropped} dropped${why ? ` (${why})` : ""}, ${report.revised} revised${fake ? " (placeholder, provider=fake)" : ""}`);
    if (questions.length < n) console.warn(`  ${topic.code} has only ${questions.length} of ${n} wanted questions`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
