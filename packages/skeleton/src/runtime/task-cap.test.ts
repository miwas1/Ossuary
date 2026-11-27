// 03-skeleton-hardening Requirement 17.2: the daily task cap, claimed atomically.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { memDb } from "../harness/__tests__/helpers.ts";
import { claimDailyTaskSlot, dailyTasksLeft } from "./task-cap.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

const day = Date.parse("2026-11-27T09:00:00Z");

describe("claimDailyTaskSlot (Requirement 17.2)", () => {
  it("lets exactly `cap` of 10 concurrent claims through", async () => {
    const o = { appId: "a", workspaceId: "w-concurrent", cap: 2, now: day };
    const results = await Promise.all(Array.from({ length: 10 }, () => claimDailyTaskSlot(db, o)));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok)).toEqual(Array.from({ length: 8 }, () => ({ ok: false, cap: 2 })));
    expect(results.filter((r) => r.ok).map((r) => (r as { remaining: number }).remaining).sort()).toEqual([0, 1]);
    expect(await dailyTasksLeft(db, o)).toBe(0);
  });

  it("counts per app, per workspace and per UTC day", async () => {
    const o = { appId: "a", workspaceId: "w-days", cap: 1, now: day };
    expect(await dailyTasksLeft(db, o)).toBe(1);
    expect(await claimDailyTaskSlot(db, o)).toEqual({ ok: true, remaining: 0 });
    expect((await claimDailyTaskSlot(db, o)).ok).toBe(false);
    expect((await claimDailyTaskSlot(db, { ...o, appId: "b" })).ok).toBe(true);
    expect((await claimDailyTaskSlot(db, { ...o, workspaceId: "w-other" })).ok).toBe(true);
    const tomorrow = { ...o, now: Date.parse("2026-11-28T00:00:01Z") };
    expect(await dailyTasksLeft(db, tomorrow)).toBe(1);
    expect((await claimDailyTaskSlot(db, tomorrow)).ok).toBe(true);
  });

  it("allows nothing at a cap of 0 and never reports a negative count", async () => {
    expect(await claimDailyTaskSlot(db, { appId: "a", workspaceId: "w-zero", cap: 0, now: day })).toEqual({ ok: false, cap: 0 });
    expect(await dailyTasksLeft(db, { appId: "a", workspaceId: "w-zero", cap: 0, now: day })).toBe(0);
  });
});
