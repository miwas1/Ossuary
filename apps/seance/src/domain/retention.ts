// Retention (Requirement 20, OPS-09, task 9.3). A session's words live in two places: Séance's own rows (turns and
// attempts) and the skeleton's task row, which holds the redacted working transcript.
// Deleting a practice removes both, and the purge does the same on a timer: transcripts 24 hours after a session ends
// (48 hours after an unfinished one started), scorecards after 7 days. A scorecard the student never opened is built
// in code before its attempts go, so the numbers they earned aren't lost (D-168).
import { deleteTask, scrubSessionTranscripts, sql, type AppServer } from "@ossuary/skeleton";
import { deps } from "./deps.ts";
import { buildScorecard } from "./scorecard.ts";
import { syllabi } from "./syllabus.ts";
import { deleteSession, deleteTranscript, expiredSessions, getScorecard, getSession, hasScorecard, listAttempts, purgeMonitoring, purgeScorecards, saveScorecard, type Db } from "./store/index.ts";

export const TRANSCRIPT_HOURS = 24;
export const SCORECARD_DAYS = 7;
/** Skeleton task rows with no Séance session (voice calls that never used the lobby, MCP grading runs) go after this. */
export const STRAY_TASK_HOURS = 48;
const PURGE_EVERY_MS = 60 * 60 * 1000;

/**
 * The student's request: the session, its scorecard, its flags and the skeleton's task. A scorecard outlives its
 * session row by days, so one whose session is already purged can still be deleted. False when it isn't theirs.
 */
export async function removeSession(server: AppServer, workspaceId: string, taskId: string): Promise<boolean> {
  const db = await (await deps()).db();
  const s = await getSession(db, taskId);
  const theirs = s ? s.workspaceId === workspaceId : (await getScorecard(db, taskId, workspaceId)) !== undefined;
  if (!theirs) return false;
  await deleteTask(server.app, { db: await server.db(), taskId, workspaceId });
  await deleteSession(db, taskId);
  return true;
}

/** Save the code-only scorecard of a finished session that has none yet: no model call, so no advice lines. */
async function keepScorecard(db: Db, taskId: string): Promise<void> {
  const s = await getSession(db, taskId);
  if (!s || !s.endedAt || s.crisis || s.seeded || (await hasScorecard(db, taskId))) return;
  const attempts = await listAttempts(db, taskId);
  if (attempts.length === 0) return;
  const bank = (await deps()).bank();
  try {
    const card = buildScorecard({ attempts, question: (id) => bank.get(id), syllabi: syllabi(), mastery: s.mastery, topics: s.topics, placeholder: s.placeholder });
    await saveScorecard(db, { taskId, workspaceId: s.workspaceId, body: card, writtenBy: [], turnModels: [], purgeAt: new Date(new Date(s.endedAt).getTime() + SCORECARD_DAYS * 24 * 3600_000) });
  } catch {
    // A question that has left the bank can't be shown: there is nothing to keep.
  }
}

/** One pass of the purge. Safe to run at any time and more than once. */
export async function purgeExpired(server: AppServer): Promise<{ sessions: number; scorecards: number; strayTasks: number }> {
  const db = await (await deps()).db();
  const expired = await expiredSessions(db);
  for (const s of expired) {
    await keepScorecard(db, s.taskId);
    await deleteTask(server.app, { db: await server.db(), taskId: s.taskId, workspaceId: s.workspaceId });
    await deleteTranscript(db, s.taskId);
  }
  const scorecards = await purgeScorecards(db);
  await purgeMonitoring(db);
  const bones = await server.db();
  const stray = await bones.execute(sql`select t.id, t.workspace_id from bones.tasks t
    where t.app_id = ${server.app.id} and t.created_at < now() - (${STRAY_TASK_HOURS} * interval '1 hour')
      and not exists (select 1 from seance.sessions s where s.task_id = t.id)
    order by t.created_at limit 200`);
  for (const t of stray) await deleteTask(server.app, { db: bones, taskId: String(t.id), workspaceId: String(t.workspace_id) });
  await scrubSessionTranscripts(server.app, bones);
  return { sessions: expired.length, scorecards, strayTasks: stray.length };
}

let lastPurge = 0;
/** Run the purge in the background, at most once an hour per process; the routes call this on each request. */
export function purgeSometimes(server: AppServer, now = Date.now()): void {
  if (now - lastPurge < PURGE_EVERY_MS) return;
  lastPurge = now;
  purgeExpired(server).catch((err: unknown) => console.warn(`[seance] retention purge failed (${err instanceof Error ? err.name : "Error"})`));
}
