// The daily task cap (03 Requirement 17.2, OPS-06): `limits.max_tasks_per_workspace_per_day` per app and
// workspace, per UTC day. A slot is claimed with one conditional upsert on a counter in bones.rate_limits,
// so concurrent requests can never pass the cap (counting tasks and then inserting could). A claimed slot
// stays used even if the task then fails to start.
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { pruneRateLimits } from "../mcp/rate-limit.ts";

type Db = Pick<DbHandle, "execute">;

export interface DailyTaskCap {
  appId: string;
  workspaceId: string;
  /** Tasks allowed per UTC day; 0 or less allows none. */
  cap: number;
  /** For tests: the clock, in epoch milliseconds. */
  now?: number;
}

const keyOf = (o: DailyTaskCap) => `task-cap:${o.appId}:${o.workspaceId}`;
const dayOf = (now: number) => `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;

/** Claim one of today's task slots for a workspace. `remaining` is what is left after this one. */
export async function claimDailyTaskSlot(db: Db, o: DailyTaskCap): Promise<{ ok: true; remaining: number } | { ok: false; cap: number }> {
  if (!(o.cap >= 1)) return { ok: false, cap: Math.max(0, o.cap) };
  const now = o.now ?? Date.now();
  const rows = await db.execute(sql`
    insert into bones.rate_limits (key, window_start, count) values (${keyOf(o)}, ${dayOf(now)}, 1)
    on conflict (key, window_start) do update set count = bones.rate_limits.count + 1
    where bones.rate_limits.count < ${Math.floor(o.cap)}
    returning count`);
  if (rows.length === 0) return { ok: false, cap: o.cap };
  const count = Number(rows[0]!.count);
  // The first claim of a day is a good moment to drop windows nobody reads any more.
  if (count === 1) await pruneRateLimits(db, now).catch(() => undefined);
  return { ok: true, remaining: Math.max(0, Math.floor(o.cap) - count) };
}

/** How many of today's task slots a workspace has left, without claiming one. */
export async function dailyTasksLeft(db: Db, o: DailyTaskCap): Promise<number> {
  const rows = await db.execute(sql`select count from bones.rate_limits where key = ${keyOf(o)} and window_start = ${dayOf(o.now ?? Date.now())}`);
  return Math.max(0, Math.floor(o.cap) - Number(rows[0]?.count ?? 0));
}
