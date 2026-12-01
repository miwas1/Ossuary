// Bank quality checks that need no model (D-172, D-174): where an explanation names an option by its letter, an
// option order that spreads the keys over A to D, the explanation check, and how alike two questions are. Pure.
import type { Exam, Kind, QuestionDraft, StoredQuestion } from "./schemas.ts";

export const OPTION_LETTERS = ["A", "B", "C", "D"] as const;
type Letter = (typeof OPTION_LETTERS)[number];
const at = (l: string) => OPTION_LETTERS.indexOf(l as Letter);

// ---- letter references in an explanation ---------------------------------------------------------------------------

/** A letter A to D standing alone: not inside a word or number ("B1", "Tt", "A′" are not letters on their own). */
const TOKEN = /(?<![\p{L}\p{N}_'’′])[A-D](?![\p{L}\p{N}_'’′])/gu;

/** What the sentence says about the option it names. */
export type Claim = "correct" | "wrong" | "neutral";

export interface LetterRef {
  /** Index of the letter in the text. A remap replaces one character here, so positions never move. */
  index: number;
  letter: string;
  claim: Claim;
  /** A value the text gives for the option, as in "option C (12)" or "11, which is option B". */
  value?: string;
}

export interface LetterScan {
  refs: LetterRef[];
  /** Indexes of letters that may or may not name an option. An explanation with any is never reordered. */
  unclear: number[];
}

const VERB = String.raw`(?:is|are|was|were|would|could|does|do|has|have|gives|give|only|also|wrongly|incorrectly|correctly|instead|describes?|swaps?|reverses?|places?|puts?|mixes?|ignores?|lists?|shows?|matches?|follows?|keeps?|states?|confuses?|uses?|misplaces?|omits?|names?|refers?|treats?|adds?|assumes?|forgets?|includes?|comes?|results?|represents?|applies?|subtracts?|multiplies?|divides?|takes?|leaves?|gets?|counts?|choose|chooses|picks?)`;
/** After a letter that names an option: (more letters, then) a verb. "C mixes up", "C and D are wrong". */
const BRACKET = String.raw`(?:\s*\([^()]{0,40}\))?`;
const VERB_AFTER = new RegExp(String.raw`^${BRACKET}(?:\s*(?:,|and|or|&)\s*[A-D](?![\p{L}\p{N}])${BRACKET})*\s+${VERB}\b`, "u");
/** Generic third-person verbs, for B to D only (an article "A" is followed by plenty of words ending in s). */
const S_VERB_AFTER = new RegExp(String.raw`^${BRACKET}(?:\s*(?:,|and|or|&)\s*[A-D](?![\p{L}\p{N}])${BRACKET})*\s+[a-z]+s\b`, "u");
/** Where a clause starts. */
const CLAUSE_START = /(?:^|[.;:,!?]|\b(?:and|while|whereas|but|so|only|then|hence|thus|therefore|since|because|leaving|whilst))\s*$/i;
/** Words that make the next letter a reference: "option C", "the answer is B", "key should be A". */
const KEYWORD_BEFORE = /\b(?:options?|choices?|answers?|keys?|letter)\s*(?:is|was|should be|must be|would be|will be|:|=)?\s*(?:therefore\s+|then\s+|thus\s+)?(?:option\s+)?$/i;
/** Words that make the next letter a name, not an option: "vitamin C", "set A", "group B", "tube X". */
const NAME_BEFORE = /\b(?:vitamins?|sets?|groups?|types?|points?|tubes?|hepatitis|angles?|triangles?|lines?|vertex|vertices|plots?|regions?|genotypes?|blood|samples?|events?|class|grade|grades|step|steps|cells?|plants?)\s*$/i;
/** A letter used in a formula: "A ∩ B", "n(A)", "P(B) = 1/2". */
const MATH_BEFORE = /(?:[∩∪=⊂⊆∈×÷+\-*/^<>≤≥]|\p{L}\()\s*$/u;
const MATH_AFTER = /^\s*[∩∪=⊂⊆∈′'×÷+\-*/^<>≤≥)]/u;
/** "the correct option is C, not B". */
const NOT_REF_BEFORE = /(?:\boption\s+[A-D]|(?<![\p{L}\p{N}])[A-D]),?\s+(?:and\s+)?not\s+$/u;
const LIST_BEFORE = /([A-D])\)?\s*(?:,\s*(?:and|or)?|and|or|&|\/)\s*$/;
const ARTICLE_AFTER = /^\s+\p{L}/u;
/** "making B the best answer", "leaving C as the only". */
const MAKING = /\b(?:making|leaving|so)\s*$/i;
const MAKING_AFTER = /^\s+(?:the|as the)\s+(?:best|correct|right|only)/i;

/** True when the question uses capital letters as names (sets A and B, vitamin C, tube X), so bare letters are names. */
export function namesLetters(texts: readonly string[]): boolean {
  return texts.some((t) =>
    [...t.matchAll(TOKEN)].some((m) => {
      const after = t.slice(m.index + 1);
      const before = t.slice(0, m.index);
      if (m[0] === "A" && ARTICLE_AFTER.test(after) && !/^\s+(?:is|are|was|has|and|or)\b/.test(after) && !NAME_BEFORE.test(before)) return false;
      return true;
    }),
  );
}

const CORRECT_AFTER = /^\)?\s*(?:\([^)]{0,40}\)\s*)?(?:,\s*)?(?:is|are|was|would be)\s+(?:therefore\s+|thus\s+|also\s+)?(?:the\s+)?(?:only\s+)?(?:(?!partly|partially|half|not|almost|nearly)[a-z]+\s+)?(?:correct|right|best|true|answer)\b|^\)?\s*(?:\([^)]{0,40}\)\s*)?(?:follows this|matches this|keeps the correct|gives the correct)/i;
const CORRECT_BEFORE = /\b(?:answer(?:\s+is)?|answer:|correct\s+(?:option|choice|answer|letter)\s+is|key\s+(?:is|should be|must be)|(?:which|this|that)\s+is|making|so only|only)\s*(?:therefore\s+)?(?:option\s+)?\(?\s*$/i;
const WRONG_AFTER = /^\s+(?:wrong|incorrect)\b|^\)?\s*(?:\([^)]{0,40}\)\s*)?(?:,\s*)?(?:is|are|was|were)\s+(?:also\s+|therefore\s+|thus\s+)?(?:wrong|incorrect|false|out|not\s+(?:the\s+)?(?:correct|right|answer|true))\b|^\)?\s*(?:\([^)]{0,40}\)\s*)?(?:would come from|wrongly|incorrectly|is a distractor)/i;
const WRONG_BEFORE = /\bnot\s+(?:option\s+)?$/i;

/** Where an explanation names an option by its letter, and letters it can't place. Neighbouring letters in a list share a claim. */
export function scanLetters(explanation: string, context: { stem: string; options?: readonly string[] } = { stem: "" }): LetterScan {
  const naming = namesLetters([context.stem, ...(context.options ?? [])]);
  const tokens = [...explanation.matchAll(TOKEN)].map((m) => m.index);
  const kind = new Map<number, "ref" | "name">();
  const unclear: number[] = [];
  // Letters in brackets: "(B)", "(C and D)", when the bracket follows a space (so "n(A)" stays a formula).
  for (const m of explanation.matchAll(/(?<=^|\s)\(\s*([A-D](?:\s*(?:,|and|or|&)\s*[A-D])*)\s*\)/gu)) {
    for (const t of tokens) if (t > m.index && t < m.index + m[0].length) kind.set(t, "ref");
  }
  for (const t of tokens) {
    if (kind.has(t)) continue;
    const before = explanation.slice(0, t);
    const after = explanation.slice(t + 1);
    const letter = explanation[t]!;
    const list = LIST_BEFORE.exec(before);
    const prev = list ? before.length - list[0].length : -1;
    if (list && kind.has(prev)) kind.set(t, kind.get(prev)!);
    else if (MATH_BEFORE.test(before) || MATH_AFTER.test(after) || NAME_BEFORE.test(before)) kind.set(t, "name");
    else if (KEYWORD_BEFORE.test(before)) kind.set(t, "ref");
    else if (NOT_REF_BEFORE.test(before)) kind.set(t, "ref");
    else if (letter === "A" && ARTICLE_AFTER.test(after) && !VERB_AFTER.test(after)) kind.set(t, "name");
    else if (naming) kind.set(t, "name");
    else if (CLAUSE_START.test(before) && (VERB_AFTER.test(after) || (letter !== "A" && S_VERB_AFTER.test(after)))) kind.set(t, "ref");
    else if (MAKING.test(before) && MAKING_AFTER.test(after)) kind.set(t, "ref");
    else unclear.push(t);
  }
  // Group neighbouring references ("options A, C and D are wrong") so the claim at the end of a list covers it.
  const refIdx = tokens.filter((t) => kind.get(t) === "ref");
  const groups: number[][] = [];
  for (const t of refIdx) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    if (last && prev !== undefined && /^\)?\s*(?:,\s*(?:and|or)?|and|or|&|\/)\s*(?:option\s+)?$/i.test(explanation.slice(prev + 1, t))) last.push(t);
    else groups.push([t]);
  }
  const refs: LetterRef[] = [];
  for (const g of groups) {
    const first = g[0]!;
    const last = g[g.length - 1]!;
    const before = explanation.slice(0, first);
    const after = explanation.slice(last + 1);
    const claim: Claim = WRONG_AFTER.test(after) || WRONG_BEFORE.test(before) ? "wrong" : CORRECT_AFTER.test(after) || CORRECT_BEFORE.test(before) ? "correct" : "neutral";
    for (const t of g) {
      const value = g.length === 1 ? valueFor(explanation, t) : undefined;
      refs.push({ index: t, letter: explanation[t]!, claim, ...(value ? { value } : {}) });
    }
  }
  return { refs, unclear };
}

/** A value given for the option at `t`: "option C (12)", "Option C, 83%,", "11, which is option B", "N24,000 (option C)". */
function valueFor(text: string, t: number): string | undefined {
  const after = text.slice(t + 1);
  const before = text.slice(0, t);
  const bracket = /^\s*\(([^()]{1,40})\)/.exec(after);
  if (bracket && text[t - 1] !== "(") return bracket[1]!.trim();
  const comma = /^,\s*([^\s,;]{1,20}),/.exec(after);
  if (comma && /\boption\s*$/i.test(before)) return comma[1]!.trim();
  const named = /([^\s,;:()]+)\s*(?:,\s*which\s+is|,\s*this\s+is|\s+is|,)\s+option\s*$/i.exec(before) ?? /([^\s,;:()]+)\s+\(\s*option\s*$/i.exec(before);
  if (named && /\p{N}/u.test(named[1]!)) return named[1]!.replace(/[.,;:]+$/, "").split("=").pop()!;
  // "glucose (B)", "The cell membrane (A)": the words before the bracket.
  if (text[t - 1] === "(" && text[t + 1] === ")") {
    const words = (/((?:[\p{L}\p{N}-]+\s+){0,2}[\p{L}\p{N}-]+)\s*\($/u.exec(before)?.[1] ?? "").trim();
    return words || undefined;
  }
  return undefined;
}

// ---- reordering options --------------------------------------------------------------------------------------------

/** An option that points at others: "All of the above", "None of these". It stays where it is. */
const ABOVE = /\b(?:above|below|of these|of the options|of them)\b/i;
/** An option that names others by letter: "Both A and B", "A and C only". The question keeps its order. */
const NAMES_OPTION = /(?<![\p{L}\p{N}])[A-D]\s*(?:,|and|or|&)\s*[A-D](?![\p{L}\p{N}])|\b(?:option|options)\s+[A-D]\b/u;

type Mcq = Pick<QuestionDraft, "kind" | "stem" | "key" | "explanation"> & { options?: string[] | undefined };

/** Why a question's options can't be reordered, or undefined when they can. */
export function fixedOrder(q: Mcq): string | undefined {
  if (q.kind !== "mcq" || !q.options || q.options.length !== 4) return "not multiple choice";
  if (q.options.some((o) => NAMES_OPTION.test(o))) return "an option names another option by letter";
  if (q.stem.match(NAMES_OPTION)) return "the stem names an option by letter";
  if (scanLetters(q.explanation, q).unclear.length) return "the explanation has a letter that may name an option";
  return undefined;
}

/** FNV-1a: a stable 32-bit hash, so the same ID always gives the same order. */
export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** A small seeded generator (mulberry32) for the distractors' order. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Put the keyed option at `target` and the others in an order seeded by `id`. The order starts from the options sorted
 * by text, so it does not depend on the order they came in: running it again gives the same question. Options that
 * point at the others ("All of the above") stay in place. Returns `order`: new position → old position.
 */
export function optionOrder(options: readonly string[], key: string, id: string, target: number): number[] {
  const keyAt = at(key);
  const fixed = options.map((o) => ABOVE.test(o));
  const free = options.map((_, i) => i).filter((i) => !fixed[i]);
  if (fixed[keyAt] || !free.includes(target)) return options.map((_, i) => i);
  const rand = random(hash(id));
  const others = free.filter((i) => i !== keyAt).sort((a, b) => options[a]!.localeCompare(options[b]!) || a - b);
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [others[i], others[j]] = [others[j]!, others[i]!];
  }
  const order = options.map((_, i) => i);
  for (const slot of free) order[slot] = slot === target ? keyAt : others.shift()!;
  return order;
}

/** A question with its options in `order` (new position → old), its key and every letter its explanation names remapped. */
export function reorder<T extends Mcq>(q: T, order: readonly number[]): T {
  if (!q.options) return q;
  const newLetter = new Map(order.map((old, pos) => [OPTION_LETTERS[old]!, OPTION_LETTERS[pos]!]));
  // Each reference is one character replaced by one, so the indexes from the scan stay right.
  let explanation = q.explanation;
  for (const r of scanLetters(q.explanation, q).refs) explanation = explanation.slice(0, r.index) + newLetter.get(r.letter as Letter)! + explanation.slice(r.index + 1);
  return { ...q, options: order.map((old) => q.options![old]!), key: newLetter.get(q.key as Letter)!, explanation };
}

/** The question reordered so its key is at `target`, or unchanged when its order is fixed. */
export function moveKey<T extends Mcq & { id: string }>(q: T, target: number): T {
  if (fixedOrder(q) || !q.options) return q;
  return reorder(q, optionOrder(q.options, q.key, q.id, target));
}

/**
 * A topic's multiple-choice keys spread over A to D: questions whose order is fixed keep their key, and the rest are
 * taken in an order seeded by their IDs, each given the letter used least so far (ties to the earlier letter after a
 * seeded start). The same questions always come out the same.
 */
export function balanceKeys<T extends Mcq & { id: string }>(questions: readonly T[], seed = ""): T[] {
  const count = [0, 0, 0, 0];
  const movable: number[] = [];
  questions.forEach((q, i) => {
    if (q.kind !== "mcq") return;
    if (fixedOrder(q)) count[at(q.key)]!++;
    else movable.push(i);
  });
  movable.sort((a, b) => hash(questions[a]!.id) - hash(questions[b]!.id) || questions[a]!.id.localeCompare(questions[b]!.id));
  const start = hash(seed) % 4;
  const out = [...questions];
  for (const i of movable) {
    let best = -1;
    for (let k = 0; k < 4; k++) {
      const l = (start + k) % 4;
      if (best < 0 || count[l]! < count[best]!) best = l;
    }
    // Counted where the key landed: a key can't move onto an "All of the above" option's slot.
    out[i] = moveKey(questions[i]!, best);
    count[at(out[i]!.key)]!++;
  }
  return out;
}

// ---- checking an explanation ---------------------------------------------------------------------------------------

/** Notes from writing the question that leaked into what a student reads: "the key should be A", "the draft". */
const LEAKED = /\b(?:key\s+(?:should|must)\s+be|correct\s+key|the\s+key\s+is\s+therefore|re-?check(?:ing|ed)?|re-?examin\w*|re-?evaluat\w*|re-?read|correct(?:ed|ion)\b|flawed|discard\w*|the\s+draft|(?:the|independent)\s+solver|solver's|not\s+(?:listed|among\s+the\s+options)|should\s+be\s+checked|this\s+item|the\s+stem\s+was|best\s+answer\s+among|closest\s+(?:valid\s+)?option|cleanly\s+correct)\b/i;

const squash = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[−–—]/g, "-")
    .replace(/[×*]/g, "x")
    .replace(/₦/g, "n")
    .replace(/(\d),(\d{3})/g, "$1$2")
    .replace(/\s+/g, "");
const stemOf = (w: string) => w.toLowerCase().replace(/(?:es|s)$/, "");

/** Does `value` say what option `i` says, and not what another option says? Undefined when it can't tell. */
function valueMatches(options: readonly string[], i: number, value: string): boolean | undefined {
  const v = squash(value);
  if (!v) return undefined;
  if (/\p{N}/u.test(v)) {
    const forms = (o: string) => {
      const s = squash(o);
      return [s, s.replace(/[\p{L}²³°]+$/u, ""), ...s.split(/[=;]/)];
    };
    const exact = options.map((o) => forms(o).includes(v));
    if (exact[i]) return true;
    return exact.some(Boolean) ? false : undefined;
  }
  const words = value.split(/\s+/).map(stemOf).filter((w) => w.length >= 4);
  if (words.length === 0) return undefined;
  const has = options.map((o) => words.some((w) => o.toLowerCase().split(/[^\p{L}\p{N}-]+/u).map(stemOf).includes(w)));
  if (has[i]) return true;
  return has.some(Boolean) ? false : undefined;
}

/**
 * What is mechanically wrong with an explanation: notes from writing it, an option it calls the answer that isn't the
 * key, the keyed option called wrong, or a value it gives for an option that another option holds instead. Empty
 * when nothing is. Only multiple choice is checked against letters.
 */
export function explanationProblems(q: Mcq): string[] {
  const problems: string[] = [];
  if (LEAKED.test(q.explanation)) problems.push(`the explanation keeps a note from writing it ("${LEAKED.exec(q.explanation)![0]}")`);
  if (q.kind !== "mcq" || !q.options) return problems;
  for (const r of scanLetters(q.explanation, q).refs) {
    if (r.claim === "correct" && r.letter !== q.key) problems.push(`the explanation calls option ${r.letter} the answer, but the key is ${q.key}`);
    if (r.claim === "wrong" && r.letter === q.key) problems.push(`the explanation calls option ${r.letter} wrong, but it is the key`);
    if (r.value !== undefined && valueMatches(q.options, at(r.letter), r.value) === false) problems.push(`the explanation says option ${r.letter} is "${r.value}", but it reads "${q.options[at(r.letter)]}"`);
  }
  const worked = workedAnswer(q.options, q.explanation);
  if (worked !== undefined && OPTION_LETTERS[worked] !== q.key) problems.push(`the explanation works out "${q.options[worked]}", which is option ${OPTION_LETTERS[worked]}, but the key is ${q.key}`);
  return [...new Set(problems)];
}

/** The answer an explanation works out ("so the answer is 2^4"), taken from its last such sentence. */
const WORKED = /\b(?:answer|result)\s+is\s+([^\s,;]+?(?:\s*(?:m²|m\^2|cm³|cm\^3|m|cm|kg|kJ|%))?)(?=[\s,;]|\.(?:\s|$)|$)/gi;

function workedAnswer(options: readonly string[], explanation: string): number | undefined {
  const all = [...explanation.matchAll(WORKED)];
  const v = all[all.length - 1]?.[1];
  if (!v || !/\p{N}/u.test(v)) return undefined;
  const hits = options.map((_, i) => valueMatches(options, i, v));
  const i = hits.indexOf(true);
  return i >= 0 && hits.lastIndexOf(true) === i ? i : undefined;
}

/** Each letter's share of the multiple-choice keys, 0 to 1. */
export function keyShares(questions: readonly Pick<QuestionDraft, "kind" | "key">[]): Record<Letter, number> {
  const mcq = questions.filter((q) => q.kind === "mcq");
  const out = { A: 0, B: 0, C: 0, D: 0 };
  for (const q of mcq) out[q.key as Letter]++;
  for (const l of OPTION_LETTERS) out[l] = mcq.length ? out[l] / mcq.length : 0;
  return out;
}

/** Bounds on each letter's share of a bank's keys: a student who always says one letter can't do well. */
export const KEY_SHARE = { min: 0.15, max: 0.35 } as const;
/** In one topic (at least 8 multiple-choice questions), no letter holds more than this share. */
export const TOPIC_KEY_SHARE_MAX = 0.4;

// ---- which kinds an exam asks ---------------------------------------------------------------------------------------

/** JAMB's UTME is all multiple choice; WAEC's theory paper also asks for short and worked answers. */
export const examKinds = (exam: Exam): readonly Kind[] => (exam === "jamb" ? ["mcq"] : ["mcq", "numeric", "short"]);
export const kindAllowed = (exam: Exam, kind: Kind) => examKinds(exam).includes(kind);

// ---- how alike two questions are -------------------------------------------------------------------------------------

/** Words that say nothing about what a question tests: function words and question boilerplate. */
const FILLER = new Set(
  `a an the of in on at to for from by with and or but is are was were be been being it its this that these those which what who whom whose when where why how following best most correct correctly statement statements true false describes describe description option options answer answers question shown given give gives as than then so such into each per one two three four do does did can could would should will has have had not no only also both between among about their there they them his her he she we you your our if find calculate state name explain`.split(
    /\s+/,
  ),
);

/** The words of a text that carry its content: lower case, letters and digits, no filler. */
export function contentWords(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w)));
}

/** Overlap of two texts' content words, 0 to 1 (Jaccard). Two texts with no content words count as the same. */
export function similarity(a: string, b: string): number {
  const x = contentWords(a);
  const y = contentWords(b);
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  const either = x.size + y.size - both;
  return either === 0 ? 1 : both / either;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** What counts as the answer when comparing questions: the keyed option's text, or the key. */
function answerText(q: Pick<QuestionDraft, "kind" | "key" | "options">): string {
  if (q.kind === "mcq" && q.options) return q.options[at(q.key.trim().toUpperCase())] ?? q.key;
  return q.key;
}

/**
 * Above this overlap of content words two stems are one question whatever their answers; above SAME_ANSWER, when the
 * answers match (D-174). Measured on the first bank: at 0.6 the pairs dropped are restatements ("State two
 * characteristics that distinguish living organisms from non-living things" twice) and one template with new numbers
 * ("In a class of 40 students, 25 offer Mathematics..."); below 0.5 distinct questions on a shared scene start to go.
 */
export const NEAR_DUPLICATE = 0.6;
export const NEAR_DUPLICATE_SAME_ANSWER = 0.45;

type Comparable = Pick<QuestionDraft, "kind" | "stem" | "key" | "options">;

/** True when `d` asks what one of `kept` already asks: much the same content words, or fewer and the same answer. */
export function nearDuplicate(d: Comparable, kept: readonly Comparable[]): boolean {
  const answer = norm(answerText(d));
  return kept.some((q) => {
    const o = similarity(d.stem, q.stem);
    return o >= NEAR_DUPLICATE || (o >= NEAR_DUPLICATE_SAME_ANSWER && norm(answerText(q)) === answer);
  });
}

// ---- the whole bank ------------------------------------------------------------------------------------------------

/**
 * Everything the stored bank must satisfy that code can check, as messages (empty when it passes): each explanation
 * passes its check, each question is a kind its exam asks, no topic holds near-duplicates, and the keys are spread
 * over A to D in the whole bank, in each exam and subject, and in each topic with enough questions to tell.
 */
export function bankProblems(questions: readonly StoredQuestion[]): string[] {
  const out: string[] = [];
  for (const q of questions) {
    if (!kindAllowed(q.exam, q.kind)) out.push(`${q.id}: ${q.exam.toUpperCase()} does not ask ${q.kind} questions`);
    for (const p of explanationProblems(q)) out.push(`${q.id}: ${p}`);
  }
  const groups = new Map<string, StoredQuestion[]>();
  const add = (k: string, q: StoredQuestion) => groups.set(k, [...(groups.get(k) ?? []), q]);
  for (const q of questions) {
    add(`${q.exam} ${q.subject}`, q);
    add(`topic ${q.topicCode}`, q);
  }
  for (const [name, qs] of groups) {
    if (name.startsWith("topic ")) {
      qs.forEach((q, i) => {
        if (nearDuplicate(q, qs.slice(0, i))) out.push(`${q.id}: a near-duplicate of an earlier question in ${q.topicCode}`);
      });
    }
    const mcq = qs.filter((q) => q.kind === "mcq");
    const topic = name.startsWith("topic ");
    if (topic && mcq.length < 8) continue;
    const shares = keyShares(mcq);
    for (const l of OPTION_LETTERS) {
      const s = shares[l];
      if (topic ? s > TOPIC_KEY_SHARE_MAX : s < KEY_SHARE.min || s > KEY_SHARE.max) out.push(`${name}: ${Math.round(s * 100)}% of the keys are ${l}`);
    }
  }
  const shares = keyShares(questions);
  for (const l of OPTION_LETTERS) if (questions.some((q) => q.kind === "mcq") && (shares[l] < KEY_SHARE.min || shares[l] > KEY_SHARE.max)) out.push(`the bank: ${Math.round(shares[l] * 100)}% of the keys are ${l}`);
  return out;
}
