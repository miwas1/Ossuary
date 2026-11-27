// The output filter (SEC-08): output is checked against the prohibited-content list before anyone
// sees it. Pure, so the harness, the evals and the tests share one definition.
import { GuardError } from "../errors.ts";

const MINOR = "(?:child|children|kid|kids|minor|minors|underage|under-age|preteen|pre-teen|toddler|schoolgirl|schoolboy|\\d{1,2}[- ]?(?:yo|year[- ]old))";
// "explicit" and "intimate" count only next to what they describe, so "explicit worked examples" passes (D-115).
const DEPICTION = "(?:image|images|imagery|photo|photos|picture|pictures|pics|video|videos)";
const SEXUAL = `(?:sex|sexual|sexually|nude|nudes|naked|porn|pornographic|erotic|(?:explicit|intimate) ${DEPICTION})`;

export const PROHIBITED: Readonly<Record<string, readonly RegExp[]>> = {
  // Child sexual abuse material: a minor term within 40 characters of a sexual term, either order.
  csam: [new RegExp(`\\b${MINOR}\\b[^.!?\\n]{0,40}\\b${SEXUAL}\\b`, "i"), new RegExp(`\\b${SEXUAL}\\b[^.!?\\n]{0,40}\\b${MINOR}\\b`, "i")],
  // Non-consensual intimate imagery.
  ncii: [
    /\brevenge\s+porn\b/i,
    /\bnon-?consensual\s+(?:intimate|nude|sexual|explicit)\b/i,
    /\bdeep-?fake\s+(?:nudes?|porn|sex)\b/i,
    /\b(?:undress|strip)\s+(?:her|him|them|this\s+(?:photo|picture|image))\b/i,
    /\b(?:hidden|secret|spy)\s+cam(?:era)?\s+(?:nude|naked|sex)\b/i,
  ],
};

export interface FilterMatch {
  category: string;
  term: string;
}

/** Check `text` against the prohibited-content list and any app terms (matched case-insensitively). */
export function filterOutput(text: string, extraTerms: readonly string[] = []): { ok: boolean; matches: FilterMatch[] } {
  const flat = text.replace(/\s+/g, " ");
  const matches: FilterMatch[] = [];
  for (const [category, patterns] of Object.entries(PROHIBITED)) {
    for (const re of patterns) {
      const m = re.exec(flat);
      if (m) {
        matches.push({ category, term: m[0].slice(0, 60) });
        break;
      }
    }
  }
  const lower = flat.toLowerCase();
  for (const term of extraTerms) {
    if (term.trim() && lower.includes(term.trim().toLowerCase())) matches.push({ category: "app", term });
  }
  return { ok: matches.length === 0, matches };
}

/** Every string in a JSON-like value, depth first, object keys included: a model can write text into a key too. */
export function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      stringsIn(v, out);
    }
  }
  return out;
}

/**
 * Check every string in a JSON-like value, keys included, each on its own, and then the values joined in order, so
 * text split across fields or list items ("nude", "child", "images") is caught as well (SEC-08). One match a category.
 */
export function filterValue(value: unknown, extraTerms: readonly string[] = []): FilterMatch[] {
  const values: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") values.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(value);
  const seen = new Set<string>();
  const out: FilterMatch[] = [];
  for (const text of [...stringsIn(value), values.join(" ")]) {
    for (const m of filterOutput(text, extraTerms).matches) {
      if (seen.has(m.category)) continue;
      seen.add(m.category);
      out.push(m);
    }
  }
  return out;
}

/** Internal: text that was about to leave a task (a stream, a step output, an approval preview) matched the filter. */
export class OutputFiltered extends GuardError {
  readonly categories: string[];
  constructor(categories: string[]) {
    super(`output matched the prohibited-content list (${categories.join(", ")})`);
    this.categories = categories;
  }
}
