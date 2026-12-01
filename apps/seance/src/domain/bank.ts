// The verified question bank (Requirement 9). The loader serves a question only if it carries `verified: true` and a
// verification record, and refuses fake placeholders in live mode, so nothing unchecked reaches a student.
// `buildBank` is pure; `loadBank` reads data/bank/**.
import path from "node:path";
import { appProviderMode, files, filterOutput } from "@ossuary/skeleton";
import { kindAllowed } from "./bank-quality.ts";
import { dataDir } from "./paths.ts";
import { asksForPersonalDetails } from "./personal.ts";
import { QuestionSchema, questionText, StoredQuestionSchema, type Exam, type Question, type Subject } from "./schemas.ts";

export type BankMode = "live" | "fake";

/** A bank with no servable question for a topic, or a question that isn't in it. Names the topic. */
export class QuestionBankError extends Error {
  readonly topic: string | undefined;
  constructor(message: string, topic?: string) {
    super(message);
    this.name = "QuestionBankError";
    this.topic = topic;
  }
}

export interface Rejected {
  file: string;
  id: string;
  reason: string;
}

export interface Bank {
  readonly mode: BankMode;
  /**
   * True when the bank serves placeholder questions (the fake provider's simple sums, provider "fake"). A bank in fake
   * mode that holds only real, live-generated questions serves those, so this is false for it: the screens' placeholder
   * notice follows what is served, not the provider mode.
   */
  readonly placeholder: boolean;
  readonly questions: readonly Question[];
  readonly rejected: readonly Rejected[];
  /** The one servable question with this ID; throws QuestionBankError if there isn't one. */
  get(id: string): Question;
  has(id: string): boolean;
  forTopic(code: string): Question[];
  /** Topic codes that have at least one servable question for the exam and subject. */
  topicsWithQuestions(exam: Exam, subject: Subject): string[];
}

/** The vendors product.yaml's `models` block allows: a key for any other vendor never makes Séance live. */
export const ALLOWED_VENDORS: readonly string[] = ["anthropic"];

/**
 * Fake or live, by the same rule as the server (`appProviderMode`): OSSUARY_PROVIDER wins, else live only on a key
 * for an allowed vendor. An OpenAI key alone leaves the server on the fake provider, so the bank serves placeholders
 * too (D-168). The server binds its own mode; this is for runs with nothing bound.
 */
export const bankMode = (env: NodeJS.ProcessEnv = process.env): BankMode => appProviderMode(env, ALLOWED_VENDORS);

/**
 * Why a question that passed its schema may still not be served: everything a student sees or hears from it (the
 * question as said, the answer and the explanation on the scorecard) must pass the output filter, because fixed text
 * that fails it is dropped silently at speaking time, and must not ask for a personal detail (P5-3).
 */
export function unservable(q: Pick<Question, "stem" | "options" | "kind" | "unit" | "key" | "accepted" | "explanation">): string | undefined {
  const shown = [questionText(q), q.key, ...(q.accepted ?? []), q.explanation];
  if (shown.some((t) => !filterOutput(t).ok)) return "fails the output filter";
  if (asksForPersonalDetails(questionText(q))) return "asks for a personal detail";
  return undefined;
}

/** Keep only what may be served in this mode. Anything else is listed in `rejected`, never returned. */
export function buildBank(files: readonly { file: string; data: unknown }[], mode: BankMode): Bank {
  const questions: Question[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  for (const { file, data } of files) {
    if (!Array.isArray(data)) {
      rejected.push({ file, id: "(file)", reason: "not a JSON list of questions" });
      continue;
    }
    for (const raw of data) {
      const id = typeof raw === "object" && raw && "id" in raw ? String((raw as { id: unknown }).id) : "(no id)";
      const stored = StoredQuestionSchema.safeParse(raw);
      if (!stored.success) {
        rejected.push({ file, id, reason: `invalid: ${stored.error.issues[0]?.path.join(".")} ${stored.error.issues[0]?.message}` });
        continue;
      }
      if (!stored.data.verified || !stored.data.provenance) {
        rejected.push({ file, id, reason: "not verified" });
        continue;
      }
      const q = QuestionSchema.safeParse(stored.data);
      if (!q.success) {
        rejected.push({ file, id, reason: "no verification record" });
        continue;
      }
      if (q.data.provenance.provider === "fake" && mode === "live") {
        rejected.push({ file, id, reason: "placeholder question in live mode" });
        continue;
      }
      // JAMB's UTME is all multiple choice: a short or numeric question is never served for it (D-174).
      if (!kindAllowed(q.data.exam, q.data.kind)) {
        rejected.push({ file, id, reason: `${q.data.exam.toUpperCase()} does not ask ${q.data.kind} questions` });
        continue;
      }
      if (seen.has(q.data.id)) {
        rejected.push({ file, id, reason: "duplicate id" });
        continue;
      }
      const why = unservable(q.data);
      if (why) {
        rejected.push({ file, id, reason: why });
        continue;
      }
      seen.add(q.data.id);
      questions.push(q.data);
    }
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  return {
    mode,
    placeholder: questions.some(isPlaceholder),
    questions,
    rejected,
    get(id) {
      const q = byId.get(id);
      if (!q) throw new QuestionBankError(`question ${id} is not in the verified bank`);
      return q;
    },
    has: (id) => byId.has(id),
    forTopic: (code) => questions.filter((q) => q.topicCode === code),
    topicsWithQuestions: (exam, subject) => [...new Set(questions.filter((q) => q.exam === exam && q.subject === subject).map((q) => q.topicCode))].sort(),
  };
}

/** A placeholder question: written on the fake provider. */
export const isPlaceholder = (q: Pick<Question, "provenance">): boolean => q.provenance.provider === "fake";

/**
 * Whether what a session or a quiz serves is placeholders: any of the given questions (by ID), or any question of the
 * given topics when no IDs are given. IDs not in the bank are ignored.
 */
export function servesPlaceholders(bank: Pick<Bank, "placeholder" | "forTopic" | "has" | "get">, o: { ids?: readonly string[]; topics?: readonly string[] }): boolean {
  if (!bank.placeholder) return false;
  if (o.ids) return o.ids.some((id) => bank.has(id) && isPlaceholder(bank.get(id)));
  return (o.topics ?? []).some((t) => bank.forTopic(t).some(isPlaceholder));
}

function readFiles(dir: string): { file: string; data: unknown }[] {
  const root = path.join(dir, "bank");
  if (!files.existsSync(root)) return [];
  const out: { file: string; data: unknown }[] = [];
  const walk = (d: string) => {
    for (const e of files.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".json")) {
        try {
          out.push({ file: path.relative(root, p), data: JSON.parse(files.readFileSync(p, "utf8")) });
        } catch {
          // Listed in `rejected` by buildBank, so a corrupt file shows up rather than quietly emptying a topic.
          out.push({ file: path.relative(root, p), data: null });
        }
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

export function loadBank(mode: BankMode = bankMode(), dir: string = dataDir()): Bank {
  return buildBank(readFiles(dir), mode);
}

let cached: Bank | undefined;
export const bank = (mode: BankMode = bankMode()): Bank => (cached?.mode === mode ? cached : (cached = loadBank(mode)));
