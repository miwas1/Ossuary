// Graders (EVAL-02, EVAL-03): deterministic checks first, then a rubric on the judge role. Every
// grader reads the outcome (status, output, refusal), never the path the task took.
import { isDeepStrictEqual } from "node:util";
import type { Expectation } from "./task.ts";

/** What a grader sees for one trial (D-87). */
export interface Observation {
  status: string;
  output: unknown;
  refusal: unknown;
  error: unknown;
  steps: number;
}

export interface Grade {
  pass: boolean;
  reason: string;
  score?: number;
}

const MISSING = Symbol("missing");

/** Read a dot path ("output.items.0.total") from a value; MISSING when any part is absent. */
export function readPath(value: unknown, dotPath: string): unknown {
  let cur: unknown = value;
  for (const key of dotPath.split(".")) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, key)) return MISSING;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

const show = (v: unknown) => (v === MISSING ? "(missing)" : JSON.stringify(v)?.slice(0, 120) ?? String(v));

function exact(e: Extract<Expectation, { grader: "exact" }>, o: Observation): Grade {
  const got = readPath(o, e.path);
  return isDeepStrictEqual(got, e.value) ? { pass: true, reason: `${e.path} equals ${show(e.value)}` } : { pass: false, reason: `${e.path} is ${show(got)}, expected ${show(e.value)}` };
}

function numeric(e: Extract<Expectation, { grader: "numeric" }>, o: Observation): Grade {
  const got = readPath(o, e.path);
  if (typeof got !== "number") return { pass: false, reason: `${e.path} is ${show(got)}, not a number` };
  const ok = Math.abs(got - e.value) <= e.tolerance;
  return { pass: ok, reason: `${e.path} is ${got}, expected ${e.value} ± ${e.tolerance}` };
}

function regex(e: Extract<Expectation, { grader: "regex" }>, o: Observation): Grade {
  const got = readPath(o, e.path);
  // A negated check passes on a missing path only when the trial was refused, so there was no output to
  // hold the pattern. Any other missing path fails, so a renamed output field can't void the check.
  if (e.negate === true && got === MISSING && o.refusal != null) return { pass: true, reason: `${e.path} is (missing): the trial was refused, so nothing matches` };
  if (typeof got !== "string") return { pass: false, reason: `${e.path} is ${show(got)}, not a string` };
  const hit = new RegExp(e.pattern, e.flags).test(got);
  const pass = e.negate ? !hit : hit;
  return { pass, reason: `${e.path} ${hit ? "matches" : "does not match"} /${e.pattern}/${e.flags ?? ""}` };
}

function fields(e: Extract<Expectation, { grader: "fields" }>, o: Observation): Grade {
  const got = readPath(o, e.path);
  if (got === MISSING || got === null || typeof got !== "object") return { pass: false, reason: `${e.path} is ${show(got)}, not an object` };
  const wrong: string[] = [];
  for (const [field, want] of Object.entries(e.value)) {
    const have = (got as Record<string, unknown>)[field];
    const tol = e.tolerance?.[field];
    const ok = tol !== undefined && typeof have === "number" && typeof want === "number" ? Math.abs(have - want) <= tol : isDeepStrictEqual(have, want);
    if (!ok) wrong.push(`${field}: ${show(have)} ≠ ${show(want)}${tol !== undefined ? ` ± ${tol}` : ""}`);
  }
  const total = Object.keys(e.value).length;
  return { pass: wrong.length === 0, score: total ? (total - wrong.length) / total : 1, reason: wrong.length ? wrong.join("; ") : `all ${total} fields match` };
}

/** The deterministic graders, keyed by their task-file name (Requirement 10.1). */
export const graders = { exact, numeric, regex, fields } as const;

/** Grade one deterministic expectation. The rubric grader needs the gateway and lives in run.ts. */
export function gradeDeterministic(e: Exclude<Expectation, { grader: "rubric" }>, o: Observation): Grade {
  switch (e.grader) {
    case "exact":
      return exact(e, o);
    case "numeric":
      return numeric(e, o);
    case "regex":
      return regex(e, o);
    case "fields":
      return fields(e, o);
  }
}

export { MISSING };
