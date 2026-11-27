// Stored results (EVAL-10): every run goes to bones.eval_runs and bones.eval_results with its model,
// provider, harness version and cost; full runs also go to evals/results/<date>-<sha>.json (D-89).
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import type { ReleaseReport } from "./release.ts";
import type { SetRun } from "./run.ts";

export interface RunMeta {
  appId: string;
  provider: "fake" | "live";
  gitSha: string;
  harnessVersion: string;
  k: number;
  sample?: number;
  startedAt: Date;
}

export async function storeRun(db: Pick<DbHandle, "execute">, meta: RunMeta, run: SetRun): Promise<string> {
  const id = randomUUID();
  const summary = { ...run.summary, graderCostMicros: run.graderCostMicros, sample: meta.sample ?? null };
  await db.execute(sql`
    insert into bones.eval_runs (id, app_id, set_name, git_sha, started_at, summary, provider, models, harness_version, k, cost_micros, finished_at)
    values (${id}, ${meta.appId}, ${run.set}, ${meta.gitSha}, ${meta.startedAt.toISOString()}, ${JSON.stringify(summary)}::jsonb, ${meta.provider},
            ${JSON.stringify(run.models)}::jsonb, ${meta.harnessVersion}, ${meta.k}, ${run.summary.costMicros}, now())`);
  for (const t of run.trials) {
    await db.execute(sql`
      insert into bones.eval_results (id, run_id, task_key, trial, passed, score, cost_micros, detail, latency_ms, task_id)
      values (${randomUUID()}, ${id}, ${t.taskKey}, ${t.trial}, ${t.pass}, ${t.score}, ${t.costMicros}, ${JSON.stringify({ status: t.status, grades: t.grades })}::jsonb,
              ${Math.round(t.latencyMs)}, ${t.bonesTaskId})`);
  }
  return id;
}

export function resultsFileName(date: Date, gitSha: string): string {
  return `${date.toISOString().slice(0, 10)}-${gitSha}.json`;
}

/** Add this invocation's runs to the day's results file for the current commit. */
export function writeResultsFile(dir: string, meta: RunMeta, runs: readonly SetRun[], release: ReleaseReport): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, resultsFileName(meta.startedAt, meta.gitSha));
  const existing = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { runs?: unknown[] }) : {};
  const entry = {
    startedAt: meta.startedAt.toISOString(),
    provider: meta.provider,
    countsTowardRelease: release.counted,
    releasePass: release.pass,
    harnessVersion: meta.harnessVersion,
    k: meta.k,
    sets: runs.map((r) => ({
      set: r.set,
      models: r.models,
      summary: r.summary,
      graderCostMicros: r.graderCostMicros,
      trials: r.trials.map((t) => ({ task: t.taskKey, trial: t.trial, pass: t.pass, status: t.status, costMicros: t.costMicros, latencyMs: Math.round(t.latencyMs), grades: t.grades })),
    })),
    release: release.lines.map((l) => ({ key: l.key, pass: l.pass, measured: l.measured, text: l.text })),
  };
  const doc = { app: meta.appId, date: meta.startedAt.toISOString().slice(0, 10), gitSha: meta.gitSha, runs: [...(existing.runs ?? []), entry] };
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}
