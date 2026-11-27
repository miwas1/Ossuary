// Séance's data shapes, as Zod schemas (Zod at every boundary). Pure: no I/O.
import { z } from "zod";
import { evalExpression, parseRational } from "./rational.ts";

export const EXAMS = ["waec", "jamb"] as const;
export const SUBJECTS = ["mathematics", "biology"] as const;
export const ExamSchema = z.enum(EXAMS);
export const SubjectSchema = z.enum(SUBJECTS);
export type Exam = z.infer<typeof ExamSchema>;
export type Subject = z.infer<typeof SubjectSchema>;

export const TOPIC_CODE = /^[A-Z]+-[A-Z]+-\d{2}$/;

/** A syllabus topic: a name, a code and where it came from. Nothing is copied from a syllabus text. */
export const TopicSchema = z.object({ code: z.string().regex(TOPIC_CODE), name: z.string().min(2).max(120), sourceUrl: z.url() });
export type Topic = z.infer<typeof TopicSchema>;

export const SyllabusSchema = z
  .object({
    exam: ExamSchema,
    subject: SubjectSchema,
    syllabusVersion: z.string().min(1),
    sourceUrl: z.url(),
    accessedOn: z.iso.date(),
    topics: z.array(TopicSchema).min(6),
  })
  .refine((s) => new Set(s.topics.map((t) => t.code)).size === s.topics.length, { message: "topic codes must be unique" });
export type Syllabus = z.infer<typeof SyllabusSchema>;

export const KindSchema = z.enum(["mcq", "numeric", "short"]);
export type Kind = z.infer<typeof KindSchema>;
export const LETTERS = ["A", "B", "C", "D"] as const;

/** The pieces a writer returns; the pipeline adds the rest. */
const QuestionBody = z.object({
  kind: KindSchema,
  stem: z.string().min(8).max(900),
  /** Exactly four, for multiple choice. */
  options: z.array(z.string().min(1).max(200)).length(4).optional(),
  /** MCQ: a letter A to D. Numeric: a number, fraction or decimal. Short: the model answer in words. */
  key: z.string().min(1).max(300),
  /** Short answers: other wordings that are right. */
  accepted: z.array(z.string().min(1).max(200)).max(8).optional(),
  /** Numeric: the unit the answer is in, if any. */
  unit: z.string().max(20).optional(),
  /** Numeric: how far a student's number may be from the key (absolute, a decimal string). Default exact. */
  tolerance: z.string().max(20).optional(),
  /** Numeric: an expression the pipeline recomputes exactly and compares with the key. */
  calc: z.string().max(200).optional(),
  explanation: z.string().min(8).max(900),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]),
});

function checkBody(q: z.infer<typeof QuestionBody>, ctx: z.RefinementCtx) {
  const bad = (message: string) => ctx.addIssue({ code: "custom", message });
  if (q.kind === "mcq") {
    if (!q.options) bad("a multiple-choice question needs four options");
    if (!(LETTERS as readonly string[]).includes(q.key)) bad("a multiple-choice key is a letter from A to D");
    if (q.options && new Set(q.options.map((o) => o.trim().toLowerCase())).size !== 4) bad("the four options must differ");
  } else if (q.options) bad("only a multiple-choice question has options");
  if (q.kind === "numeric") {
    if (!parseRational(q.key)) bad("a numeric key must be a number, a fraction or a decimal");
    if (q.tolerance !== undefined && !parseRational(q.tolerance)) bad("the tolerance must be a number");
    if (q.calc !== undefined && !evalExpression(q.calc)) bad("the calc expression can't be evaluated");
  } else if (q.unit !== undefined || q.tolerance !== undefined || q.calc !== undefined) bad("unit, tolerance and calc belong to numeric questions");
}

/** What a question writer returns. */
export const QuestionDraftSchema = QuestionBody.superRefine(checkBody);
export type QuestionDraft = z.infer<typeof QuestionDraftSchema>;

/** Who made the question and how it was checked. Model names are never stored (MODEL-07): the tier is. */
export const ProvenanceSchema = z.object({
  writer: z.enum(["small", "mid"]),
  solver: z.enum(["small", "mid"]),
  numericCheck: z.boolean(),
  revised: z.boolean(),
  provider: z.enum(["live", "fake"]),
  generatedAt: z.iso.datetime(),
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

const QuestionIds = z.object({
  id: z.string().regex(/^[A-Za-z0-9-]{6,60}$/),
  topicCode: z.string().regex(TOPIC_CODE),
  exam: ExamSchema,
  subject: SubjectSchema,
});

/** A question as stored in a bank file. Anything may be in the file; only a `Question` may be served. */
export const StoredQuestionSchema = QuestionBody.extend(QuestionIds.shape).extend({ verified: z.boolean(), provenance: ProvenanceSchema.optional() }).superRefine(checkBody);
export type StoredQuestion = z.infer<typeof StoredQuestionSchema>;

/** A question that may be served: verified, with its record. */
export const QuestionSchema = QuestionBody.extend(QuestionIds.shape).extend({ verified: z.literal(true), provenance: ProvenanceSchema }).superRefine(checkBody);
export type Question = z.infer<typeof QuestionSchema>;

/** A question as the student sees it: no key, no explanation, no accepted answers. */
export interface PublicQuestion {
  id: string;
  topicCode: string;
  kind: Kind;
  stem: string;
  options?: string[];
  unit?: string;
}
export function publicView(q: Question): PublicQuestion {
  return { id: q.id, topicCode: q.topicCode, kind: q.kind, stem: q.stem, ...(q.options ? { options: [...q.options] } : {}), ...(q.unit ? { unit: q.unit } : {}) };
}

/** The question text the examiner says, built in code from the bank so a model can't change it (P5-2). */
export function questionText(q: Pick<Question, "stem" | "options" | "kind" | "unit">): string {
  const opts = q.options ? ` ${q.options.map((o, i) => `${LETTERS[i]}, ${o}.`).join(" ")}` : "";
  const unit = q.kind === "numeric" && q.unit ? ` Give your answer in ${q.unit}.` : "";
  return `${q.stem.trim()}${opts}${unit}`;
}
