// The release check (D-17, D-90): each thresholds.yaml entry carries its own direction, and the core
// set is also held to the Policy's release bar. Fake-provider runs never count (product.md).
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
  pass: boolean;
  counted: boolean;
}

/** The value a threshold key names, or undefined when this run didn't measure it. */
export function metricFor(key: string, summaries: Readonly<Record<string, EvalSummary>>): number | undefined {
  if (key === "latency_p95_ms") {
    const sets = Object.values(summaries);
    return sets.length ? Math.max(...sets.map((s) => s.latencyP95Ms)) : undefined;
  }
  const m = /^(.+?)_(pass_at_1|pass_k(\d+)|failures|latency_p95_ms|cost_per_success_usd)$/.exec(key);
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
): ReleaseReport {
  const lines: ReleaseLine[] = [];
  const core = summaries[coreSet];
  if (core) {
    const { measure, threshold } = policy.release;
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
      const value = metricFor(key, summaries);
      if (value === undefined) {
        lines.push({ key, pass: true, measured: false, text: `${key} { ${entry.dir}: ${entry.value} }: not measured by this run` });
        continue;
      }
      const ok = entry.dir === "min" ? value >= entry.value : value <= entry.value;
      lines.push({ key, pass: ok, measured: true, text: `${key} ${value} ${entry.dir === "min" ? "≥" : "≤"} ${entry.value} ${ok ? "pass" : "FAIL"}` });
    }
  }
  const counted = provider === "live";
  if (!counted) for (const l of lines) l.text += " (not counted: provider=fake)";
  return { lines, pass: lines.every((l) => l.pass || !l.measured), counted };
}
