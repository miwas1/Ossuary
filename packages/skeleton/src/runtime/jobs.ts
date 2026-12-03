// The Postgres job queue (HAR-03, D-119): background work survives a restart. A job is claimed with
// SELECT ... FOR UPDATE SKIP LOCKED under a lease, kept alive by heartbeats, retried with back-off, and
// swept when its worker died. A worker runs a few jobs at once, each under a wall-clock limit, so one
// stuck job can't hold up every visitor. No promise is started that isn't awaited or tracked.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { withdrawPending } from "../guard/approval.ts";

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

/** `signal` is aborted when the job ran out of time or its lease was lost; a handler should stop then. */
export type JobHandler = (job: Job, signal: AbortSignal) => Promise<void>;
export type JobStatus = "queued" | "running" | "done" | "failed";

export const DEFAULT_LEASE_MS = 30_000;
/** A task with no live job is re-enqueued only after this long without a save, so a run in hand is left alone. */
export const ORPHAN_AFTER_MS = 120_000;
/** The longest one job may run, wall clock, unless the worker is told otherwise. */
export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000;
/** How many jobs one worker runs at once, unless told otherwise. */
export const DEFAULT_CONCURRENCY = 2;
/** Once a job was told to stop, how long the worker waits for its handler before moving on. */
const ABANDON_AFTER_MS = 5_000;

/** Why a job's signal was aborted: it ran out of time, or the sweep took it back. */
export class JobStopped extends Error {
  readonly reason: "timeout" | "lease";
  constructor(reason: "timeout" | "lease") {
    super(reason === "timeout" ? "the job ran past its time limit" : "the job's lease was lost");
    this.name = reason === "timeout" ? "JobTimeout" : "JobLeaseLost";
    this.reason = reason;
  }
}

const current = new AsyncLocalStorage<AbortSignal>();

/** The signal of the job this code runs under, if any, so a run started by a handler stops with its job. */
export function jobSignal(): AbortSignal | undefined {
  return current.getStore();
}

const ms = (n: number) => sql`(${n}::double precision * interval '1 millisecond')`;

// Who wants to know that a job was queued in this process, by app. On globalThis, so every copy of this module
// in a Worker reports to the same listeners. The app server listens on Workers only (D-173).
const ENQUEUED = Symbol.for("ossuary.jobs.enqueued");
function listeners(): Map<string, Set<() => void>> {
  const g = globalThis as unknown as Record<symbol, Map<string, Set<() => void>> | undefined>;
  return (g[ENQUEUED] ??= new Map());
}

/** Call `fn` each time this process queues a job for `appId`. Returns the function that stops it. */
export function onEnqueued(appId: string, fn: () => void): () => void {
  const all = listeners();
  let set = all.get(appId);
  if (!set) all.set(appId, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

export async function enqueue(db: Db, j: { appId: string; workspaceId: string; taskId?: string | null; kind: string; payload?: unknown; delayMs?: number; maxAttempts?: number }): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    insert into bones.jobs (id, app_id, workspace_id, task_id, kind, payload, max_attempts, run_after)
    values (${id}, ${j.appId}, ${j.workspaceId}, ${j.taskId ?? null}, ${j.kind}, ${JSON.stringify(j.payload ?? {})}::jsonb, ${j.maxAttempts ?? 3}, now() + ${ms(j.delayMs ?? 0)})`);
  notifyJobEnqueued(j.appId);
  return id;
}

/** Notify local workers after the job's row has committed. */
export function notifyJobEnqueued(appId: string): void {
  for (const fn of listeners().get(appId) ?? []) {
    try {
      fn();
    } catch {
      // a listener's failure is not the enqueue's
    }
  }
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

/**
 * Claim the oldest due job for this app, or none. Two workers never get the same one. `freshOnly` claims only
 * jobs never tried: a Worker's request-time drain (about 30 seconds) leaves a retry to its cron run (D-173).
 */
export async function claimJob(db: Db, appId: string, leaseMs = DEFAULT_LEASE_MS, opts: { freshOnly?: boolean } = {}): Promise<Job | undefined> {
  const rows = await db.execute(sql`
    update bones.jobs set status = 'running', attempts = attempts + 1, lease_until = now() + ${ms(leaseMs)}, heartbeat_at = now(), updated_at = now()
    where id = (
      select id from bones.jobs where app_id = ${appId} and status = 'queued' and run_after <= now()${opts.freshOnly ? sql` and attempts = 0` : sql``}
      order by run_after, created_at for update skip locked limit 1)
    returning id, app_id, workspace_id, task_id, kind, payload, attempts, max_attempts`);
  return rows[0] ? toJob(rows[0]) : undefined;
}

/**
 * Extend a running job's lease. False when the job is no longer this worker's: it was swept, or swept and
 * claimed again (a new attempt), which `attempts` tells apart.
 */
export async function heartbeat(db: Db, id: string, leaseMs = DEFAULT_LEASE_MS, attempts?: number): Promise<boolean> {
  const rows = await db.execute(sql`
    update bones.jobs set lease_until = now() + ${ms(leaseMs)}, heartbeat_at = now(), updated_at = now()
    where id = ${id} and status = 'running' ${attempts === undefined ? sql`` : sql`and attempts = ${attempts}`} returning id`);
  return rows.length > 0;
}

/** Pure: where a job goes after an attempt, or after its lease ran out (`ok: false`). */
export function nextStatus(attempts: number, maxAttempts: number, ok: boolean): Exclude<JobStatus, "running"> {
  if (ok) return "done";
  return attempts < maxAttempts ? "queued" : "failed";
}

/** Pure: the wait before attempt `attempts + 1`: 2, 4, 8 … seconds, at most a minute. */
export const backoffMs = (attempts: number) => Math.min(60_000, 1_000 * 2 ** Math.max(1, attempts));

/**
 * Record an attempt's outcome. Only this attempt of a job still `running` is changed, so a swept job isn't
 * finished twice. A `run` job that failed for good fails its task (see `failStuckTasks`).
 */
export async function finishJob(db: Db, job: Pick<Job, "id" | "attempts" | "maxAttempts">, outcome: { ok: true } | { ok: false; error: string }): Promise<Exclude<JobStatus, "running"> | undefined> {
  const status = nextStatus(job.attempts, job.maxAttempts, outcome.ok);
  const rows = await db.execute(sql`
    update bones.jobs set status = ${status}, lease_until = null, error = ${outcome.ok ? null : outcome.error.slice(0, 200)},
      run_after = now() + ${ms(status === "queued" ? backoffMs(job.attempts) : 0)}, updated_at = now()
    where id = ${job.id} and status = 'running' and attempts = ${job.attempts} returning app_id, kind, task_id`);
  const row = rows[0];
  if (!row) return undefined;
  if (status === "failed" && row.kind === "run" && row.task_id) await failStuckTasks(db, String(row.app_id), String(row.task_id));
  return status;
}

/** What a visitor sees for a task whose run job failed for good: the class and a plain sentence, never the cause's text. */
export const JOB_FAILED = { class: "JobFailed", message: "the task could not be run to the end; nothing more will be tried" } as const;

/**
 * A queued or running task whose latest `run` job failed for good, with no live job, ends `failed` with a safe
 * error, and its pending approvals are closed. It is never resumed again (03 Requirement 15).
 */
async function failStuckTasks(db: Db, appId: string, taskId?: string): Promise<number> {
  const rows = await db.execute(sql`
    update bones.tasks t set status = 'failed', claimed_by = null, claim_until = null, updated_at = now(),
      error_class = ${JOB_FAILED.class}, error_message = ${JOB_FAILED.message},
      result = jsonb_build_object('taskId', t.id, 'traceId', t.trace_id, 'status', 'failed',
        'error', jsonb_build_object('class', ${JOB_FAILED.class}::text, 'message', ${JOB_FAILED.message}::text),
        'steps', coalesce((t.state->'budget'->>'steps')::bigint, 0), 'spendMicros', coalesce((t.state->'budget'->>'spendMicros')::bigint, 0))
    where t.app_id = ${appId} and t.status in ('queued', 'running') ${taskId === undefined ? sql`` : sql`and t.id = ${taskId}`}
      and (select j.status from bones.jobs j where j.task_id = t.id and j.kind = 'run' order by j.created_at desc, j.updated_at desc limit 1) = 'failed'
      and not exists (select 1 from bones.jobs j where j.task_id = t.id and j.status in ('queued', 'running'))
    returning t.id, t.workspace_id`);
  for (const r of rows) {
    await withdrawPending(db, { taskId: String(r.id), actor: `agent:${appId}`, onBehalfOf: `workspace:${String(r.workspace_id)}`, reason: "the task failed" });
  }
  return rows.length;
}

/**
 * Recover from a dead worker: a running job whose lease ran out goes back to the queue, or fails when it
 * has no attempts left; a task whose run job failed for good ends `failed`; and a queued or running task
 * with no live job, no live claim and no failed run job gets a `run` job, so it resumes from its saved state.
 */
export async function sweep(db: Db, appId: string, opts: { orphanAfterMs?: number } = {}): Promise<{ requeued: number; failed: number; resumed: number; tasksFailed: number }> {
  const expired = await db.execute(sql`
    update bones.jobs set status = case when attempts < max_attempts then 'queued' else 'failed' end, lease_until = null,
      error = 'lease expired', run_after = now(), updated_at = now()
    where app_id = ${appId} and status = 'running' and lease_until < now() returning status`);
  const tasksFailed = await failStuckTasks(db, appId);
  const orphans = await db.execute(sql`
    select t.id, t.workspace_id from bones.tasks t
    where t.app_id = ${appId} and t.status in ('queued', 'running') and t.updated_at < now() - ${ms(opts.orphanAfterMs ?? ORPHAN_AFTER_MS)}
      and (t.claim_until is null or t.claim_until < now())
      and not exists (select 1 from bones.jobs j where j.task_id = t.id and j.status in ('queued', 'running'))
      and coalesce((select j.status from bones.jobs j where j.task_id = t.id and j.kind = 'run' order by j.created_at desc, j.updated_at desc limit 1), '') <> 'failed'`);
  for (const t of orphans) await enqueue(db, { appId, workspaceId: String(t.workspace_id), taskId: String(t.id), kind: "run" });
  return { requeued: expired.filter((r) => r.status === "queued").length, failed: expired.filter((r) => r.status === "failed").length, resumed: orphans.length, tasksFailed };
}

export interface WorkerOptions {
  db(): Promise<Db>;
  appId: string;
  handlers: Record<string, JobHandler>;
  leaseMs?: number;
  pollMs?: number;
  /** The longest one job may run, wall clock: its signal is aborted then and the attempt fails (default 10 minutes). */
  jobTimeoutMs?: number;
  /** How many jobs run at once, so one slow job doesn't hold up the rest (default 2). */
  concurrency?: number;
  /** Called with a failure's class name; never with its message. */
  onError?(kind: string, errorClass: string): void;
}

export interface DrainOptions {
  /** Stop claiming jobs after this long; a job in hand runs on (its own time limit still applies). */
  maxMs: number;
  /** Claim only jobs never tried (see claimJob). */
  freshOnly?: boolean;
  /**
   * Once nothing is due, keep looking this long (every pollMs) before stopping: a job queued inside a
   * transaction, or at the end of a streamed reply, shows up a moment after the drain started.
   */
  idleMs?: number;
}

export interface Worker {
  /** Claim, run and finish one job. Returns false when the queue had nothing due. */
  tick(opts?: { freshOnly?: boolean }): Promise<boolean>;
  /**
   * Sweep, then run due jobs one at a time until none is due or `maxMs` has passed; returns how many ran. For a
   * platform without a long-lived process (a Worker's waitUntil or cron run) instead of `start`.
   */
  drain(opts: DrainOptions): Promise<number>;
  start(): void;
  /** Stop polling and wait for the jobs in hand. */
  stop(): Promise<void>;
}

/** Wait for `work`; once `signal` aborts, wait a little longer and then give up on it, failing with the abort reason. */
function settleOrAbandon(work: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      timer = setTimeout(() => reject(signal.reason), ABANDON_AFTER_MS);
      timer.unref?.();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    const done = (err?: unknown) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      // A job told to stop didn't finish its work, whatever its handler returned.
      if (signal.aborted) reject(signal.reason);
      else if (err !== undefined) reject(err);
      else resolve();
    };
    work.then(() => done(), (err: unknown) => done(err ?? new Error("job failed")));
  });
}

export function createWorker(o: WorkerOptions): Worker {
  const leaseMs = o.leaseMs ?? DEFAULT_LEASE_MS;
  const pollMs = o.pollMs ?? 500;
  const timeoutMs = o.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.floor(o.concurrency ?? DEFAULT_CONCURRENCY));
  let running = false;
  let loop: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  const inHand = new Set<Promise<void>>();

  async function runJob(db: Db, job: Job): Promise<void> {
    const ac = new AbortController();
    const limit = setTimeout(() => ac.abort(new JobStopped("timeout")), timeoutMs);
    limit.unref?.();
    // A heartbeat that finds the job taken back stops the run in hand: the job will run again elsewhere.
    const beat = setInterval(() => {
      void heartbeat(db, job.id, leaseMs, job.attempts).then(
        (mine) => {
          if (!mine && !ac.signal.aborted) ac.abort(new JobStopped("lease"));
        },
        () => undefined,
      );
    }, Math.max(1, Math.floor(leaseMs / 3)));
    let failure: unknown;
    try {
      const handler = o.handlers[job.kind];
      if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
      const work = current.run(ac.signal, () => handler(job, ac.signal));
      work.catch(() => undefined); // awaited below; a handler abandoned after a stop must not reject unheard
      await settleOrAbandon(work, ac.signal);
    } catch (err) {
      failure = err ?? new Error("job failed");
    } finally {
      clearTimeout(limit);
      clearInterval(beat);
    }
    if (failure instanceof JobStopped && failure.reason === "lease") return; // not this worker's job any more
    if (failure === undefined) {
      await finishJob(db, job, { ok: true });
      return;
    }
    const errorClass = failure instanceof Error ? failure.name : "Error";
    o.onError?.(job.kind, errorClass);
    await finishJob(db, job, { ok: false, error: errorClass });
  }

  async function tick(opts: { freshOnly?: boolean } = {}): Promise<boolean> {
    const db = await o.db();
    const job = await claimJob(db, o.appId, leaseMs, opts);
    if (!job) return false;
    await runJob(db, job);
    return true;
  }

  async function drain(opts: DrainOptions): Promise<number> {
    const deadline = Date.now() + opts.maxMs;
    await sweep(await o.db(), o.appId);
    let ran = 0;
    let idleSince: number | undefined;
    while (Date.now() < deadline) {
      if (await tick({ freshOnly: opts.freshOnly === true })) {
        ran++;
        idleSince = undefined;
        continue;
      }
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= (opts.idleMs ?? 0)) break;
      await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
    }
    return ran;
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
    drain,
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
            // Claim another job while there is room; each runs on its own and wakes the loop when done.
            if (inHand.size < concurrency) {
              const db = await o.db();
              const job = await claimJob(db, o.appId, leaseMs);
              if (job) {
                const p: Promise<void> = runJob(db, job)
                  .catch((err: unknown) => o.onError?.("worker", err instanceof Error ? err.name : "Error"))
                  .finally(() => {
                    inHand.delete(p);
                    wake?.();
                  });
                inHand.add(p);
                continue;
              }
            }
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
      await Promise.all([...inHand]);
    },
  };
}
