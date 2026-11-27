// Queries for Exhume's own tables. I/O only: the logic lives in the pure modules beside this folder.
import { applyAppMigrations, sql, type DbHandle } from "@ossuary/skeleton";
import { z } from "zod";
import { categoryKey } from "../categories.ts";
import { applyShortlist, undoShortlist, type Shortlist, type ShortlistOp } from "../shortlist.ts";
import type { DutyRow, FxRow, LocalRow, QuoteExtraction, Tables, Checks } from "../schemas.ts";
import { demoTables } from "../seed-tables.ts";
import { APP_ID, MIGRATIONS } from "./schema.ts";

type Exec = Pick<DbHandle, "execute">;
/** A database handle; every DbHandle can also run a transaction. */
export type Db = Exec & { transaction?<T>(fn: (tx: Exec) => Promise<T>): Promise<T> };
/** Run `fn` in one transaction when the handle can (every real one can), so its writes commit together or not at all. */
export const atomically = <T,>(db: Db, fn: (tx: Exec) => Promise<T>): Promise<T> => (db.transaction ? db.transaction(fn) : fn(db));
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
/** What deleting a comparison leaves for retention.ts to remove outside these tables (requirement 19). */
export interface DeletedComparison {
  id: string;
  workspaceId: string;
  taskId: string;
  demo: boolean;
  /** The file hashes of its documents: the visitor's upload blobs are `uploads/<workspace>/<sha256>`. */
  sha256s: string[];
  /** Its quote blobs that no remaining document names. Quote blobs are content-addressed and shared (every workspace's demo uses the same ones), so the rest stay. */
  orphanBlobKeys: string[];
}
/** Deletes the comparison and, by cascade, its documents, extractions (with contact data), outbox rows and shortlist log. Null when it isn't in this workspace. */
export async function deleteComparison(db: Db, workspaceId: string, id: string): Promise<DeletedComparison | null> {
  const row = (await db.execute(sql`select task_id, demo from exhume.comparisons where id = ${id} and workspace_id = ${workspaceId}`))[0];
  if (!row) return null;
  const docs = await db.execute(sql`select sha256, blob_key from exhume.documents where comparison_id = ${id}`);
  await db.execute(sql`delete from exhume.comparisons where id = ${id} and workspace_id = ${workspaceId}`);
  const orphanBlobKeys: string[] = [];
  for (const key of new Set(docs.map((d) => String(d.blob_key)))) {
    if ((await db.execute(sql`select 1 as x from exhume.documents where blob_key = ${key} limit 1`)).length === 0) orphanBlobKeys.push(key);
  }
  return { id, workspaceId, taskId: String(row.task_id), demo: row.demo === true, sha256s: [...new Set(docs.map((d) => String(d.sha256)))], orphanBlobKeys };
}

/** One quote of a finished comparison, as saveComparison writes it. */
export interface SavedDoc {
  supplierId: string;
  sha256: string;
  blobKey: string;
  filename: string;
  mime: string | null;
  kind: string;
  signals: string[];
  extraction: QuoteExtraction;
  checks: Checks;
  /** What the parse couldn't read, in our own words (kept in extractions.issues). */
  notes?: string[];
}
/**
 * Write a finished comparison with its documents and extractions in one transaction (design.md "Errors", M10). The
 * pipeline calls it last, from `analyse`, so a run that fails earlier leaves no row at all: never a comparison stuck
 * at "running", and never a partial set of documents. Writing again (a retried step) replaces the result and keeps
 * the shortlist.
 */
export async function saveComparison(db: Db, c: { id: string; workspaceId: string; taskId: string; today: string; tables: Tables; status: "ready" | "needs_review"; result: unknown; demo?: boolean; docs: readonly SavedDoc[] }): Promise<void> {
  await atomically(db, async (tx) => {
    await tx.execute(sql`insert into exhume.comparisons (id, workspace_id, task_id, status, today, tables_snapshot, result, demo)
      values (${c.id}, ${c.workspaceId}, ${c.taskId}, ${c.status}, ${c.today}, ${json(c.tables)}::jsonb, ${json(c.result)}::jsonb, ${c.demo ?? false})
      on conflict (id) do update set status = excluded.status, today = excluded.today, tables_snapshot = excluded.tables_snapshot, result = excluded.result`);
    for (const d of c.docs) {
      const id = `${c.id}:${d.supplierId}`;
      await tx.execute(sql`insert into exhume.documents (id, supplier_id, comparison_id, sha256, blob_key, filename, mime, kind, injection_signals)
        values (${id}, ${d.supplierId}, ${c.id}, ${d.sha256}, ${d.blobKey}, ${d.filename}, ${d.mime}, ${d.kind}, ${json(d.signals)}::jsonb)
        on conflict (id) do update set injection_signals = excluded.injection_signals`);
      await tx.execute(sql`insert into exhume.extractions (document_id, extraction, checks, issues, contact)
        values (${id}, ${json(d.extraction)}::jsonb, ${json(d.checks)}::jsonb, ${json(d.notes ?? [])}::jsonb, ${json(d.extraction.contact ?? null)}::jsonb)
        on conflict (document_id) do update set extraction = excluded.extraction, checks = excluded.checks, issues = excluded.issues, contact = excluded.contact`);
    }
  });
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
  /** What the parse couldn't read (an email attachment), in our own words. */
  notes: string[];
}
export async function getDocs(db: Db, comparisonId: string): Promise<StoredDoc[]> {
  const rows = await db.execute(sql`select d.supplier_id, d.filename, d.kind, d.blob_key, d.injection_signals, e.extraction, e.checks, e.edits, e.issues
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
    notes: asObj(r.issues, [] as string[]),
  }));
}
export async function updateExtraction(db: Db, comparisonId: string, supplierId: string, extraction: QuoteExtraction, checks: Checks, edits: Record<string, string>): Promise<void> {
  await db.execute(sql`update exhume.extractions set extraction = ${json(extraction)}::jsonb, checks = ${json(checks)}::jsonb, edits = ${json(edits)}::jsonb where document_id = ${`${comparisonId}:${supplierId}`}`);
}

// ---- shortlist ----------------------------------------------------------------------------------------------
export async function getShortlist(db: Db, comparisonId: string): Promise<Shortlist> {
  return asObj((await db.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId}`))[0]?.shortlist, {} as Shortlist);
}
/**
 * What a shortlist operation may name in this comparison: an item some supplier quotes, and for "set" a supplier
 * that quotes it. A ZodError otherwise, which the routes answer as a bad request.
 */
async function checkOp(tx: Exec, comparisonId: string, op: ShortlistOp): Promise<void> {
  const quotes = new Map<string, Set<string>>();
  for (const r of await tx.execute(sql`select d.supplier_id, e.extraction from exhume.documents d join exhume.extractions e on e.document_id = d.id where d.comparison_id = ${comparisonId}`)) {
    const q = asObj(r.extraction, {} as Partial<QuoteExtraction>);
    quotes.set(String(r.supplier_id), new Set((q.lines ?? []).map((l) => categoryKey(l.category))));
  }
  const items = new Set([...quotes.values()].flatMap((s) => [...s]));
  z.object({ type: z.enum(["set", "clear"]), item: z.string(), supplierId: z.string().optional() })
    .superRefine((o, ctx) => {
      if (!items.has(o.item)) ctx.addIssue({ code: "custom", path: ["item"], message: "no supplier in this comparison quotes that item" });
      else if (o.type === "set" && !quotes.has(o.supplierId ?? "")) ctx.addIssue({ code: "custom", path: ["supplierId"], message: "no such supplier in this comparison" });
      else if (o.type === "set" && !quotes.get(o.supplierId ?? "")!.has(o.item)) ctx.addIssue({ code: "custom", path: ["supplierId"], message: "that supplier didn't quote this item" });
    })
    .parse(op);
}
/**
 * Apply one shortlist operation and log it, so it can be undone (P4-3). The state and its log entry are written in
 * one transaction that holds the comparison's row, so two operations at once take turns and never leave the log
 * and the state apart.
 */
export async function shortlistOp(db: Db, comparisonId: string, op: ShortlistOp, actor: string): Promise<{ seq: number; state: Shortlist }> {
  return atomically(db, async (tx) => {
    const cur = (await tx.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId} for update`))[0];
    if (!cur) throw new Error("comparison not found");
    await checkOp(tx, comparisonId, op);
    const { state, undo } = applyShortlist(asObj(cur.shortlist, {} as Shortlist), op);
    const seq = Number((await tx.execute(sql`select coalesce(max(seq), 0) + 1 as n from exhume.shortlist_log where comparison_id = ${comparisonId}`))[0]?.n ?? 1);
    await tx.execute(sql`update exhume.comparisons set shortlist = ${json(state)}::jsonb where id = ${comparisonId}`);
    await tx.execute(sql`insert into exhume.shortlist_log (comparison_id, seq, actor, item, before_supplier, after_supplier) values (${comparisonId}, ${seq}, ${actor}, ${op.item}, ${undo.before ?? null}, ${op.type === "set" ? op.supplierId : null})`);
    return { seq, state };
  });
}
/** Undo one logged operation inside a transaction: restore what its item held before, and mark it undone. */
async function undoEntry(tx: Exec, comparisonId: string, entry: Record<string, unknown>): Promise<Shortlist> {
  const cur = (await tx.execute(sql`select shortlist from exhume.comparisons where id = ${comparisonId} for update`))[0];
  const state = undoShortlist(asObj(cur?.shortlist, {} as Shortlist), { item: String(entry.item), before: entry.before_supplier === null ? undefined : String(entry.before_supplier) });
  await tx.execute(sql`update exhume.comparisons set shortlist = ${json(state)}::jsonb where id = ${comparisonId}`);
  await tx.execute(sql`update exhume.shortlist_log set undone = true where comparison_id = ${comparisonId} and seq = ${Number(entry.seq)}`);
  return state;
}
/** Undo the latest operation that isn't undone yet, restoring the earlier state exactly. */
export async function undoLatestShortlist(db: Db, comparisonId: string, actor = "person"): Promise<{ undone: number; state: Shortlist } | null> {
  void actor;
  return atomically(db, async (tx) => {
    await tx.execute(sql`select 1 as x from exhume.comparisons where id = ${comparisonId} for update`);
    const last = (await tx.execute(sql`select seq, item, before_supplier from exhume.shortlist_log where comparison_id = ${comparisonId} and undone = false order by seq desc limit 1`))[0];
    if (!last) return null;
    return { undone: Number(last.seq), state: await undoEntry(tx, comparisonId, last) };
  });
}
/**
 * The automatic shortlist step's undo (M2): undo each of the actor's operations that is still in effect, newest
 * first. An operation is in effect when no later operation (by anyone) that isn't undone touched the same item,
 * so a person's later choice is never undone or overwritten. Returns how many it undid, which is 0 when a person
 * has since changed every item the step set.
 */
export async function undoActor(db: Db, comparisonId: string, actor: string): Promise<number> {
  return atomically(db, async (tx) => {
    await tx.execute(sql`select 1 as x from exhume.comparisons where id = ${comparisonId} for update`);
    const live = await tx.execute(sql`select seq, actor, item, before_supplier from exhume.shortlist_log where comparison_id = ${comparisonId} and undone = false order by seq desc`);
    const touched = new Set<string>();
    let n = 0;
    for (const e of live) {
      const item = String(e.item);
      if (String(e.actor) === actor && !touched.has(item)) {
        await undoEntry(tx, comparisonId, e);
        n++;
      }
      touched.add(item);
    }
    return n;
  });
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
/** Delete every comparison (demo or not, with its contact data) older than `hours`, oldest first and at most `limit` a call. retention.ts removes the rest. */
export async function purgeOlderThan(db: Db, hours: number, limit = 200): Promise<DeletedComparison[]> {
  const rows = await db.execute(sql`select id, workspace_id from exhume.comparisons where created_at < now() - (${hours} * interval '1 hour') order by created_at limit ${limit}`);
  const out: DeletedComparison[] = [];
  for (const r of rows) {
    const gone = await deleteComparison(db, String(r.workspace_id), String(r.id));
    if (gone) out.push(gone);
  }
  return out;
}
