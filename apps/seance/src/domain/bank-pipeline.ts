// The question-bank pipeline's logic (Requirements 7 and 8): write, solve blind, check in code, revise once, drop.
// It takes its three model actions as an interface, so tests script disagreements and the CLI wires the gateway.
import { markChoice, markNumeric, readChoice } from "./marking.ts";
import { eq, evalExpression, parseRational } from "./rational.ts";
import type { Exam, Kind, Provenance, QuestionDraft, StoredQuestion, Subject, Topic } from "./schemas.ts";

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

export type Outcome = { ok: true; question: StoredQuestion; revised: boolean } | { ok: false; reason: string; revised: boolean };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Draft, solve, check; on a disagreement revise once, then re-solve and re-check; if it still disagrees, drop. */
export async function produce(
  agents: Agents,
  req: WriteRequest,
  o: { id: string; provider: Provenance["provider"]; now?: () => Date; reject?: (d: QuestionDraft) => string | undefined; seenStems?: Set<string> },
): Promise<Outcome> {
  let draft = await agents.write(req);
  let revised = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rejected = o.reject?.(draft);
    if (rejected) return { ok: false, reason: rejected, revised };
    const answer = await agents.solve(view(draft));
    const result = await check(agents, draft, answer);
    if (result.agree) {
      const stem = norm(draft.stem);
      if (o.seenStems?.has(stem)) return { ok: false, reason: "duplicate stem", revised };
      o.seenStems?.add(stem);
      const question: StoredQuestion = {
        ...draft,
        id: o.id,
        topicCode: req.topic.code,
        exam: req.exam,
        subject: req.subject,
        verified: true,
        provenance: { writer: "mid", solver: "small", numericCheck: result.numericCheck, revised, provider: o.provider, generatedAt: (o.now?.() ?? new Date()).toISOString() },
      };
      return { ok: true, question, revised };
    }
    if (attempt === 1) return { ok: false, reason: result.problem ?? "disagreement", revised };
    draft = await agents.write({ ...req, revise: { draft, problem: result.problem ?? "disagreement" } });
    revised = true;
  }
  return { ok: false, reason: "disagreement", revised };
}

export interface MakeReport {
  topic: string;
  verified: number;
  dropped: number;
  revised: number;
}

/** The kind of question for a slot: numbers and letters in code-checked kinds, short answers only on the live path. */
export function kindFor(subject: Subject, slot: number, live: boolean): Kind {
  if (subject === "mathematics") return slot % 3 === 2 ? "numeric" : "mcq";
  return live && slot % 5 === 4 ? "short" : "mcq";
}

export async function makeTopic(
  agents: Agents,
  o: { exam: Exam; subject: Subject; topic: Topic; n: number; provider: Provenance["provider"]; now?: () => Date; reject?: (d: QuestionDraft) => string | undefined },
): Promise<{ questions: StoredQuestion[]; report: MakeReport }> {
  const questions: StoredQuestion[] = [];
  const seenStems = new Set<string>();
  const report: MakeReport = { topic: o.topic.code, verified: 0, dropped: 0, revised: 0 };
  // A dropped question is replaced, up to twice as many attempts as the target.
  for (let slot = 0; questions.length < o.n && slot < o.n * 2; slot++) {
    const out: Outcome = await produce(
      agents,
      { exam: o.exam, subject: o.subject, topic: o.topic, kind: kindFor(o.subject, slot, o.provider === "live"), difficulty: ((slot % 3) + 1) as 1 | 2 | 3, slot },
      { id: `q-${o.topic.code.toLowerCase()}-${String(slot + 1).padStart(3, "0")}`, provider: o.provider, seenStems, ...(o.now ? { now: o.now } : {}), ...(o.reject ? { reject: o.reject } : {}) },
    ).catch((err: unknown): Outcome => {
      // A draft or answer that still fails validation after the gateway's one repair is a dropped question, not a failed run.
      if (err instanceof Error && (err as { code?: string }).code === "structured_output") return { ok: false, reason: "unparseable model output", revised: false };
      throw err;
    });
    if (out.revised) report.revised++;
    if (out.ok) {
      questions.push(out.question);
      report.verified++;
    } else report.dropped++;
  }
  return { questions, report };
}

export { markChoice };
