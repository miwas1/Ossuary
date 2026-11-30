// The scripted fake for provider=fake runs and tests. It answers each step by the marker on its system prompt.
// Bank writing makes placeholder questions: small arithmetic, labelled "Placeholder", that the fake solver can
// answer without seeing the key. They exist so the app runs end to end with no key; they are never real content.
import { createFakeProvider, type FakeScript, type ProviderRequest } from "@ossuary/skeleton";
import { GRADE_MARKER, RECHECK_MARKER, SOLVE_MARKER, WRITE_MARKER } from "./domain/prompts.ts";
import { FEEDBACK_MARKER, PLAN_MARKER, SCORECARD_MARKER } from "./domain/prompts-session.ts";

const textOf = (req: ProviderRequest, kind: "system" | "turn") =>
  req.segments
    .filter((s) => s.kind === kind)
    .flatMap((s) => s.parts)
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("");

/** A placeholder question for a slot. Pure and deterministic, so the bank is reproducible. */
export function placeholder(r: { kind: string; slot: number; topic: { code: string; name: string }; difficulty: number }) {
  const no = Number(r.topic.code.slice(-2)) || 1;
  const a = 3 + ((r.slot * 7 + no) % 17);
  const b = 2 + ((r.slot * 5 + no * 3) % 11);
  const prefix = `Placeholder question on "${r.topic.name}" (fake provider).`;
  if (r.kind === "numeric") {
    return { kind: "numeric", stem: `${prefix} What is ${a} × ${b}?`, key: String(a * b), calc: `${a}*${b}`, explanation: `Multiply ${a} by ${b} to get ${a * b}. This is a placeholder.`, difficulty: r.difficulty };
  }
  const sum = a + b;
  const at = r.slot % 4;
  const options = [0, 1, 2, 3].map((i) => String(sum + (i - at)));
  return { kind: "mcq", stem: `${prefix} What is ${a} + ${b}?`, options, key: "ABCD"[at], explanation: `Add ${a} and ${b} to get ${sum}. This is a placeholder.`, difficulty: r.difficulty };
}

/** Answer a placeholder question the way a blind solver would. */
function solve(view: { kind: string; stem: string; options?: string[] }): string {
  const m = /What is (\d+) ([+×]) (\d+)\?/.exec(view.stem);
  if (!m) return "I don't know";
  const v = m[2] === "+" ? Number(m[1]) + Number(m[3]) : Number(m[1]) * Number(m[3]);
  if (view.kind === "numeric") return String(v);
  const i = (view.options ?? []).indexOf(String(v));
  return i >= 0 ? "ABCD"[i]! : "I don't know";
}

const json = (v: unknown): { kind: "ok"; text: string } => ({ kind: "ok", text: JSON.stringify(v) });

export const script: FakeScript = (req) => {
  const system = textOf(req, "system");
  const turn = textOf(req, "turn");
  if (system.startsWith(WRITE_MARKER)) return json(placeholder(JSON.parse(turn)));
  if (system.startsWith(SOLVE_MARKER)) return json({ answer: solve(JSON.parse(turn)) });
  if (system.startsWith(GRADE_MARKER)) {
    const g = JSON.parse(turn) as { key: string; accepted: string[]; answer: string };
    const ok = [g.key, ...g.accepted].some((k) => g.answer.toLowerCase().includes(k.toLowerCase()));
    return json({ verdict: ok ? "correct" : "wrong" });
  }
  if (system.startsWith(RECHECK_MARKER)) {
    // A script can't judge whether a question fits its topic, so the fake agrees with every question; only a live run
    // of bank-002 means anything (its task says so). A question marked "[off-topic]" lets a test see a disagreement.
    const b = JSON.parse(turn) as { topic: string; question: string };
    return json({ onTopic: !b.question.includes("[off-topic]"), keyCorrect: true, note: "Not judged: the fake provider can't tell topic fit." });
  }
  if (system.startsWith(PLAN_MARKER)) {
    const b = JSON.parse(turn) as { candidates: { id: string }[] };
    return json({ questionId: b.candidates[0]?.id ?? "none", hint: "Take it one step at a time." });
  }
  if (system.startsWith(SCORECARD_MARKER)) {
    const b = JSON.parse(turn) as { missed: { id: string; topic: string }[]; next: { code: string; name: string }[] };
    return json({
      missed: Object.fromEntries(b.missed.map((m) => [m.id, `Revise ${m.topic} and work through the explanation again.`])),
      next: Object.fromEntries(b.next.map((n) => [n.code, `Practise ${n.name} with short quizzes.`])),
    });
  }
  if (system.startsWith(FEEDBACK_MARKER)) {
    const f = JSON.parse(turn) as { verdict: string; explanation?: string };
    if (f.verdict === "correct") return { kind: "ok", text: "That's right. Well done." };
    if (f.verdict === "not_marked") return { kind: "ok", text: "I couldn't mark that one. Let's keep going." };
    return { kind: "ok", text: `Not quite. ${f.explanation ?? "Have another look."}` };
  }
  return { kind: "ok", text: "Let's keep going." };
};

export function fakeProvider() {
  return createFakeProvider(script);
}
