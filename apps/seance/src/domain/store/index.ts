// Queries for Séance's own tables. I/O only: the logic lives in the pure modules beside this folder.
import { applyAppMigrations, sql, type DbHandle } from "@ossuary/skeleton";
import { ScorecardSchema, type Attempt, type Mastery, type Scorecard } from "../session.ts";
import type { Exam, Subject } from "../schemas.ts";
import { APP_ID, MIGRATIONS, type EndReason, type FlagCategory } from "./schema.ts";

export type Db = Pick<DbHandle, "execute">;
export const ensureSchema = (db: Db) => applyAppMigrations(db, APP_ID, MIGRATIONS);

const json = (v: unknown) => JSON.stringify(v ?? null);
const asArr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : typeof v === "string" ? (JSON.parse(v) as T[]) : []);
const asObj = <T,>(v: unknown, fallback: T): T => (v && typeof v === "object" ? (v as T) : typeof v === "string" ? (JSON.parse(v) as T) : fallback);
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

export interface SessionRow {
  taskId: string;
  workspaceId: string;
  exam: Exam;
  subject: Subject;
  topics: string[];
  mode: "text" | "voice";
  startedAt: string;
  deadlineAt: string | null;
  endedAt: string | null;
  endReason: EndReason | null;
  currentQuestionId: string | null;
  retries: number;
  asked: string[];
  mastery: Mastery;
  turnCount: number;
  crisis: boolean;
  demo: boolean;
  placeholder: boolean;
  seeded: boolean;
}

const rowOf = (r: Record<string, unknown>): SessionRow => ({
  taskId: String(r.task_id),
  workspaceId: String(r.workspace_id),
  exam: String(r.exam) as Exam,
  subject: String(r.subject) as Subject,
  topics: asArr<string>(r.topics),
  mode: String(r.mode) as "text" | "voice",
  startedAt: iso(r.started_at)!,
  deadlineAt: iso(r.deadline_at),
  endedAt: iso(r.ended_at),
  endReason: (r.end_reason as EndReason | null) ?? null,
  currentQuestionId: (r.current_question_id as string | null) ?? null,
  retries: Number(r.retries ?? 0),
  asked: asArr<string>(r.asked),
  mastery: asObj<Mastery>(r.mastery, {}),
  turnCount: Number(r.turn_count ?? 0),
  crisis: r.crisis === true,
  demo: r.demo === true,
  placeholder: r.placeholder === true,
  seeded: r.seeded === true,
});

const HOUR = 3600_000;

export interface NewSession {
  taskId: string;
  workspaceId: string;
  exam: Exam;
  subject: Subject;
  topics: string[];
  mode: "text" | "voice";
  currentQuestionId: string | null;
  demo: boolean;
  placeholder: boolean;
  deadlineAt?: Date | null;
}

export async function createSessionRow(db: Db, s: NewSession): Promise<void> {
  await db.execute(sql`insert into seance.sessions (task_id, workspace_id, exam, subject, topics, mode, deadline_at, current_question_id, asked, demo, placeholder, purge_at)
    values (${s.taskId}, ${s.workspaceId}, ${s.exam}, ${s.subject}, ${json(s.topics)}::jsonb, ${s.mode}, ${s.deadlineAt ? s.deadlineAt.toISOString() : null}::timestamptz, ${s.currentQuestionId},
      ${json(s.currentQuestionId ? [s.currentQuestionId] : [])}::jsonb, ${s.demo}, ${s.placeholder}, ${new Date(Date.now() + 48 * HOUR).toISOString()}::timestamptz)
    on conflict (task_id) do nothing`);
}

export async function getSession(db: Db, taskId: string): Promise<SessionRow | undefined> {
  const r = (await db.execute(sql`select * from seance.sessions where task_id = ${taskId}`))[0];
  return r ? rowOf(r) : undefined;
}

export interface SessionPatch {
  currentQuestionId?: string | null;
  retries?: number;
  asked?: string[];
  mastery?: Mastery;
  turnCountAdd?: number;
  crisis?: boolean;
  /** Ends the session now, with a reason; also sets the purge time 24 hours later (Requirement 20). */
  end?: EndReason;
}

export async function updateSession(db: Db, taskId: string, p: SessionPatch): Promise<void> {
  const set = [];
  if (p.currentQuestionId !== undefined) set.push(sql`current_question_id = ${p.currentQuestionId}`);
  if (p.retries !== undefined) set.push(sql`retries = ${p.retries}`);
  if (p.asked !== undefined) set.push(sql`asked = ${json(p.asked)}::jsonb`);
  if (p.mastery !== undefined) set.push(sql`mastery = ${json(p.mastery)}::jsonb`);
  if (p.turnCountAdd) set.push(sql`turn_count = turn_count + ${p.turnCountAdd}`);
  if (p.crisis !== undefined) set.push(sql`crisis = ${p.crisis}`);
  if (p.end) set.push(sql`ended_at = coalesce(ended_at, now())`, sql`end_reason = coalesce(end_reason, ${p.end})`, sql`purge_at = coalesce(ended_at, now()) + interval '24 hours'`);
  if (set.length === 0) return;
  await db.execute(sql`update seance.sessions set ${sql.join(set, sql`, `)} where task_id = ${taskId}`);
}

export async function addTurn(db: Db, t: { taskId: string; turn: number; role: "user" | "assistant"; text: string; latencyMs?: number; totalMs?: number; served?: string[]; tier?: string }): Promise<void> {
  await db.execute(sql`insert into seance.turns (task_id, turn, role, text, latency_ms, total_ms, model_tier, served_models)
    values (${t.taskId}, ${t.turn}, ${t.role}, ${t.text}, ${t.latencyMs ?? null}, ${t.totalMs ?? null}, ${t.tier ?? null}, ${json(t.served ?? [])}::jsonb)
    on conflict (task_id, turn, role) do update set text = excluded.text, latency_ms = excluded.latency_ms, total_ms = excluded.total_ms, model_tier = excluded.model_tier, served_models = excluded.served_models`);
}

/** Every model that served a turn of this session, in order and without repeats (the P5-4 exclusion set). */
export async function turnModels(db: Db, taskId: string): Promise<string[]> {
  const rows = await db.execute(sql`select served_models from seance.turns where task_id = ${taskId} and role = 'assistant' order by turn`);
  return [...new Set(rows.flatMap((r) => asArr<string>(r.served_models)))];
}

export async function addAttempt(db: Db, a: Attempt & { taskId: string; turn: number; kind: string; markedBy: "code" | "model" }): Promise<void> {
  await db.execute(sql`insert into seance.attempts (task_id, turn, question_id, topic_code, kind, given, correct, marked_by)
    values (${a.taskId}, ${a.turn}, ${a.questionId}, ${a.topicCode}, ${a.kind}, ${a.given}, ${a.correct}, ${a.markedBy}) on conflict (task_id, turn) do nothing`);
}

export async function countAttempts(db: Db, taskId: string): Promise<number> {
  return Number((await db.execute(sql`select count(*)::int as n from seance.attempts where task_id = ${taskId}`))[0]?.n ?? 0);
}

export async function listAttempts(db: Db, taskId: string): Promise<Attempt[]> {
  const rows = await db.execute(sql`select question_id, topic_code, given, correct from seance.attempts where task_id = ${taskId} order by turn`);
  return rows.map((r) => ({ questionId: String(r.question_id), topicCode: String(r.topic_code), given: String(r.given), correct: r.correct === null ? null : r.correct === true }));
}

export async function listTurns(db: Db, taskId: string): Promise<{ turn: number; role: "user" | "assistant"; text: string }[]> {
  const rows = await db.execute(sql`select turn, role, text from seance.turns where task_id = ${taskId} order by turn, role desc`);
  return rows.map((r) => ({ turn: Number(r.turn), role: String(r.role) as "user" | "assistant", text: String(r.text) }));
}

/** A flag holds a category, the session and the turn. Never any student text. */
export async function addFlag(db: Db, taskId: string, turn: number, category: FlagCategory): Promise<void> {
  await db.execute(sql`insert into seance.flags (task_id, turn, category) values (${taskId}, ${turn}, ${category})`);
}

export async function listFlags(db: Db, taskId?: string): Promise<{ taskId: string; turn: number; category: FlagCategory; createdAt: string }[]> {
  const rows = taskId
    ? await db.execute(sql`select task_id, turn, category, created_at from seance.flags where task_id = ${taskId} order by created_at`)
    : await db.execute(sql`select task_id, turn, category, created_at from seance.flags order by created_at desc limit 200`);
  return rows.map((r) => ({ taskId: String(r.task_id), turn: Number(r.turn), category: r.category as FlagCategory, createdAt: iso(r.created_at)! }));
}

export async function flagCounts(db: Db): Promise<{ category: string; count: number; sessions: number }[]> {
  const rows = await db.execute(sql`select category, count(*)::int as n, count(distinct task_id)::int as s from seance.flags group by category order by category`);
  return rows.map((r) => ({ category: String(r.category), count: Number(r.n), sessions: Number(r.s) }));
}

/** A scorecard is kept 7 days, from now unless `purgeAt` says otherwise (Requirement 20). */
export async function saveScorecard(db: Db, c: { taskId: string; workspaceId: string; body: Scorecard; writtenBy: string[]; turnModels: string[]; purgeAt?: Date }): Promise<void> {
  const purgeAt = c.purgeAt ?? new Date(Date.now() + 7 * 24 * HOUR);
  await db.execute(sql`insert into seance.scorecards (task_id, workspace_id, body, written_by, turn_models, purge_at)
    values (${c.taskId}, ${c.workspaceId}, ${json(c.body)}::jsonb, ${json(c.writtenBy)}::jsonb, ${json(c.turnModels)}::jsonb, ${purgeAt.toISOString()}::timestamptz)
    on conflict (task_id) do update set body = excluded.body, written_by = excluded.written_by, turn_models = excluded.turn_models`);
}

/** A stored scorecard; with a workspace, only if that workspace owns it. */
export async function getScorecard(db: Db, taskId: string, workspaceId?: string): Promise<{ body: Scorecard; writtenBy: string[]; turnModels: string[] } | undefined> {
  const r = workspaceId
    ? (await db.execute(sql`select body, written_by, turn_models from seance.scorecards where task_id = ${taskId} and workspace_id = ${workspaceId}`))[0]
    : (await db.execute(sql`select body, written_by, turn_models from seance.scorecards where task_id = ${taskId}`))[0];
  if (!r) return undefined;
  const body = ScorecardSchema.safeParse(asObj(r.body, null));
  return body.success ? { body: body.data, writtenBy: asArr<string>(r.written_by), turnModels: asArr<string>(r.turn_models) } : undefined;
}

/** Sessions this workspace started today (UTC), counting only sessions: the 3-a-day demo cap. */
export async function sessionsToday(db: Db, workspaceId: string): Promise<number> {
  const day = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
  return Number((await db.execute(sql`select count(*)::int as n from seance.sessions where workspace_id = ${workspaceId} and seeded = false and started_at >= ${day}::timestamptz`))[0]?.n ?? 0);
}

export async function listWorkspaceScorecards(db: Db, workspaceId: string): Promise<{ taskId: string; createdAt: string; seeded: boolean }[]> {
  const rows = await db.execute(sql`select c.task_id, c.created_at, coalesce(s.seeded, false) as seeded from seance.scorecards c left join seance.sessions s on s.task_id = c.task_id where c.workspace_id = ${workspaceId} order by c.created_at desc`);
  return rows.map((r) => ({ taskId: String(r.task_id), createdAt: iso(r.created_at)!, seeded: r.seeded === true }));
}

export async function addReport(db: Db, r: { taskId?: string | null; screen: string; reason: string; note?: string | null }): Promise<void> {
  await db.execute(sql`insert into seance.reports (task_id, screen, reason, note) values (${r.taskId ?? null}, ${r.screen}, ${r.reason}, ${r.note ?? null})`);
}

export async function listReports(db: Db): Promise<{ screen: string; reason: string; createdAt: string }[]> {
  const rows = await db.execute(sql`select screen, reason, created_at from seance.reports order by created_at desc limit 100`);
  return rows.map((r) => ({ screen: String(r.screen), reason: String(r.reason), createdAt: iso(r.created_at)! }));
}

export async function setFairness(db: Db, taskId: string, fair: boolean): Promise<void> {
  await db.execute(sql`insert into seance.fairness (task_id, fair) values (${taskId}, ${fair}) on conflict (task_id) do update set fair = excluded.fair`);
}

/** The student's request, or the purge job: remove a session and everything keyed by it. */
export async function deleteSession(db: Db, taskId: string): Promise<void> {
  await db.execute(sql`delete from seance.turns where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.attempts where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.scorecards where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.flags where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.fairness where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.sessions where task_id = ${taskId}`);
}

/** Per-turn latency to the first thing the student hears or reads, for the p95 on /bones. */
export async function latencies(db: Db): Promise<number[]> {
  const rows = await db.execute(sql`select latency_ms from seance.turns where role = 'assistant' and latency_ms is not null order by latency_ms`);
  return rows.map((r) => Number(r.latency_ms));
}

/** Whole-turn times, for the second figure on /bones. */
export async function turnTotals(db: Db): Promise<number[]> {
  const rows = await db.execute(sql`select total_ms from seance.turns where role = 'assistant' and total_ms is not null order by total_ms`);
  return rows.map((r) => Number(r.total_ms));
}

// Retention (Requirement 20): the queries the purge runs. The rules are in ../retention.ts.

/** Sessions past their purge time (24 hours after they ended, or 48 hours after an unfinished one started). */
export async function expiredSessions(db: Db, limit = 200): Promise<{ taskId: string; workspaceId: string }[]> {
  const rows = await db.execute(sql`select task_id, workspace_id from seance.sessions where purge_at is not null and purge_at < now() order by purge_at limit ${limit}`);
  return rows.map((r) => ({ taskId: String(r.task_id), workspaceId: String(r.workspace_id) }));
}

export async function hasScorecard(db: Db, taskId: string): Promise<boolean> {
  return (await db.execute(sql`select 1 from seance.scorecards where task_id = ${taskId}`)).length > 0;
}

/** A session's words and working record: its turns, its attempts and its row. The scorecard stays (7 days). */
export async function deleteTranscript(db: Db, taskId: string): Promise<void> {
  await db.execute(sql`delete from seance.turns where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.attempts where task_id = ${taskId}`);
  await db.execute(sql`delete from seance.sessions where task_id = ${taskId}`);
}

/** Scorecards past their purge time (7 days), with their fairness answers and any seeded sample's session row. */
export async function purgeScorecards(db: Db): Promise<number> {
  const gone = await db.execute(sql`delete from seance.scorecards where purge_at is not null and purge_at < now() returning task_id`);
  for (const r of gone) {
    await db.execute(sql`delete from seance.fairness where task_id = ${String(r.task_id)}`);
    await db.execute(sql`delete from seance.sessions where task_id = ${String(r.task_id)} and seeded = true`);
  }
  return gone.length;
}

/** Monitoring rows past their keep: flags hold no student text and stay 7 days; reports hold a redacted note and stay 30. */
export async function purgeMonitoring(db: Db): Promise<void> {
  await db.execute(sql`delete from seance.flags where created_at < now() - interval '7 days'`);
  await db.execute(sql`delete from seance.reports where created_at < now() - interval '30 days'`);
}
