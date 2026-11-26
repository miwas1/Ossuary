// The Postgres job queue (HAR-03, D-119): background work survives a restart. A job is claimed with
// SELECT ... FOR UPDATE SKIP LOCKED under a lease, kept alive by heartbeats, retried with back-off, and
// swept when its worker died. No promise is started that isn't awaited or tracked.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";

type Db = Pick<DbHandle, "execute">;

export interface Job {
  id: string;
  appId: string;
  workspaceId: string;
  taskId: string | null;
  kind: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

export type JobHandler = (job: Job) => Promise<void>;
export type JobStatus = "queued" | "running" | "done" | "failed";

export const DEFAULT_LEASE_MS = 30_000;
/** A task with no live job is re-enqueued only after this long without a save, so a run in hand is left alone. */
export const ORPHAN_AFTER_MS = 120_000;

const ms = (n: number) => sql`(${n}::double precision * interval '1 millisecond')`;

export async function enqueue(db: Db, j: { appId: string; workspaceId: string; taskId?: string | null; kind: string; payload?: unknown; delayMs?: number; maxAttempts?: number }): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    insert into bones.jobs (id, app_id, workspace_id, task_id, kind, payload, max_attempts, run_after)
    values (${id}, ${j.appId}, ${j.workspaceId}, ${j.taskId ?? null}, ${j.kind}, ${JSON.stringify(j.payload ?? {})}::jsonb, ${j.maxAttempts ?? 3}, now() + ${ms(j.delayMs ?? 0)})`);
  return id;
}

const toJob = (r: Record<string, unknown>): Job => ({
  id: String(r.id),
  appId: String(r.app_id),
  workspaceId: String(r.workspace_id),
  taskId: (r.task_id as string | null) ?? null,
  kind: String(r.kind),
  payload: r.payload,
  attempts: Number(r.attempts),
  maxAttempts: Number(r.max_attempts),
});

/** Claim the oldest due job for this app, or none. Two workers never get the same one. */
export async function claimJob(db: Db, appId: string, leaseMs = DEFAULT_LEASE_MS): Promise<Job | undefined> {
  const rows = await db.execute(sql`
    update bones.jobs set status = 'running', attempts = attempts + 1, lease_until = now() + ${ms(leaseMs)}, heartbeat_at = now(), updated_at = now()
    where id = (
      select id from bones.jobs where app_id = ${appId} and status = 'queued' and run_after <= now()
      order by run_after, created_at for update skip locked limit 1)
    returning id, app_id, workspace_id, task_id, kind, payload, attempts, max_attempts`);
  return rows[0] ? toJob(rows[0]) : undefined;
}

/** Extend a running job's lease. False when the job is no longer this worker's (it was swept). */
export async function heartbeat(db: Db, id: string, leaseMs = DEFAULT_LEASE_MS): Promise<boolean> {
  const rows = await db.execute(sql`
    update bones.jobs set lease_until = now() + ${ms(leaseMs)}, heartbeat_at = now(), updated_at = now() where id = ${id} and status = 'running' returning id`);
  return rows.length > 0;
}

/** Pure: where a job goes after an attempt, or after its lease ran out (`ok: false`). */
export function nextStatus(attempts: number, maxAttempts: number, ok: boolean): Exclude<JobStatus, "running"> {
  if (ok) return "done";
  return attempts < maxAttempts ? "queued" : "failed";
}

/** Pure: the wait before attempt `attempts + 1`: 2, 4, 8 … seconds, at most a minute. */
export const backoffMs = (attempts: number) => Math.min(60_000, 1_000 * 2 ** Math.max(1, attempts));

/** Record an attempt's outcome. Only a job still `running` is changed, so a swept job isn't finished twice. */
export async function finishJob(db: Db, job: Pick<Job, "id" | "attempts" | "maxAttempts">, outcome: { ok: true } | { ok: false; error: string }): Promise<Exclude<JobStatus, "running"> | undefined> {
  const status = nextStatus(job.attempts, job.maxAttempts, outcome.ok);
  const rows = await db.execute(sql`
    update bones.jobs set status = ${status}, lease_until = null, error = ${outcome.ok ? null : outcome.error.slice(0, 200)},
      run_after = now() + ${ms(status === "queued" ? backoffMs(job.attempts) : 0)}, updated_at = now()
    where id = ${job.id} and status = 'running' returning id`);
  return rows.length > 0 ? status : undefined;
}

/**
 * Recover from a dead worker: a running job whose lease ran out goes back to the queue, or fails when it
 * has no attempts left; and a queued or running task with no live job gets a `run` job, so it resumes
 * from its saved state.
 */
export async function sweep(db: Db, appId: string, opts: { orphanAfterMs?: number } = {}): Promise<{ requeued: number; failed: number; resumed: number }> {
  const expired = await db.execute(sql`
    update bones.jobs set status = case when attempts < max_attempts then 'queued' else 'failed' end, lease_until = null,
      error = 'lease expired', run_after = now(), updated_at = now()
    where app_id = ${appId} and status = 'running' and lease_until < now() returning status`);
  const orphans = await db.execute(sql`
    select t.id, t.workspace_id from bones.tasks t
    where t.app_id = ${appId} and t.status in ('queued', 'running') and t.updated_at < now() - ${ms(opts.orphanAfterMs ?? ORPHAN_AFTER_MS)}
      and not exists (select 1 from bones.jobs j where j.task_id = t.id and j.status in ('queued', 'running'))`);
  for (const t of orphans) await enqueue(db, { appId, workspaceId: String(t.workspace_id), taskId: String(t.id), kind: "run" });
  return { requeued: expired.filter((r) => r.status === "queued").length, failed: expired.filter((r) => r.status === "failed").length, resumed: orphans.length };
}

export interface WorkerOptions {
  db(): Promise<Db>;
  appId: string;
  handlers: Record<string, JobHandler>;
  leaseMs?: number;
  pollMs?: number;
  /** Called with a failure's class name; never with its message. */
  onError?(kind: string, errorClass: string): void;
}

export interface Worker {
  /** Claim, run and finish one job. Returns false when the queue had nothing due. */
  tick(): Promise<boolean>;
  start(): void;
  /** Stop polling and wait for the job in hand. */
  stop(): Promise<void>;
}

export function createWorker(o: WorkerOptions): Worker {
  const leaseMs = o.leaseMs ?? DEFAULT_LEASE_MS;
  const pollMs = o.pollMs ?? 500;
  let running = false;
  let loop: Promise<void> | undefined;
  let wake: (() => void) | undefined;

  async function tick(): Promise<boolean> {
    const db = await o.db();
    const job = await claimJob(db, o.appId, leaseMs);
    if (!job) return false;
    const beat = setInterval(() => void heartbeat(db, job.id, leaseMs).catch(() => undefined), Math.max(1, Math.floor(leaseMs / 3)));
    try {
      const handler = o.handlers[job.kind];
      if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
      await handler(job);
      await finishJob(db, job, { ok: true });
    } catch (err) {
      const errorClass = err instanceof Error ? err.name : "Error";
      o.onError?.(job.kind, errorClass);
      await finishJob(db, job, { ok: false, error: errorClass });
    } finally {
      clearInterval(beat);
    }
    return true;
  }

  const pause = (n: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, n);
      t.unref?.();
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  return {
    tick,
    start() {
      if (running) return;
      running = true;
      loop = (async () => {
        let lastSweep = 0;
        while (running) {
          try {
            if (Date.now() - lastSweep >= leaseMs) {
              lastSweep = Date.now();
              await sweep(await o.db(), o.appId);
            }
            if (await tick()) continue;
          } catch (err) {
            o.onError?.("worker", err instanceof Error ? err.name : "Error");
          }
          await pause(pollMs);
        }
      })();
    },
    async stop() {
      running = false;
      wake?.();
      await loop;
      loop = undefined;
    },
  };
}
