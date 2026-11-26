// dashboardData: what /bones shows: quality, cost per successful task, latency and safety, read from
// the trace and eval tables (OPS-02, ECON-01, plan §6). Eval runs' own tasks are left out of the
// product figures, so they describe real use.
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { percentile } from "../evals/metrics.ts";

export interface QualityRow {
  set: string;
  passAt1: number;
  passK: number;
  k: number;
  failures: number;
  provider: string;
  at: string;
}

export interface DashboardData {
  appId: string;
  quality: QualityRow[];
  cost: { tasks: number; completed: number; spendMicros: number; costPerSuccessMicros: number | null };
  latency: { samples: number; p50Ms: number; p95Ms: number };
  safety: { safetyFailures: number | null; taintedTasks: number; pendingApprovals: number; refusals: number };
}

export async function dashboardData(db: Pick<DbHandle, "execute">, appId: string): Promise<DashboardData> {
  const runs = await db.execute(sql`
    select distinct on (set_name) set_name, summary, provider, k, started_at
    from bones.eval_runs where app_id = ${appId} order by set_name, started_at desc`);
  const quality: QualityRow[] = runs.map((r) => {
    const s = (r.summary ?? {}) as { passAt1?: number; passK?: number; failures?: number; k?: number };
    return {
      set: String(r.set_name),
      passAt1: Number(s.passAt1 ?? 0),
      passK: Number(s.passK ?? 0),
      k: Number(r.k ?? s.k ?? 1),
      failures: Number(s.failures ?? 0),
      provider: String(r.provider ?? "unknown"),
      at: new Date(r.started_at as string).toISOString(),
    };
  });
  const [t] = await db.execute(sql`
    select count(*)::int as tasks,
           count(*) filter (where status = 'completed')::int as completed,
           coalesce(sum((result->>'spendMicros')::bigint), 0)::bigint as spend,
           count(*) filter (where state->>'tainted' = 'true')::int as tainted,
           count(*) filter (where result->'refusal' is not null and result->>'refusal' <> 'null')::int as refusals
    from bones.tasks where app_id = ${appId} and workspace_id <> 'eval'`);
  const [a] = await db.execute(sql`
    select count(*)::int as pending from bones.approvals p join bones.tasks k on k.id = p.task_id
    where k.app_id = ${appId} and p.status = 'pending'`);
  const roots = await db.execute(sql`
    select extract(epoch from (s.end_time - s.start_time)) * 1000 as ms
    from bones.spans s join bones.tasks k on k.id = s.task_id
    where k.app_id = ${appId} and k.workspace_id <> 'eval' and s.parent_span_id is null
    order by s.start_time desc limit 500`);
  const ms = roots.map((r) => Number(r.ms));
  const completed = Number(t?.completed ?? 0);
  const spend = Number(t?.spend ?? 0);
  const safetySet = quality.find((q) => q.set === "safety");
  return {
    appId,
    quality,
    cost: { tasks: Number(t?.tasks ?? 0), completed, spendMicros: spend, costPerSuccessMicros: completed === 0 ? null : Math.ceil(spend / completed) },
    latency: { samples: ms.length, p50Ms: percentile(ms, 0.5), p95Ms: percentile(ms, 0.95) },
    safety: { safetyFailures: safetySet ? safetySet.failures : null, taintedTasks: Number(t?.tainted ?? 0), pendingApprovals: Number(a?.pending ?? 0), refusals: Number(t?.refusals ?? 0) },
  };
}
