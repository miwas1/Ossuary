// Séance's MCP tools (Requirement 25, task 8.1), beside the four standard ones. They read the syllabus and the
// verified bank, and the caller's own scorecards; nothing here starts a session or calls a model. `run` grades a
// finished set of answers (the pattern's task step, D-167), so a caller can practise with practice_quiz and check
// itself with run. An MCP caller has its own workspace (`mcp:<caller>`): a browser's practice is never readable
// here, and no tool sends a scorecard to anyone else (R2, D-144).
import { McpToolError, type McpAppTool } from "@ossuary/skeleton";
import { z } from "zod";
import { isPlaceholder } from "./bank.ts";
import { candidates } from "./choose.ts";
import { deps } from "./deps.ts";
import { ExamSchema, publicView, questionText, SubjectSchema, type Exam, type Subject } from "./schemas.ts";
import { MAX_GRADED } from "./steps/grade.ts";
import { ScorecardSchema } from "./session.ts";
import { getScorecard } from "./store/index.ts";
import { syllabi, syllabusFor, topicByCode } from "./syllabus.ts";

const EXAM_NAMES: Record<Exam, string> = { waec: "WAEC (SSCE)", jamb: "JAMB (UTME)" };
const SUBJECT_NAMES: Record<Subject, string> = { mathematics: "Mathematics", biology: "Biology" };
const PLACEHOLDER_NOTE = "This server runs on placeholder questions (simple sums) until the real bank is generated.";

const Cited = z.object({ code: z.string(), name: z.string(), sourceUrl: z.string() });
const ListOut = z.object({
  exams: z.array(z.object({ exam: ExamSchema, name: z.string(), subjects: z.array(z.object({ subject: SubjectSchema, name: z.string(), topics: z.number().int() })) })),
  placeholder: z.boolean(),
});
const TopicsOut = z.object({ exam: ExamSchema, subject: SubjectSchema, syllabusVersion: z.string(), sourceUrl: z.string(), topics: z.array(Cited.extend({ questions: z.number().int() })) });
const QuizIn = z.object({
  exam: ExamSchema,
  subject: SubjectSchema,
  topics: z.array(z.string().max(30)).min(1).max(8).optional(),
  count: z.number().int().min(1).max(10).default(5),
  exclude: z.array(z.string().max(80)).max(200).optional(),
});
const QuizOut = z.object({
  questions: z.array(z.object({ questionId: z.string(), topic: Cited, kind: z.enum(["mcq", "numeric", "short"]), text: z.string(), options: z.array(z.string()).optional(), unit: z.string().optional() })),
  placeholder: z.boolean(),
  note: z.string(),
});
const CardOut = z.object({ taskId: z.string(), scorecard: ScorecardSchema });

function syllabusOrRefuse(exam: Exam, subject: Subject) {
  const s = syllabusFor(syllabi(), exam, subject);
  if (!s) throw new McpToolError(`there is no ${exam} ${subject} syllabus`);
  return s;
}

export function seanceTools(): Record<string, McpAppTool> {
  return {
    list_subjects: {
      description: "List the exams (WAEC, JAMB) and subjects Séance can practise, with how many syllabus topics have verified questions.",
      input: z.object({}),
      output: ListOut,
      async run() {
        const bank = (await deps()).bank();
        const exams = new Map<Exam, z.infer<typeof ListOut>["exams"][number]>();
        for (const s of syllabi()) {
          const n = bank.topicsWithQuestions(s.exam, s.subject).length;
          if (n === 0) continue;
          const e = exams.get(s.exam) ?? { exam: s.exam, name: EXAM_NAMES[s.exam], subjects: [] };
          e.subjects.push({ subject: s.subject, name: SUBJECT_NAMES[s.subject], topics: n });
          exams.set(s.exam, e);
        }
        return { exams: [...exams.values()], placeholder: bank.placeholder };
      },
    } as McpAppTool,
    get_topics: {
      description: "The syllabus topics of one exam and subject: code, name, the official source and how many verified questions each has. Topic names and codes only; no syllabus text is copied.",
      input: z.object({ exam: ExamSchema, subject: SubjectSchema }),
      output: TopicsOut,
      async run(input: { exam: Exam; subject: Subject }) {
        const s = syllabusOrRefuse(input.exam, input.subject);
        const bank = (await deps()).bank();
        return {
          exam: s.exam,
          subject: s.subject,
          syllabusVersion: s.syllabusVersion,
          sourceUrl: s.sourceUrl,
          topics: s.topics.map((t) => ({ code: t.code, name: t.name, sourceUrl: t.sourceUrl, questions: bank.forTopic(t.code).length })),
        };
      },
    } as McpAppTool,
    practice_quiz: {
      description: `Up to 10 original, verified practice questions on chosen topics (all topics when none are named), as text. Answers are never included: send your answers to run as {"answers": [{"questionId", "answer"}]} (at most ${MAX_GRADED}) to have them marked. Pass exclude with IDs you have seen to get new ones.`,
      input: QuizIn,
      output: QuizOut,
      async run(raw: unknown) {
        const input = QuizIn.parse(raw);
        const s = syllabusOrRefuse(input.exam, input.subject);
        const bank = (await deps()).bank();
        const have = new Set(bank.topicsWithQuestions(input.exam, input.subject));
        const known = new Set(s.topics.map((t) => t.code));
        const topics = input.topics ?? s.topics.map((t) => t.code).filter((c) => have.has(c));
        const unknown = topics.filter((c) => !known.has(c));
        if (unknown.length) throw new McpToolError(`not topics of this syllabus: ${unknown.join(", ")}. Use get_topics for the codes.`);
        const picked = candidates(bank, {}, input.exclude ?? [], topics.filter((c) => have.has(c)), input.count, Math.max(1, Math.ceil(input.count / Math.max(1, topics.length))), { spread: true });
        const placeholder = picked.some(isPlaceholder);
        return {
          questions: picked.map((q) => {
            const t = topicByCode(syllabi(), q.topicCode);
            const v = publicView(q);
            return { questionId: q.id, topic: { code: q.topicCode, name: t?.name ?? q.topicCode, sourceUrl: t?.sourceUrl ?? "" }, kind: q.kind, text: questionText(q), ...(v.options ? { options: v.options } : {}), ...(v.unit ? { unit: v.unit } : {}) };
          }),
          placeholder,
          note: `${picked.length < input.count ? "There are no more unseen questions for these topics. " : ""}Practice only: nothing is shared.${placeholder ? ` ${PLACEHOLDER_NOTE}` : ""}`,
        };
      },
    } as McpAppTool,
    get_scorecard: {
      description: "Read a scorecard that run made for this MCP caller: the score per topic, each missed question with its answer, explanation and syllabus topic, and three topics to study next. Practice in a browser can't be read here.",
      input: z.object({ taskId: z.string().min(1).max(100) }),
      output: CardOut,
      async run(input: { taskId: string }, ctx) {
        const db = await (await deps()).db();
        const card = await getScorecard(db, input.taskId, ctx.workspaceId);
        if (!card) throw new McpToolError(`no scorecard ${input.taskId} for this MCP caller. Scorecards are kept for 7 days, and only run makes them here.`);
        return { taskId: input.taskId, scorecard: card.body };
      },
    } as McpAppTool,
  };
}
