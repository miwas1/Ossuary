// A per-caller, per-minute rate limit kept in bones.rate_limits, so every instance that shares the
// database shares the count (INT-08, D-92). One atomic statement per request.
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";

export interface RateDecision {
  allowed: boolean;
  count: number;
  /** Seconds until the window resets. */
  retryAfterS: number;
}

export async function hitRateLimit(db: Pick<DbHandle, "execute">, key: string, limit: number, nowMs: number): Promise<RateDecision> {
  const windowStart = new Date(Math.floor(nowMs / 60_000) * 60_000).toISOString();
  const rows = await db.execute(sql`
    insert into bones.rate_limits (key, window_start, count) values (${key}, ${windowStart}, 1)
    on conflict (key, window_start) do update set count = bones.rate_limits.count + 1
    returning count`);
  const count = Number(rows[0]?.count ?? limit + 1);
  return { allowed: count <= limit, count, retryAfterS: Math.max(1, Math.ceil((60_000 - (nowMs % 60_000)) / 1000)) };
}
