import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { memDb } from "../harness/__tests__/helpers.ts";
import { claimJob, enqueue, finishJob, heartbeat, sweep, type Job } from "./jobs.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

// What can happen to the queue, in any order: a worker claims a job; a worker in hand of one finishes
// it well or badly, sends a heartbeat, or dies (its lease is left to run out); time passes for queued
// jobs; and the sweep runs.
const op = fc.oneof(
  fc.constant({ type: "claim" as const }),
  fc.record({ type: fc.constant("finish" as const), pick: fc.nat(), ok: fc.boolean() }),
  fc.record({ type: fc.constant("heartbeat" as const), pick: fc.nat() }),
  fc.record({ type: fc.constant("crash" as const), pick: fc.nat() }),
  fc.constant({ type: "wait" as const }),
  fc.constant({ type: "sweep" as const }),
);

let run = 0;

describe("job queue properties", { timeout: 300_000 }, () => {
  // Feature: 03-skeleton-hardening, Property P3-5: Every claimed job ends done, failed or resumable
  it("P3-5: every claimed job ends done, failed or queued again, and none stays running past its lease after a sweep", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 3 }), fc.array(op, { maxLength: 14 }), async (jobs, maxAttempts, ops) => {
        const appId = `p35-${++run}`;
        for (let i = 0; i < jobs; i += 1) await enqueue(db, { appId, workspaceId: "w", kind: "run", maxAttempts });
        const inHand: Job[] = [];
        const claimed = new Set<string>();
        const take = (pick: number) => (inHand.length ? inHand.splice(pick % inHand.length, 1)[0] : undefined);
        for (const o of ops) {
          if (o.type === "claim") {
            const job = await claimJob(db, appId, 30_000);
            if (job) {
              expect(inHand.some((j) => j.id === job.id)).toBe(false); // never handed to two workers
              inHand.push(job);
              claimed.add(job.id);
            }
          } else if (o.type === "finish") {
            const job = take(o.pick);
            if (job) await finishJob(db, job, o.ok ? { ok: true } : { ok: false, error: "Error" });
          } else if (o.type === "heartbeat") {
            const job = inHand[inHand.length ? o.pick % inHand.length : 0];
            if (job) expect(await heartbeat(db, job.id, 30_000)).toBe(true);
          } else if (o.type === "crash") {
            const job = take(o.pick);
            if (job) await db.execute(sql`update bones.jobs set lease_until = now() - interval '1 second' where id = ${job.id}`);
          } else if (o.type === "wait") {
            await db.execute(sql`update bones.jobs set run_after = now() where app_id = ${appId} and status = 'queued'`);
          } else {
            await sweep(db, appId);
          }
        }
        // The workers still holding a job die too, and then the sweep runs.
        for (const job of inHand) await db.execute(sql`update bones.jobs set lease_until = now() - interval '1 second' where id = ${job.id}`);
        await sweep(db, appId);
        const rows = await db.execute(sql`select id, status, attempts, max_attempts from bones.jobs where app_id = ${appId}`);
        expect(rows).toHaveLength(jobs);
        for (const r of rows) {
          expect(["queued", "done", "failed"]).toContain(r.status);
          expect(Number(r.attempts)).toBeLessThanOrEqual(Number(r.max_attempts));
          if (r.status === "failed") expect(Number(r.attempts)).toBe(Number(r.max_attempts));
          if (!claimed.has(String(r.id))) expect(r).toMatchObject({ status: "queued", attempts: 0 });
        }
      }),
      { numRuns: 100 },
    );
  });
});
