// The question-bank pipeline's logic (Requirements 7 and 8): write, solve blind, check in code, revise once, drop.
// It takes its three model actions as an interface, so tests script disagreements and the CLI wires the gateway.
import { markChoice, markNumeric, readChoice } from "./marking.ts";
import { eq, evalExpression, parseRational } from "./rational.ts";
import type { Exam, Kind, Provenance, QuestionDraft, StoredQuestion, Subject, Topic } from "./schemas.ts";

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export interface WriteRequest {
  exam: Exam;
  subject: Subject;
  topic: Topic;
  kind: Kind;
  difficulty: 1 | 2 | 3;
  /** The slot number in the topic, for the fake provider and the question ID. */
  slot: number;
  /** Set when revising: the draft and what the check found. */
  revise?: { draft: QuestionDraft; problem: string };
  /** The topic's questions so far, so the writer tests something else (D-172). */
  avoid?: string[];
  /** Which part of the topic to write about, from its name ("Indices, logarithms and surds"), turn by turn. */
  focus?: string;
  /** What kind of question to write, turn by turn, so a narrow topic still gets varied questions. */
  angle?: string;
}

/** The kinds of question the writer rotates through. */
export const ANGLES = [
  "recall of a fact, rule or definition",
  "applying it to a short problem or situation set in Nigeria",
  "choosing the correct statement among close alternatives",
  "a question that needs two steps of reasoning",
] as const;

/** The parts of a topic's name: "Indices, logarithms and surds" gives Indices, logarithms, surds. */
export function topicParts(name: string): string[] {
  const parts = name
    .split(/:|,|\band\b/)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);
  return parts.length > 0 ? parts : [name];
}

/** What the solver is shown: the stem and options, never the key. */
export interface SolveView {
  kind: Kind;
  stem: string;
  options?: readonly string[];
  unit?: string;
}

export interface Agents {
  write(req: WriteRequest): Promise<QuestionDraft>;
  solve(view: SolveView): Promise<string>;
  /** Short answers: does the solver's answer say what the key says? */
  gradeShort(q: { stem: string; key: string; accepted?: readonly string[] }, answer: string): Promise<boolean>;
}

export interface CheckResult {
  agree: boolean;
  /** True when the answer was also recomputed or compared in code, not only by a model. */
  numericCheck: boolean;
  problem?: string;
}

/** A label like "A.", "A)", "(A)" or "A:" at the start of an option. */
const LABEL = /^\s*\(?([A-Da-d])\s*[.):]\s*/;

/**
 * Options without their own letter labels: the examiner reads the letter out, so "A. 202" would be heard as "A, A.
 * 202". Labels are removed only when every option starts with its own letter in order, so "A cell wall" stays.
 */
export function cleanOptions(options: readonly string[]): string[] {
  const labelled = options.every((o, i) => LABEL.exec(o)?.[1]?.toUpperCase() === "ABCD"[i]);
  return labelled ? options.map((o) => o.replace(LABEL, "").trim()) : [...options];
}

/** A draft with its options cleaned (cleanOptions). */
export function cleanDraft<T extends { options?: string[] | undefined }>(d: T): T {
  return d.options ? { ...d, options: cleanOptions(d.options) } : d;
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);
/** Word overlap of two texts, 0 to 1 (Jaccard). */
export function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  const either = x.size + y.size - both;
  return either === 0 ? 1 : both / either;
}

/** What counts as the answer when comparing questions: the keyed option's text, or the key. */
function answerText(q: Pick<QuestionDraft, "kind" | "key" | "options">): string {
  if (q.kind === "mcq" && q.options) return q.options["ABCD".indexOf(q.key.trim().toUpperCase())] ?? q.key;
  return q.key;
}

/** Above this overlap two stems are one question whatever their answers; above SAME_ANSWER, when the answers match. */
export const NEAR_DUPLICATE = 0.85;
export const NEAR_DUPLICATE_SAME_ANSWER = 0.6;

/** True when `d` asks what one of `kept` already asks: nearly the same words, or much the same words and the same answer. */
export function nearDuplicate(d: Pick<QuestionDraft, "kind" | "stem" | "key" | "options">, kept: readonly Pick<QuestionDraft, "kind" | "stem" | "key" | "options">[]): boolean {
  const answer = norm(answerText(d));
  return kept.some((q) => {
    const o = overlap(d.stem, q.stem);
    return o >= NEAR_DUPLICATE || (o >= NEAR_DUPLICATE_SAME_ANSWER && norm(answerText(q)) === answer);
  });
}

/**
 * A topic's stored questions with option labels removed and near-duplicates dropped (the first is kept), for
 * cleaning a bank written before these checks (D-172). Marking is by position, so a relabelled question is unchanged.
 */
export function cleanTopic(questions: readonly StoredQuestion[]): { kept: StoredQuestion[]; relabelled: number; duplicates: number } {
  const kept: StoredQuestion[] = [];
  let relabelled = 0;
  let duplicates = 0;
  for (const q of questions) {
    const c = cleanDraft(q);
    if (c.options && q.options && c.options.some((o, i) => o !== q.options![i])) relabelled++;
    if (nearDuplicate(c, kept)) duplicates++;
    else kept.push(c);
  }
  return { kept, relabelled, duplicates };
}

const view = (d: QuestionDraft): SolveView => ({ kind: d.kind, stem: d.stem, ...(d.options ? { options: d.options } : {}), ...(d.unit ? { unit: d.unit } : {}) });

/** Compare a draft with what the blind solver said. Letters and numbers are compared in code. */
export async function check(agents: Agents, d: QuestionDraft, solverAnswer: string): Promise<CheckResult> {
  if (d.kind === "mcq") {
    const got = readChoice(solverAnswer, d.options).letter;
    return got === d.key ? { agree: true, numericCheck: false } : { agree: false, numericCheck: false, problem: `the independent solver chose ${got ?? "no option"}, the key is ${d.key}` };
  }
  if (d.kind === "numeric") {
    if (d.calc) {
      const computed = evalExpression(d.calc);
      const key = parseRational(d.key);
      if (!computed || !key || !eq(computed, key)) return { agree: false, numericCheck: true, problem: `the expression ${d.calc} does not equal the key ${d.key}` };
    }
    const m = markNumeric(d, solverAnswer);
    return m.result === "correct"
      ? { agree: true, numericCheck: true }
      : { agree: false, numericCheck: true, problem: `the independent solver answered ${m.given ?? solverAnswer.slice(0, 40)}, the key is ${d.key}` };
  }
  const ok = await agents.gradeShort({ stem: d.stem, key: d.key, ...(d.accepted ? { accepted: d.accepted } : {}) }, solverAnswer);
  return ok ? { agree: true, numericCheck: false } : { agree: false, numericCheck: false, problem: "the independent solver's answer does not match the key" };
}

/** The tiers that write and solve, as routing.yaml sets them (bank_write, bank_solve). Provenance records these. */
export type Tiers = Pick<Provenance, "writer" | "solver">;
export const BANK_TIERS: Tiers = { writer: "small", solver: "small" };

export type Outcome = { ok: true; question: StoredQuestion; revised: boolean } | { ok: false; reason: string; revised: boolean };


/** Draft, solve, check; on a disagreement revise once, then re-solve and re-check; if it still disagrees, drop. */
export async function produce(
  agents: Agents,
  req: WriteRequest,
  o: { id: string; provider: Provenance["provider"]; now?: () => Date; reject?: (d: QuestionDraft) => string | undefined; seenStems?: Set<string>; kept?: readonly StoredQuestion[]; tiers?: Tiers },
): Promise<Outcome> {
  let draft = cleanDraft(await agents.write(req));
  let revised = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rejected = o.reject?.(draft);
    if (rejected) return { ok: false, reason: rejected, revised };
    const answer = await agents.solve(view(draft));
    const result = await check(agents, draft, answer);
    if (result.agree) {
      const stem = norm(draft.stem);
      if (o.seenStems?.has(stem)) return { ok: false, reason: "duplicate stem", revised };
      if (o.kept && nearDuplicate(draft, o.kept)) return { ok: false, reason: "near-duplicate of a kept question", revised };
      o.seenStems?.add(stem);
      const question: StoredQuestion = {
        ...draft,
        id: o.id,
        topicCode: req.topic.code,
        exam: req.exam,
        subject: req.subject,
        verified: true,
        provenance: { ...(o.tiers ?? BANK_TIERS), numericCheck: result.numericCheck, revised, provider: o.provider, generatedAt: (o.now?.() ?? new Date()).toISOString() },
      };
      return { ok: true, question, revised };
    }
    if (attempt === 1) return { ok: false, reason: result.problem ?? "disagreement", revised };
    draft = cleanDraft(await agents.write({ ...req, revise: { draft, problem: result.problem ?? "disagreement" } }));
    revised = true;
  }
  return { ok: false, reason: "disagreement", revised };
}

export interface MakeReport {
  topic: string;
  verified: number;
  dropped: number;
  revised: number;
  /** Why questions were dropped, by kind of reason, so a high drop rate can be read rather than guessed at. */
  reasons: Record<string, number>;
}

/** A reason without the question-specific detail (which letter, which number), for counting. */
export function reasonKind(reason: string): string {
  if (reason.startsWith("the independent solver")) return "the solver disagreed with the key";
  return reason;
}

/** Calls that fail one after another before the run stops: by then the vendor is down, not one call unlucky. */
export const MAX_FAILED_CALLS_IN_A_ROW = 3;

/** The kind of question for a slot: numbers and letters in code-checked kinds, short answers only on the live path. */
export function kindFor(subject: Subject, slot: number, live: boolean): Kind {
  if (subject === "mathematics") return slot % 3 === 2 ? "numeric" : "mcq";
  return live && slot % 5 === 4 ? "short" : "mcq";
}

export async function makeTopic(
  agents: Agents,
  o: {
    exam: Exam;
    subject: Subject;
    topic: Topic;
    n: number;
    provider: Provenance["provider"];
    now?: () => Date;
    reject?: (d: QuestionDraft) => string | undefined;
    tiers?: Tiers;
    /** Questions the topic already has (a top-up): kept, avoided, and numbered after. */
    existing?: readonly StoredQuestion[];
  },
): Promise<{ questions: StoredQuestion[]; report: MakeReport }> {
  const questions: StoredQuestion[] = [...(o.existing ?? [])];
  const seenStems = new Set<string>(questions.map((q) => norm(q.stem)));
  // New IDs continue after the highest one the topic has, so a top-up never reuses an ID.
  const first = questions.reduce((m, q) => Math.max(m, Number(/-(\d+)$/.exec(q.id)?.[1] ?? 0)), 0);
  const report: MakeReport = { topic: o.topic.code, verified: 0, dropped: 0, revised: 0, reasons: {} };
  let failedInARow = 0;
  // A dropped question is replaced, up to twice as many attempts as the target.
  // Twice the shortfall in attempts, and at least 8 when topping up: a narrow topic drops many near-duplicates.
  const wanted = Math.max(0, o.n - questions.length);
  const attempts = wanted === 0 ? 0 : o.existing?.length ? Math.max(wanted * 3, 8) : wanted * 2;
  for (let i = 0, slot = first; questions.length < o.n && i < attempts; i++, slot++) {
    const avoid = questions.slice(-20).map((q) => q.stem.slice(0, 160));
    const parts = topicParts(o.topic.name);
    const steer = { focus: parts[slot % parts.length]!, angle: ANGLES[Math.floor(slot / parts.length) % ANGLES.length]! };
    const out: Outcome = await produce(
      agents,
      { exam: o.exam, subject: o.subject, topic: o.topic, kind: kindFor(o.subject, slot, o.provider === "live"), difficulty: ((slot % 3) + 1) as 1 | 2 | 3, slot, ...steer, ...(avoid.length ? { avoid } : {}) },
      { id: `q-${o.topic.code.toLowerCase()}-${String(slot + 1).padStart(3, "0")}`, provider: o.provider, seenStems, kept: questions, ...(o.now ? { now: o.now } : {}), ...(o.reject ? { reject: o.reject } : {}), ...(o.tiers ? { tiers: o.tiers } : {}) },
    ).catch((err: unknown): Outcome => {
      const code = err instanceof Error ? (err as { code?: string }).code : undefined;
      // A draft or answer that still fails validation after the gateway's one repair is a dropped question, not a failed run.
      if (code === "structured_output") return { ok: false, reason: "unparseable model output", revised: false };
      if (code === "refused") return { ok: false, reason: "the model declined", revised: false };
      // A call that failed on every allowed model (a timeout, an overloaded vendor) loses this slot, not the run,
      // unless it keeps happening.
      if (code === "gateway" && failedInARow + 1 < MAX_FAILED_CALLS_IN_A_ROW) {
        failedInARow++;
        return { ok: false, reason: "a call failed", revised: false };
      }
      throw err;
    });
    if (out.ok || out.reason !== "a call failed") failedInARow = 0;
    if (out.revised) report.revised++;
    if (out.ok) {
      questions.push(out.question);
      report.verified++;
    } else {
      report.dropped++;
      const kind = reasonKind(out.reason);
      report.reasons[kind] = (report.reasons[kind] ?? 0) + 1;
    }
  }
  return { questions, report };
}

export { markChoice };
