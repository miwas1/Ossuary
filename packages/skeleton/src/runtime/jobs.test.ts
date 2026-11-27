// 03-skeleton-hardening Requirement 15: the job queue, the worker and the sweep.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { memDb } from "../harness/__tests__/helpers.ts";
import { backoffMs, claimJob, createWorker, enqueue, finishJob, heartbeat, JOB_FAILED, jobSignal, JobStopped, nextStatus, sweep } from "./jobs.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

const job = async (id: string) => (await db.execute(sql`select status, attempts, error, lease_until, run_after > now() as delayed from bones.jobs where id = ${id}`))[0]!;
const expire = (id: string) => db.execute(sql`update bones.jobs set lease_until = now() - interval '1 second' where id = ${id}`);
const due = (id: string) => db.execute(sql`update bones.jobs set run_after = now() where id = ${id}`);

describe("jobs (03 Requirement 15)", () => {
  it("decides the next status and the back-off in pure functions", () => {
    expect(nextStatus(1, 3, true)).toBe("done");
    expect(nextStatus(1, 3, false)).toBe("queued");
    expect(nextStatus(3, 3, false)).toBe("failed");
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([2_000, 4_000, 8_000, 60_000]);
  });

  it("claims the oldest due job once, under a lease, and counts the attempt", async () => {
    const first = await enqueue(db, { appId: "claim", workspaceId: "w", taskId: "t1", kind: "run", payload: { n: 1 } });
    const later = await enqueue(db, { appId: "claim", workspaceId: "w", kind: "run", delayMs: 60_000 });
    await enqueue(db, { appId: "another-app", workspaceId: "w", kind: "run" });
    const [a, b] = await Promise.all([claimJob(db, "claim"), claimJob(db, "claim")]);
    const got = [a, b].filter(Boolean);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: first, taskId: "t1", kind: "run", payload: { n: 1 }, attempts: 1, maxAttempts: 3 });
    expect(await job(first)).toMatchObject({ status: "running", attempts: 1 });
    expect((await job(first)).lease_until).not.toBeNull();
    expect(await job(later)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await heartbeat(db, first)).toBe(true);
    expect(await heartbeat(db, later)).toBe(false);
  });

  it("finishes a job done, back to the queue with a delay, or failed when attempts run out", async () => {
    const ok = await enqueue(db, { appId: "finish", workspaceId: "w", kind: "run" });
    expect(await finishJob(db, (await claimJob(db, "finish"))!, { ok: true })).toBe("done");
    expect(await job(ok)).toMatchObject({ status: "done", lease_until: null });
    expect(await finishJob(db, { id: ok, attempts: 1, maxAttempts: 3 }, { ok: true })).toBeUndefined(); // not running any more

    const flaky = await enqueue(db, { appId: "finish", workspaceId: "w", kind: "run", maxAttempts: 2 });
    expect(await finishJob(db, (await claimJob(db, "finish"))!, { ok: false, error: "ProviderError" })).toBe("queued");
    expect(await job(flaky)).toMatchObject({ status: "queued", attempts: 1, error: "ProviderError", delayed: true });
    expect(await claimJob(db, "finish")).toBeUndefined(); // not due yet
    await due(flaky);
    expect(await finishJob(db, (await claimJob(db, "finish"))!, { ok: false, error: "ProviderError" })).toBe("failed");
    expect(await job(flaky)).toMatchObject({ status: "failed", attempts: 2 });
  });

  it("sweeps an expired lease back to the queue, fails it when attempts ran out, and resumes orphaned tasks", async () => {
    const a = await enqueue(db, { appId: "sweep", workspaceId: "w", kind: "run" });
    const b = await enqueue(db, { appId: "sweep", workspaceId: "w", kind: "run", maxAttempts: 1 });
    const live = await enqueue(db, { appId: "sweep", workspaceId: "w", kind: "run" });
    for (let i = 0; i < 3; i += 1) await claimJob(db, "sweep");
    await expire(a);
    await expire(b);
    await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, updated_at) values
        ('orphan', 'sweep', 'w', 'GEN-A1-R1', 't', 'running', '{}'::jsonb, now() - interval '10 minutes'),
        ('fresh', 'sweep', 'w', 'GEN-A1-R1', 't', 'running', '{}'::jsonb, now()),
        ('ended', 'sweep', 'w', 'GEN-A1-R1', 't', 'completed', '{}'::jsonb, now() - interval '10 minutes')`);
    expect(await sweep(db, "sweep")).toEqual({ requeued: 1, failed: 1, resumed: 1, tasksFailed: 0 });
    expect(await job(a)).toMatchObject({ status: "queued", error: "lease expired" });
    expect(await job(b)).toMatchObject({ status: "failed" });
    expect(await job(live)).toMatchObject({ status: "running" });
    const resumed = await db.execute(sql`select task_id, kind from bones.jobs where app_id = 'sweep' and task_id is not null`);
    expect(resumed).toEqual([{ task_id: "orphan", kind: "run" }]);
    expect((await sweep(db, "sweep")).resumed).toBe(0); // the orphan now has a live job
    // A job the sweep took back can't be finished by the worker that lost it.
    expect(await finishJob(db, { id: a, attempts: 1, maxAttempts: 3 }, { ok: true })).toBeUndefined();
  });

  it("runs jobs through their handlers, records a failure's class only, and waits for the job in hand on stop", async () => {
    const ran: string[] = [];
    const errors: string[] = [];
    let release = () => {};
    const worker = createWorker({
      db: async () => db,
      appId: "worker",
      pollMs: 5,
      handlers: {
        run: async (j) => void ran.push(String(j.taskId)),
        boom: async () => {
          throw new TypeError("the secret is hunter2");
        },
        slow: () => new Promise<void>((r) => (release = () => (ran.push("slow"), r()))),
      },
      onError: (kind, errorClass) => void errors.push(`${kind}:${errorClass}`),
    });
    await enqueue(db, { appId: "worker", workspaceId: "w", taskId: "t1", kind: "run" });
    const bad = await enqueue(db, { appId: "worker", workspaceId: "w", kind: "boom", maxAttempts: 1 });
    const unknown = await enqueue(db, { appId: "worker", workspaceId: "w", kind: "nope", maxAttempts: 1 });
    expect(await worker.tick()).toBe(true);
    expect(await worker.tick()).toBe(true);
    expect(await worker.tick()).toBe(true);
    expect(await worker.tick()).toBe(false);
    expect(ran).toEqual(["t1"]);
    expect(await job(bad)).toMatchObject({ status: "failed", error: "TypeError" });
    expect(await job(unknown)).toMatchObject({ status: "failed", error: "Error" });
    expect(errors).toEqual(["boom:TypeError", "nope:Error"]);

    const slow = await enqueue(db, { appId: "worker", workspaceId: "w", kind: "slow" });
    worker.start();
    await expect.poll(async () => (await job(slow)).status, { timeout: 5_000 }).toBe("running");
    let stopped = false;
    const stopping = worker.stop().then(() => void (stopped = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopped).toBe(false); // stop waits for the job in hand
    release();
    await stopping;
    expect(await job(slow)).toMatchObject({ status: "done" });
    expect(ran).toEqual(["t1", "slow"]);
  });

  it("fails a task whose run job failed for good, and the sweep never resumes it", async () => {
    await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state) values
        ('poison', 'poison', 'w', 'EXT-A1-R1', 'tr', 'queued', '{}'::jsonb, '{"budget":{"steps":2,"spendMicros":40}}'::jsonb)`);
    await db.execute(sql`insert into bones.approvals (id, task_id, action, status, workspace_id) values ('poison:ap', 'poison', 'send', 'pending', 'w')`);
    await enqueue(db, { appId: "poison", workspaceId: "w", taskId: "poison", kind: "run", maxAttempts: 1 });
    const worker = createWorker({
      db: async () => db,
      appId: "poison",
      handlers: { run: () => Promise.reject(new Error("relation does not exist: secret_table")) },
      onError: () => {},
    });
    expect(await worker.tick()).toBe(true);
    const task = (await db.execute(sql`select status, error_class, error_message, result from bones.tasks where id = 'poison'`))[0]!;
    expect(task).toMatchObject({ status: "failed", error_class: JOB_FAILED.class, error_message: JOB_FAILED.message });
    expect(task.result).toEqual({ taskId: "poison", traceId: "tr", status: "failed", error: { ...JOB_FAILED }, steps: 2, spendMicros: 40 });
    expect(JSON.stringify(task)).not.toContain("secret_table");
    expect((await db.execute(sql`select status from bones.approvals where id = 'poison:ap'`))[0]).toEqual({ status: "rejected" });
    // Even a task left queued with a failed run job (before this fix) is failed, never resumed.
    await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, updated_at) values
        ('stuck', 'poison', 'w', 'EXT-A1-R1', 'tr', 'running', '{}'::jsonb, now() - interval '10 minutes')`);
    await db.execute(sql`insert into bones.jobs (id, app_id, workspace_id, task_id, kind, status, attempts) values ('stuck-job', 'poison', 'w', 'stuck', 'run', 'failed', 3)`);
    expect(await sweep(db, "poison", { orphanAfterMs: 0 })).toMatchObject({ resumed: 0, tasksFailed: 1 });
    expect(await sweep(db, "poison", { orphanAfterMs: 0 })).toMatchObject({ resumed: 0, tasksFailed: 0 });
    expect((await db.execute(sql`select count(*)::int as n from bones.jobs where task_id in ('poison', 'stuck') and status = 'queued'`))[0]).toEqual({ n: 0 });
  });

  it("leaves a task with a live claim to its runner", async () => {
    await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, updated_at, claimed_by, claim_until) values
        ('claimed', 'claims', 'w', 'EXT-A1-R1', 't', 'running', '{}'::jsonb, now() - interval '10 minutes', 'runner-1', now() + interval '1 minute')`);
    expect((await sweep(db, "claims")).resumed).toBe(0);
    await db.execute(sql`update bones.tasks set claim_until = now() - interval '1 second' where id = 'claimed'`);
    expect((await sweep(db, "claims")).resumed).toBe(1);
  });

  it("runs jobs side by side, and a slow one doesn't hold up the next", async () => {
    let release = () => {};
    const ran: string[] = [];
    const worker = createWorker({
      db: async () => db,
      appId: "side",
      pollMs: 5,
      concurrency: 2,
      handlers: {
        slow: () => new Promise<void>((r) => (release = () => r())),
        quick: async () => void ran.push("quick"),
      },
    });
    const slow = await enqueue(db, { appId: "side", workspaceId: "w", kind: "slow" });
    await enqueue(db, { appId: "side", workspaceId: "w", kind: "quick", delayMs: 20 });
    worker.start();
    await expect.poll(() => ran, { timeout: 5_000 }).toEqual(["quick"]);
    expect(await job(slow)).toMatchObject({ status: "running" });
    release();
    await worker.stop();
    expect(await job(slow)).toMatchObject({ status: "done" });
  });

  it("aborts a job that runs past its time limit, and gives its handler the signal", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const worker = createWorker({
      db: async () => db,
      appId: "timeout",
      jobTimeoutMs: 50,
      handlers: {
        hang: (_job, signal) => {
          seen.push(jobSignal(), signal);
          return new Promise<void>((_r, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error)));
        },
      },
      onError: () => {},
    });
    const id = await enqueue(db, { appId: "timeout", workspaceId: "w", kind: "hang" });
    expect(await worker.tick()).toBe(true);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[1]?.reason).toBeInstanceOf(JobStopped);
    expect(await job(id)).toMatchObject({ status: "queued", error: "JobTimeout" });
  });

  it("stops the run in hand when a heartbeat finds the job taken back, and leaves the job alone", async () => {
    let reason: unknown;
    const worker = createWorker({
      db: async () => db,
      appId: "lost",
      leaseMs: 60,
      handlers: {
        run: async (j, signal) => {
          await db.execute(sql`update bones.jobs set status = 'queued', lease_until = null where id = ${j.id}`); // the sweep took it back
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
          reason = signal.reason;
        },
      },
    });
    const id = await enqueue(db, { appId: "lost", workspaceId: "w", kind: "run" });
    expect(await worker.tick()).toBe(true);
    expect((reason as JobStopped).reason).toBe("lease");
    expect(await job(id)).toMatchObject({ status: "queued", error: null });
  });
});
