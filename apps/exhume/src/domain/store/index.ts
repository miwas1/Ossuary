// Queries for Exhume's own tables. I/O only: the logic lives in the pure modules beside this folder.
import { applyAppMigrations, sql, type DbHandle } from "@ossuary/skeleton";
import { applyShortlist, undoShortlist, type Shortlist, type ShortlistOp } from "../shortlist.ts";
import type { DutyRow, FxRow, LocalRow, QuoteExtraction, Tables, Checks } from "../schemas.ts";
import { demoTables } from "../seed-tables.ts";
import { APP_ID, MIGRATIONS } from "./schema.ts";

export type Db = Pick<DbHandle, "execute">;
export const ensureSchema = (db: Db) => applyAppMigrations(db, APP_ID, MIGRATIONS);
const json = (v: unknown) => JSON.stringify(v ?? null);
const asObj = <T,>(v: unknown, fallback: T): T => (v && typeof v === "object" ? (v as T) : typeof v === "string" ? (JSON.parse(v) as T) : fallback);

// ---- workspace tables ---------------------------------------------------------------------------------------
/** The workspace's FX, duty and local-charge tables; a new workspace gets the demo rows, labelled "demo rates, not live". */
export async function getTables(db: Db, workspaceId: string): Promise<Tables> {
  const read = async (): Promise<Tables> => {
    const [fx, duty, local] = await Promise.all([
      db.execute(sql`select currency, rate_micro, as_of, source, demo from exhume.fx_rates where workspace_id = ${workspaceId} order by currency`),
      db.execute(sql`select category, rate_bp, as_of, source, demo from exhume.duty_rates where workspace_id = ${workspaceId} order by category`),
      db.execute(sql`select name, basis, amount, as_of, source, demo from exhume.local_charges where workspace_id = ${workspaceId} order by name`),
    ]);
    return {
      fx: fx.map((r) => ({ currency: String(r.currency), rateMicro: Number(r.rate_micro), asOf: String(r.as_of), source: String(r.source), demo: r.demo === true })),
      duty: duty.map((r) => ({ category: String(r.category), rateBp: Number(r.rate_bp), asOf: String(r.as_of), source: String(r.source), demo: r.demo === true })),
      local: local.map((r) => ({ name: String(r.name), basis: r.basis as LocalRow["basis"], amount: Number(r.amount), asOf: String(r.as_of), source: String(r.source), demo: r.demo === true })),
    };
  };
  const have = await read();
  if (have.fx.length || have.duty.length || have.local.length) return have;
  const seed = demoTables();
  for (const r of seed.fx) await upsertFx(db, workspaceId, r);
  for (const r of seed.duty) await upsertDuty(db, workspaceId, r);
  for (const r of seed.local) await upsertLocal(db, workspaceId, r);
  return seed;
}
export const upsertFx = (db: Db, ws: string, r: FxRow) =>
  db.execute(sql`insert into exhume.fx_rates (workspace_id, currency, rate_micro, as_of, source, demo) values (${ws}, ${r.currency}, ${r.rateMicro}, ${r.asOf}, ${r.source}, ${r.demo})
    on conflict (workspace_id, currency) do update set rate_micro = excluded.rate_micro, as_of = excluded.as_of, source = excluded.source, demo = excluded.demo`);
export const upsertDuty = (db: Db, ws: string, r: DutyRow) =>
  db.execute(sql`insert into exhume.duty_rates (workspace_id, category, rate_bp, as_of, source, demo) values (${ws}, ${r.category}, ${r.rateBp}, ${r.asOf}, ${r.source}, ${r.demo})
    on conflict (workspace_id, category) do update set rate_bp = excluded.rate_bp, as_of = excluded.as_of, source = excluded.source, demo = excluded.demo`);
export const upsertLocal = (db: Db, ws: string, r: LocalRow) =>
  db.execute(sql`insert into exhume.local_charges (workspace_id, name, basis, amount, as_of, source, demo) values (${ws}, ${r.name}, ${r.basis}, ${r.amount}, ${r.asOf}, ${r.source}, ${r.demo})
    on conflict (workspace_id, name) do update set basis = excluded.basis, amount = excluded.amount, as_of = excluded.as_of, source = excluded.source, demo = excluded.demo`);
export const deleteTableRow = async (db: Db, ws: string, table: "fx" | "duty" | "local", key: string) => {
  if (table === "fx") await db.execute(sql`delete from exhume.fx_rates where workspace_id = ${ws} and currency = ${key}`);
  else if (table === "duty") await db.execute(sql`delete from exhume.duty_rates where workspace_id = ${ws} and category = ${key}`);
  else await db.execute(sql`delete from exhume.local_charges where workspace_id = ${ws} and name = ${key}`);
};

// ---- comparisons ------------------------------------------------------------------------------------------
export interface ComparisonRow {
  id: string;
  workspaceId: string;
  taskId: string;
  status: string;
  today: string;
  tables: Tables;
  shortlist: Shortlist;
  result: unknown;
  demo: boolean;
  createdAt: string;
}
const rowOf = (r: Record<string, unknown>): ComparisonRow => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  taskId: String(r.task_id),
  status: String(r.status),
  today: String(r.today),
  tables: asObj(r.tables_snapshot, { fx: [], duty: [], local: [] } as Tables),
  shortlist: asObj(r.shortlist, {} as Shortlist),
  result: r.result ?? null,
  demo: r.demo === true,
  createdAt: new Date(String(r.created_at)).toISOString(),
});
export async function startComparison(db: Db, c: { id: string; workspaceId: string; taskId: string; today: string; tables: Tables; demo?: boolean }): Promise<void> {
  await db.execute(sql`insert into exhume.comparisons (id, workspace_id, task_id, status, today, tables_snapshot, demo)
    values (${c.id}, ${c.workspaceId}, ${c.taskId}, 'running', ${c.today}, ${json(c.tables)}::jsonb, ${c.demo ?? false})
    on conflict (id) do update set tables_snapshot = excluded.tables_snapshot, today = excluded.today`);
}
export async function finishComparison(db: Db, id: string, status: "ready" | "needs_review", result: unknown): Promise<void> {
  await db.execute(sql`update exhume.comparisons set status = ${status}, result = ${json(result)}::jsonb where id = ${id}`);
}
export async function getComparison(db: Db, workspaceId: string, id: string): Promise<ComparisonRow | null> {
  const rows = await db.execute(sql`select * from exhume.comparisons where id = ${id} and workspace_id = ${workspaceId}`);
  return rows[0] ? rowOf(rows[0]) : null;
}
export async function getComparisonByTask(db: Db, workspaceId: string, taskId: string): Promise<ComparisonRow | null> {
  const rows = await db.execute(sql`select * from exhume.comparisons where task_id = ${taskId} and workspace_id = ${workspaceId}`);
  return rows[0] ? rowOf(rows[0]) : null;
}
export async function listComparisons(db: Db, workspaceId: string): Promise<Pick<ComparisonRow, "id" | "status" | "today" | "demo" | "createdAt">[]> {
  const rows = await db.execute(sql`select id, status, today, demo, created_at from exhume.comparisons where workspace_id = ${workspaceId} order by created_at desc limit 50`);
  return rows.map((r) => ({ id: String(r.id), status: String(r.status), today: String(r.today), demo: r.demo === true, createdAt: new Date(String(r.created_at)).toISOString() }));
}
/** Deletes the comparison and, by cascade, its documents, extractions (with contact data), outbox rows and shortlist log. Returns the blob keys to remove. */
export async function deleteComparison(db: Db, workspaceId: string, id: string): Promise<string[]> {
  const keys = (await db.execute(sql`select d.blob_key from exhume.documents d join exhume.comparisons c on c.id = d.comparison_id where c.id = ${id} and c.workspace_id = ${workspaceId}`)).map((r) => String(r.blob_key));
  await db.execute(sql`delete from exhume.comparisons where id = ${id} and workspace_id = ${workspaceId}`);
  return keys;
}

// ---- documents and extractions -----------------------------------------------------------------------------
export async function saveDocument(db: Db, d: { comparisonId: string; supplierId: string; sha256: string; blobKey: string; filename: string; mime: string | null; kind: string; signals: string[] }): Promise<void> {
  await db.execute(sql`insert into exhume.documents (id, supplier_id, comparison_id, sha256, blob_key, filename, mime, kind, injection_signals)
    values (${`${d.comparisonId}:${d.supplierId}`}, ${d.supplierId}, ${d.comparisonId}, ${d.sha256}, ${d.blobKey}, ${d.filename}, ${d.mime}, ${d.kind}, ${json(d.signals)}::jsonb)
    on conflict (id) do nothing`);
}
export async function saveExtraction(db: Db, e: { comparisonId: string; supplierId: string; extraction: QuoteExtraction; checks: Checks; issues: string[] }): Promise<void> {
  await db.execute(sql`insert into exhume.extractions (document_id, extraction, checks, issues, contact)
    values (${`${e.comparisonId}:${e.supplierId}`}, ${json(e.extraction)}::jsonb, ${json(e.checks)}::jsonb, ${json(e.issues)}::jsonb, ${json(e.extraction.contact ?? null)}::jsonb)
    on conflict (document_id) do update set extraction = excluded.extraction, checks = excluded.checks, issues = excluded.issues, contact = excluded.contact`);
}
export interface StoredDoc {
  supplierId: string;
  filename: string;
  kind: string;
  blobKey: string;
  signals: string[];
  extraction: QuoteExtraction;
  checks: Checks;
  edits: Record<string, string>;
}
export async function getDocs(db: Db, comparisonId: string): Promise<StoredDoc[]> {
  const rows = await db.execute(sql`select d.supplier_id, d.filename, d.kind, d.blob_key, d.injection_signals, e.extraction, e.checks, e.edits
    from exhume.documents d join exhume.extractions e on e.document_id = d.id where d.comparison_id = ${comparisonId} order by d.supplier_id`);
  return rows.map((r) => ({
    supplierId: String(r.supplier_id),
    filename: String(r.filename),
    kind: String(r.kind),
    blobKey: String(r.blob_key),
    signals: asObj(r.injection_signals, [] as string[]),
    extraction: asObj(r.extraction, {} as QuoteExtraction),
    checks: asObj(r.checks, {} as Checks),
    edits: asObj(r.edits, {} as Record<string, string>),
  }));
}
export async function updateExtraction(db: Db, comparisonId: string, supplierId: string, extraction: QuoteExtraction, checks: Checks, edits: Record<string, string>): Promise<void> {
  await db.execute(sql`update exhume.extractions set extraction = ${json(extraction)}::jsonb, checks = ${json(checks)}::jsonb, edits = ${json(edits)}::jsonb where document_id = ${`${comparisonId}:${supplierId}`}`);
}

// ---- shortlist ----------------------------------------------------------------------------------------------
export async function getShortlist(db: Db, comparisonId: string): Promise<Shortlist> {
  return asObj((await db.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId}`))[0]?.shortlist, {} as Shortlist);
}
/** Apply one shortlist operation and log it, so it can be undone (P4-3). */
export async function shortlistOp(db: Db, comparisonId: string, op: ShortlistOp, actor: string): Promise<{ seq: number; state: Shortlist }> {
  const cur = (await db.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId}`))[0];
  if (!cur) throw new Error("comparison not found");
  const { state, undo } = applyShortlist(asObj(cur.shortlist, {} as Shortlist), op);
  const seq = Number((await db.execute(sql`select coalesce(max(seq), 0) + 1 as n from exhume.shortlist_log where comparison_id = ${comparisonId}`))[0]?.n ?? 1);
  await db.execute(sql`update exhume.comparisons set shortlist = ${json(state)}::jsonb where id = ${comparisonId}`);
  await db.execute(sql`insert into exhume.shortlist_log (comparison_id, seq, actor, item, before_supplier, after_supplier) values (${comparisonId}, ${seq}, ${actor}, ${op.item}, ${undo.before ?? null}, ${op.type === "set" ? op.supplierId : null})`);
  return { seq, state };
}
/** Undo the latest operation that isn't undone yet, restoring the earlier state exactly. */
export async function undoLatestShortlist(db: Db, comparisonId: string, actor = "person"): Promise<{ undone: number; state: Shortlist } | null> {
  const last = (await db.execute(sql`select seq, item, before_supplier from exhume.shortlist_log where comparison_id = ${comparisonId} and undone = false order by seq desc limit 1`))[0];
  if (!last) return null;
  const cur = (await db.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId}`))[0];
  const state = undoShortlist(asObj(cur?.shortlist, {} as Shortlist), { item: String(last.item), before: last.before_supplier === null ? undefined : String(last.before_supplier) });
  await db.execute(sql`update exhume.comparisons set shortlist = ${json(state)}::jsonb where id = ${comparisonId}`);
  await db.execute(sql`update exhume.shortlist_log set undone = true where comparison_id = ${comparisonId} and seq = ${Number(last.seq)}`);
  void actor;
  return { undone: Number(last.seq), state };
}
/** Undo every operation an actor made, newest first: the automatic shortlist step's undo. */
export async function undoActor(db: Db, comparisonId: string, actor: string): Promise<number> {
  let n = 0;
  for (;;) {
    const last = (await db.execute(sql`select actor from exhume.shortlist_log where comparison_id = ${comparisonId} and undone = false order by seq desc limit 1`))[0];
    if (!last || String(last.actor) !== actor) return n;
    await undoLatestShortlist(db, comparisonId, actor);
    n++;
  }
}

// ---- outbox -------------------------------------------------------------------------------------------------
export interface OutboxRow {
  id: string;
  workspaceId: string;
  comparisonId: string;
  supplierId: string;
  to: string | null;
  subject: string;
  body: string;
  status: "drafted" | "approved" | "delivered_to_demo_outbox" | "rejected";
  approvalId: string | null;
  createdAt: string;
}
const outboxOf = (r: Record<string, unknown>): OutboxRow => ({
  id: String(r.id), workspaceId: String(r.workspace_id), comparisonId: String(r.comparison_id), supplierId: String(r.supplier_id), to: (r.to_addr as string | null) ?? null,
  subject: String(r.subject), body: String(r.body), status: String(r.status) as OutboxRow["status"], approvalId: (r.approval_id as string | null) ?? null, createdAt: new Date(String(r.created_at)).toISOString(),
});
export async function addOutbox(db: Db, o: Omit<OutboxRow, "createdAt" | "status">): Promise<void> {
  await db.execute(sql`insert into exhume.outbox (id, workspace_id, comparison_id, supplier_id, to_addr, subject, body, approval_id) values (${o.id}, ${o.workspaceId}, ${o.comparisonId}, ${o.supplierId}, ${o.to}, ${o.subject}, ${o.body}, ${o.approvalId}) on conflict (id) do nothing`);
}
export async function getOutbox(db: Db, workspaceId: string, id: string): Promise<OutboxRow | null> {
  const rows = await db.execute(sql`select * from exhume.outbox where id = ${id} and workspace_id = ${workspaceId}`);
  return rows[0] ? outboxOf(rows[0]) : null;
}
export async function listOutbox(db: Db, workspaceId: string): Promise<OutboxRow[]> {
  return (await db.execute(sql`select * from exhume.outbox where workspace_id = ${workspaceId} order by created_at desc limit 100`)).map(outboxOf);
}
export const setOutboxStatus = (db: Db, id: string, status: OutboxRow["status"]) => db.execute(sql`update exhume.outbox set status = ${status} where id = ${id}`);

// ---- retention ----------------------------------------------------------------------------------------------
/** Delete demo comparisons (and their contact data) older than `hours`. Returns the blob keys to remove. */
export async function purgeOlderThan(db: Db, hours: number): Promise<string[]> {
  const ids = (await db.execute(sql`select id from exhume.comparisons where created_at < now() - (${hours} * interval '1 hour')`)).map((r) => String(r.id));
  const keys: string[] = [];
  for (const id of ids) {
    keys.push(...(await db.execute(sql`select blob_key from exhume.documents where comparison_id = ${id}`)).map((r) => String(r.blob_key)));
    await db.execute(sql`delete from exhume.comparisons where id = ${id}`);
  }
  return keys;
}
