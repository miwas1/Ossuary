// Retention (requirement 19, task 5.2, OPS-09). Supplier contact data lives in more places than Exhume's own rows:
// the task's saved state holds every step's output (extractions with the contact block), an approval preview holds
// the draft's address, and the uploaded files sit in the blob store. Deleting a comparison removes all of them, and
// comparisons older than RETENTION_DAYS are purged the same way (D-52), demo ones included: a visitor who comes back
// later gets fresh demo comparisons.
import { deleteTask, sql, type AppServer } from "@ossuary/skeleton";
import { deps } from "./deps.ts";
import { deleteComparison, purgeOlderThan, type DeletedComparison } from "./store/index.ts";

/** How long a comparison and its supplier data are kept. */
export const RETENTION_DAYS = 30;
/** The opportunistic purge runs at most this often per process. */
const PURGE_EVERY_MS = 60 * 60 * 1000;

const uploadKey = (workspaceId: string, sha256: string) => `uploads/${workspaceId}/${sha256}`;

/** Everything outside Exhume's tables: the task (state, approvals, jobs, spans, feedback), approval previews and blobs. */
async function sweep(server: AppServer, gone: readonly DeletedComparison[]): Promise<void> {
  const db = await server.db();
  const { blobs } = await deps();
  for (const g of gone) {
    await deleteTask(server.app, { db, taskId: g.taskId, workspaceId: g.workspaceId });
    // A demo comparison has no task row, but a draft for it still left an approval whose preview holds the address.
    await db.execute(sql`delete from bones.approvals where task_id = ${g.taskId} and workspace_id = ${g.workspaceId}`);
    for (const key of [...g.orphanBlobKeys, ...g.sha256s.map((s) => uploadKey(g.workspaceId, s))]) await blobs.delete(key).catch(() => undefined);
  }
}

/** Delete one comparison of a workspace with all its data. False when it isn't that workspace's. */
export async function removeComparison(server: AppServer, workspaceId: string, comparisonId: string): Promise<boolean> {
  const gone = await deleteComparison(await server.db(), workspaceId, comparisonId);
  if (!gone) return false;
  await sweep(server, [gone]);
  return true;
}

/**
 * Purge everything older than `days`: comparisons with all their data, and runs that failed before they wrote a
 * comparison (their task still holds the input, and their uploads are still stored).
 */
export async function purgeExpired(server: AppServer, opts: { days?: number } = {}): Promise<{ comparisons: number; runs: number }> {
  const hours = (opts.days ?? RETENTION_DAYS) * 24;
  const db = await server.db();
  await deps(); // makes sure the exhume tables exist
  const gone = await purgeOlderThan(db, hours);
  await sweep(server, gone);
  const stale = await db.execute(sql`select t.id, t.workspace_id, t.input from bones.tasks t
    where t.app_id = ${server.app.id} and t.created_at < now() - (${hours} * interval '1 hour')
      and not exists (select 1 from exhume.comparisons c where c.task_id = t.id)
    order by t.created_at limit 200`);
  const { blobs } = await deps();
  for (const t of stale) {
    const workspaceId = String(t.workspace_id);
    const input = (typeof t.input === "string" ? JSON.parse(t.input) : t.input) as { files?: { blobKey?: unknown }[] } | null;
    const keys = (input?.files ?? []).map((f) => f.blobKey).filter((k): k is string => typeof k === "string" && k.startsWith(`uploads/${workspaceId}/`));
    await deleteTask(server.app, { db, taskId: String(t.id), workspaceId });
    for (const key of keys) await blobs.delete(key).catch(() => undefined);
  }
  return { comparisons: gone.length, runs: stale.length };
}

let lastPurge = 0;
/** Run the purge in the background, at most once an hour per process; the routes call this on each request. */
export function purgeSometimes(server: AppServer, now = Date.now()): void {
  if (now - lastPurge < PURGE_EVERY_MS) return;
  lastPurge = now;
  purgeExpired(server).catch((err: unknown) => console.warn(`[exhume] retention purge failed (${err instanceof Error ? err.name : "Error"})`));
}
