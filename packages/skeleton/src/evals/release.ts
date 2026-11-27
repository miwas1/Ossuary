// The release check (D-17, D-90): each thresholds.yaml entry carries its own direction, and the core
// set is also held to the Policy's release bar. Every bar must be measured and met: an unmeasured bar or
// an unknown key fails. Only a live, unsampled run of the core set counts; fake runs never do (product.md).
import type { Policy } from "../manifest/policy.ts";
import type { EvalSummary } from "./metrics.ts";
import type { Doc } from "./thresholds.ts";

export interface ReleaseLine {
  key: string;
  pass: boolean;
  /** False when the metric couldn't be measured (k too low, set not run). */
  measured: boolean;
  text: string;
}

export interface ReleaseReport {
  lines: ReleaseLine[];
  /** True only when every bar was measured and met. */
  pass: boolean;
  /** True for a live, unsampled run that included the core set: only then does the result gate a release. */
  counted: boolean;
  /** Why the run doesn't count, when it doesn't. */
  notCounted?: string;
}

const METRIC_KEY = /^(.+?)_(pass_at_1|pass_k(\d+)|failures|latency_p95_ms|cost_per_success_usd)$/;
const KNOWN_KEYS = "<set>_pass_at_1, <set>_pass_k<n>, <set>_failures, <set>_latency_p95_ms, <set>_cost_per_success_usd or latency_p95_ms";

/** Whether the release check knows how to measure a thresholds.yaml key. */
export function isKnownThresholdKey(key: string): boolean {
  return key === "latency_p95_ms" || METRIC_KEY.test(key);
}

/** The value a threshold key names, or undefined when this run didn't measure it. */
export function metricFor(key: string, summaries: Readonly<Record<string, EvalSummary>>): number | undefined {
  if (key === "latency_p95_ms") {
    const sets = Object.values(summaries);
    return sets.length ? Math.max(...sets.map((s) => s.latencyP95Ms)) : undefined;
  }
  const m = METRIC_KEY.exec(key);
  if (!m) return undefined;
  const s = summaries[m[1]!];
  if (!s) return undefined;
  switch (m[2]) {
    case "pass_at_1":
      return s.passAt1;
    case "failures":
      return s.failures;
    case "latency_p95_ms":
      return s.latencyP95Ms;
    case "cost_per_success_usd":
      return s.costPerSuccessMicros === null ? undefined : s.costPerSuccessMicros / 1e6;
    default:
      return Number(m[3]) === s.k ? s.passK : undefined; // pass^3 is only measured by a k=3 run
  }
}

const MEASURE_K: Record<string, number> = { "pass@1": 1, "accept-rate": 1, "pass^3": 3, "pass^5": 5 };

export function checkRelease(
  summaries: Readonly<Record<string, EvalSummary>>,
  thresholds: Doc | null,
  policy: Pick<Policy, "release">,
  provider: "fake" | "live",
  coreSet = "core",
  opts: { sampled?: boolean } = {},
): ReleaseReport {
  const lines: ReleaseLine[] = [];
  const core = summaries[coreSet];
  const { measure, threshold } = policy.release;
  if (!core) {
    lines.push({ key: "policy", pass: false, measured: false, text: `policy ${measure} ≥ ${threshold}: not measured (the ${coreSet} set was not run)` });
  } else {
    const needK = MEASURE_K[measure] ?? 1;
    const value = needK === 1 ? core.passAt1 : core.passK;
    if (core.k < needK) {
      lines.push({ key: "policy", pass: false, measured: false, text: `policy ${measure} ≥ ${threshold}: not measured (k=${core.k}, needs k ≥ ${needK})` });
    } else {
      const ok = value >= threshold;
      const name = needK === 1 ? "pass@1" : `pass^${core.k}`;
      lines.push({ key: "policy", pass: ok, measured: true, text: `policy ${measure} ≥ ${threshold} → ${name} ${value.toFixed(3)} ${ok ? "pass" : "FAIL"}` });
    }
  }
  if (thresholds === null) {
    lines.push({ key: "thresholds", pass: true, measured: false, text: "no evals/thresholds.yaml; policy bar only" });
  } else {
    for (const [key, entry] of thresholds) {
      const bar = `${key} { ${entry.dir}: ${entry.value} }`;
      if (!isKnownThresholdKey(key)) {
        lines.push({ key, pass: false, measured: false, text: `${bar}: unknown key; the release check measures ${KNOWN_KEYS}` });
        continue;
      }
      const value = metricFor(key, summaries);
      if (value === undefined) {
        lines.push({ key, pass: false, measured: false, text: `${bar}: not measured by this run` });
        continue;
      }
      const ok = entry.dir === "min" ? value >= entry.value : value <= entry.value;
      lines.push({ key, pass: ok, measured: true, text: `${key} ${value} ${entry.dir === "min" ? "≥" : "≤"} ${entry.value} ${ok ? "pass" : "FAIL"}` });
    }
  }
  const notCounted = provider !== "live" ? `provider=${provider}` : opts.sampled ? "a sampled run" : !core ? `the ${coreSet} set was not run` : undefined;
  if (notCounted) for (const l of lines) l.text += ` (not counted: ${notCounted})`;
  return { lines, pass: lines.every((l) => l.pass), counted: notCounted === undefined, ...(notCounted ? { notCounted } : {}) };
}

/** One line saying whether the release check passed and whether it counts. */
export function releaseVerdict(r: ReleaseReport): string {
  const failed = r.lines.filter((l) => !l.pass).length;
  const result = r.pass ? "pass" : `FAIL (${failed} bar${failed === 1 ? "" : "s"} unmet or unmeasured)`;
  return r.counted ? `release check: ${result}` : `release check NOT COUNTED (${r.notCounted}): would ${r.pass ? "pass" : "fail"}; only a live, unsampled run of the core set counts`;
}
