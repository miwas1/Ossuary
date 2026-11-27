// Marking in code (HAR-06): multiple-choice letters and numbers are never left to a model. Pure: no I/O.
// A student's text is data: it can only be read for a letter or a number, never obeyed. When the text can't be
// read for certain the result is "unclear", which is never counted correct.
import { abs, cmp, eq, parseRational, sub, type Rat } from "./rational.ts";
import { LETTERS, type Question } from "./schemas.ts";

export type Mark = { result: "correct" | "wrong" | "unclear"; given?: string };

const LETTER_ONLY = /^\(?([A-Da-d])\)?[.):,!]?$/;
const LETTER_CUE = /\b(?i:option|answer|choice|letter|pick|choose|chose|select|is|it's|its|go with|going with)\s*(?:is\s*)?[:-]?\s*\(?([A-D])(?![A-Za-z'])/g;
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");

/** The letter a student chose, "unclear" if there is none or more than one. */
export function readChoice(text: string, options?: readonly string[]): { letter?: (typeof LETTERS)[number]; unclear: boolean } {
  const t = text.trim();
  const only = LETTER_ONLY.exec(t);
  if (only) return { letter: only[1]!.toUpperCase() as (typeof LETTERS)[number], unclear: false };
  // "B, because ...", "C. the answer": a capital letter that opens the answer and is followed by punctuation.
  const lead = /^\(?([A-D])[).:,;-]\s/.exec(t);
  if (lead) return { letter: lead[1] as (typeof LETTERS)[number], unclear: false };
  const found = new Set<string>();
  for (const m of t.matchAll(LETTER_CUE)) found.add(m[1]!);
  if (found.size === 1) return { letter: [...found][0] as (typeof LETTERS)[number], unclear: false };
  if (found.size > 1) return { unclear: true };
  if (options) {
    const i = options.findIndex((o) => norm(o) === norm(t));
    if (i >= 0) return { letter: LETTERS[i]!, unclear: false };
  }
  return { unclear: true };
}

export function markChoice(q: Pick<Question, "key" | "options">, given: string): Mark {
  const r = readChoice(given, q.options);
  if (!r.letter) return { result: "unclear" };
  return { result: r.letter === q.key ? "correct" : "wrong", given: r.letter };
}

interface Token {
  value: Rat;
  start: number;
  end: number;
}
const NUMBER = /[-−]?(?:\d+\.?\d*|\.\d+)\s*[x×*]\s*10\s*\^\s*[-−+]?\d+|[-−]?\d+\s+\d+\/\d+|[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*\/\s*\d+)?|[-−]?\.\d+/g;
// Units a student may write, each group one unit: "60°" and "60 degrees" are the same answer. A unit outside every
// group is just a word after the number and is ignored.
const UNIT_GROUPS: readonly (readonly string[])[] = [
  ["mm", "millimetre", "millimetres", "millimeter", "millimeters"],
  ["cm", "centimetre", "centimetres", "centimeter", "centimeters"],
  ["m", "metre", "metres", "meter", "meters"],
  ["km", "kms", "kilometre", "kilometres", "kilometer", "kilometers"],
  ["mg", "milligram", "milligrams"],
  ["g", "gm", "gram", "grams"],
  ["kg", "kgs", "kilogram", "kilograms"],
  ["s", "sec", "secs", "second", "seconds"],
  ["min", "mins", "minute", "minutes"],
  ["h", "hr", "hrs", "hour", "hours"],
  ["ml", "millilitre", "millilitres", "milliliter", "milliliters"],
  ["cl", "centilitre", "centilitres"],
  ["l", "ltr", "litre", "litres", "liter", "liters"],
  ["mm2"], ["cm2", "sqcm"], ["m2", "sqm"], ["km2"], ["cm3", "cc"], ["m3"],
  ["deg", "°", "degree", "degrees"],
  ["%", "percent", "pct"],
  ["naira", "n", "₦"],
  ["kobo"],
  ["n/m"], ["m/s"], ["km/h", "kmh", "kph"], ["hz"], ["j", "joule", "joules"], ["w", "watt", "watts"], ["v", "volt", "volts"], ["amp", "amps", "ampere", "amperes"], ["pa"],
];
const unitKey = (u: string) => u.toLowerCase().replace(/[\s.^]/g, "").replace(/²/g, "2").replace(/³/g, "3");
const UNIT_OF = new Map(UNIT_GROUPS.flatMap((g) => g.map((u) => [unitKey(u), g[0]!] as const)));
/** The unit a written unit stands for, or undefined when it isn't one we know. */
export const canonicalUnit = (u: string): string | undefined => UNIT_OF.get(unitKey(u));

function numbersIn(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(NUMBER)) {
    // A digit glued to a letter before it is part of a unit or a name ("cm2", "m3", "x2"), not an answer.
    if (m.index! > 0 && /[A-Za-z]/.test(text[m.index! - 1]!)) continue;
    const value = parseRational(m[0]);
    if (value) out.push({ value, start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}
const distinct = (ts: Token[]) => ts.filter((t, i) => ts.findIndex((u) => eq(u.value, t.value)) === i);

/** The one number a student gave. Several different numbers with no "=" or "is" to point at one are unclear. */
export function readNumber(text: string): Token | undefined {
  const all = numbersIn(text);
  if (all.length === 0) return undefined;
  if (distinct(all).length === 1) return all[all.length - 1];
  let cue = -1;
  for (const m of text.matchAll(/=|\banswer\b|\bis\b|\bequals?\b/gi)) cue = m.index! + m[0].length;
  if (cue < 0) return undefined;
  const after = all.filter((t) => t.start >= cue);
  return distinct(after).length === 1 ? after[after.length - 1] : undefined;
}

export function markNumeric(q: Pick<Question, "key" | "tolerance" | "unit">, given: string): Mark {
  const key = parseRational(q.key);
  if (!key) throw new RangeError(`numeric key "${q.key}" is not a number`);
  const tok = readNumber(given);
  if (!tok) return { result: "unclear" };
  const shown = given.slice(tok.start, tok.end).trim();
  // A different unit that we recognise is a wrong answer; the same unit in other words is right; anything else after
  // the number is just words.
  const next = /^\s*([^\s\d,;:!?()=]{1,12}(?:\^?\d)?)/.exec(given.slice(tok.end))?.[1];
  if (q.unit && next) {
    const said = canonicalUnit(next.replace(/[.,]+$/, ""));
    const want = canonicalUnit(q.unit) ?? unitKey(q.unit);
    if (said && said !== want) return { result: "wrong", given: shown };
  }
  const tolerance = q.tolerance ? (parseRational(q.tolerance) ?? { n: 0n, d: 1n }) : { n: 0n, d: 1n };
  return { result: cmp(abs(sub(tok.value, key)), abs(tolerance)) <= 0 ? "correct" : "wrong", given: shown };
}

/** Short answers are marked by a model against the key; everything else is marked here. */
export const needsModel = (q: Pick<Question, "kind">) => q.kind === "short";

export function mark(q: Question, given: string): Mark | { result: "needs_model" } {
  if (q.kind === "mcq") return markChoice(q, given);
  if (q.kind === "numeric") return markNumeric(q, given);
  return { result: "needs_model" };
}
