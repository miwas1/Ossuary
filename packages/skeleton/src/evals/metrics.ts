// Eval metrics (EVAL-04, EVAL-10, ECON-01): pass@1, pass^k, failures, cost per successful task and
// latency percentiles. Pure, so Property 7 can test them directly.
import { createHash } from "node:crypto";

export interface Trial {
  taskId: string;
  trial: number;
  pass: boolean;
  costMicros: number;
  latencyMs: number;
}

export interface EvalSummary {
  tasks: number;
  trials: number;
  k: number;
  passAt1: number;
  passK: number;
  failures: number;
  failedTasks: string[];
  costMicros: number;
  /** Total cost divided by passing trials; null when nothing passed (ECON-01). */
  costPerSuccessMicros: number | null;
  latencyP50Ms: number;
  latencyP95Ms: number;
}

/** Nearest-rank percentile: sorted[ceil(q·n) − 1]; 0 for no values. */
export function percentile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

export function summarizeTrials(trials: readonly Trial[]): EvalSummary {
  const byTask = new Map<string, Trial[]>();
  for (const t of trials) byTask.set(t.taskId, [...(byTask.get(t.taskId) ?? []), t]);
  const groups = [...byTask.entries()];
  const n = groups.length;
  const passAt1 = n === 0 ? 0 : groups.reduce((s, [, ts]) => s + ts.filter((t) => t.pass).length / ts.length, 0) / n;
  const allPass = groups.filter(([, ts]) => ts.every((t) => t.pass));
  const passes = trials.filter((t) => t.pass).length;
  const costMicros = trials.reduce((s, t) => s + t.costMicros, 0);
  const latencies = trials.map((t) => t.latencyMs);
  return {
    tasks: n,
    trials: trials.length,
    k: n === 0 ? 0 : Math.min(...groups.map(([, ts]) => ts.length)),
    passAt1,
    passK: n === 0 ? 0 : allPass.length / n,
    failures: n - allPass.length,
    failedTasks: groups.filter(([, ts]) => !ts.every((t) => t.pass)).map(([id]) => id),
    costMicros,
    costPerSuccessMicros: passes === 0 ? null : Math.ceil(costMicros / passes),
    latencyP50Ms: percentile(latencies, 0.5),
    latencyP95Ms: percentile(latencies, 0.95),
  };
}

/** A stable sample: the n ids with the smallest SHA-256, so the same tasks run every time (D-89). */
export function selectSample<T extends { id: string }>(tasks: readonly T[], n: number | undefined): T[] {
  if (n === undefined || n >= tasks.length) return [...tasks];
  const key = (id: string) => createHash("sha256").update(id).digest("hex");
  return [...tasks].sort((a, b) => key(a.id).localeCompare(key(b.id))).slice(0, Math.max(0, n));
}
