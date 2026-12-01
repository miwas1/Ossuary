// Exhume's own routes (everything under /api/exhume), beside the skeleton's task, approval and MCP routes. Each is
// scoped to the visitor's workspace; a comparison or draft from another workspace answers 404. Mounted by
// src/app/api/exhume/[[...path]]/route.ts, and called directly by tests.
//
// Every body is read with a size cap and every string field has a maximum; a malformed body or an empty upload is a
// 400, never a 500. An upload starts its task here, in the same workspace as the cookie it returns, after claiming
// one of the workspace's daily slots (requirement 25, task 9.2).
import { createHash } from "node:crypto";
import { audit, claimDailyTaskSlot, createTask, dailyTasksLeft, enqueue, sql } from "@ossuary/skeleton";
import { z } from "zod";
import { errorText, sizeText, tooLargeText } from "../app/_lib/format.ts";
import { FAKE_ONLY_SAMPLES } from "../fake.ts";
import type { ExhumeServer } from "../server.ts";
import { analyse, type Analysis, type AnalysisDoc } from "./analysis.ts";
import { ClarifyError, decideDraft, draftEmail, syncOutbox } from "./clarify-flow.ts";
import { deps } from "./deps.ts";
import { FileTooLargeError, UnsupportedFileError } from "./errors.ts";
import { parseDocument } from "./parse/index.ts";
import { RETENTION_DAYS, purgeSometimes, removeComparison } from "./retention.ts";
import { ComparisonInput, DutyRow, FxRow, LocalRow, QuoteExtraction, fieldsOf, type Checks, type Field } from "./schemas.ts";
import { FIXTURE_TODAY } from "./seed-tables.ts";
import { ensureDemoComparisons, sampleFile, sampleFiles } from "./seed.ts";
import { deleteTableRow, finishComparison, getComparison, getDocs, getOutbox, getTables, listComparisons, listOutbox, shortlistOp, undoLatestShortlist, updateExtraction, upsertDuty, upsertFx, upsertLocal, type ComparisonRow, type StoredDoc } from "./store/index.ts";

export const MAX_FILE = 10 * 1024 * 1024;
const MAX_FILES = 6;
/** The whole multipart body: six files at the limit, plus room for the form's own framing. */
const MAX_UPLOAD = MAX_FILES * MAX_FILE + 256 * 1024;
const MAX_JSON = 64 * 1024;
/** The key in a document's `edits` that records who cleared its injection warning, and when. */
export const CLEARED = "injection_signals";
export const SAMPLES_ONLY = FAKE_ONLY_SAMPLES;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "not found" }, 404);

/** A request the route refuses with a status and a message for the visitor. */
class RequestError extends Error {
  override name = "RequestError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The body's bytes, read as they arrive and refused past `max`, so an oversized body is never held whole. */
async function readBody(req: Request, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooBig = () => new RequestError(413, `the request is over the limit of ${sizeText(max)}`);
  if (Number(req.headers.get("content-length") ?? 0) > max) throw tooBig();
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
async function readJson(req: Request): Promise<unknown> {
  const bytes = await readBody(req, MAX_JSON);
  if (bytes.byteLength === 0) throw new RequestError(400, "the request needs a JSON body");
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new RequestError(400, "the request body is not valid JSON");
  }
}
async function readForm(req: Request): Promise<FormData> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data/i.test(type)) throw new RequestError(400, "send the quotes as multipart/form-data, in a field named files");
  const bytes = await readBody(req, MAX_UPLOAD);
  try {
    return await new Response(bytes, { headers: { "content-type": type } }).formData();
  } catch {
    throw new RequestError(400, "the upload couldn't be read; choose the files again");
  }
}

/** Blob keys in a task input that aren't the caller's own uploads (`uploads/<workspace>/…`): a run may read only those. */
export function foreignBlobKeys(input: unknown, workspaceId: string): string[] {
  const files = (input as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  return files.map((f) => (f as { blobKey?: unknown } | null)?.blobKey).filter((k): k is string => typeof k === "string" && !k.startsWith(`uploads/${workspaceId}/`));
}

/**
 * POST /api/tasks goes to the skeleton's route, but only after its input is checked to read nothing but the caller's
 * own uploads: a stored upload's key names its workspace, and another workspace's file is refused.
 */
export async function createTaskChecked(server: ExhumeServer, req: Request): Promise<Response> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readBody(req, 1_000_000);
  } catch (err) {
    if (err instanceof RequestError) return json({ error: err.message }, err.status);
    throw err;
  }
  let body: { input?: unknown } | undefined;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes)) as { input?: unknown };
  } catch {
    body = undefined; // the skeleton's route answers a malformed body
  }
  const w = server.workspace(req);
  // A visitor with no workspace yet has no uploads, so any stored key is someone else's.
  const ws = w && !w.setCookie ? w.id : "";
  if (body && foreignBlobKeys(body.input, ws).length > 0) return json({ error: "a comparison may read only this workspace's own uploads" }, 403);
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return server.handle(new Request(req.url, { method: "POST", headers, body: bytes }));
}

// Every string a visitor can send has a maximum (rows of the rate tables included).
const Text = (max: number) => z.string().trim().min(1).max(max);
const FxIn = FxRow.extend({ source: Text(120) });
const DutyIn = DutyRow.extend({ category: Text(60), source: Text(120) });
const LocalIn = LocalRow.extend({ name: Text(80), source: Text(120) });
const SupplierIn = z.strictObject({ supplierId: Text(40) });
const ShortlistIn = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("set"), item: Text(60), supplierId: Text(40) }), z.strictObject({ type: z.literal("clear"), item: Text(60) })]);
const EditIn = z.strictObject({ supplierId: Text(40), path: Text(80), text: Text(300) });

/** The documents as `analyse` takes them, with any warning a person cleared left out (requirement 16). */
function analysisDocs(docs: readonly StoredDoc[]): AnalysisDoc[] {
  return docs.map((x) => {
    const cleared = Boolean(x.edits[CLEARED]);
    return { supplierId: x.supplierId, filename: x.filename, extraction: cleared ? { ...x.extraction, injection_signals: [] } : x.extraction, checks: x.checks, signals: cleared ? [] : x.signals, notes: x.notes };
  });
}

export function createApi(server: ExhumeServer) {
  const cap = server.app.product.limits.max_tasks_per_workspace_per_day ?? 50;
  type Db = Awaited<ReturnType<ExhumeServer["db"]>>;

  async function recompute(db: Db, comparison: ComparisonRow): Promise<Analysis> {
    const analysis = analyse(analysisDocs(await getDocs(db, comparison.id)), comparison.tables, comparison.today);
    await finishComparison(db, comparison.id, analysis.suppliers.every((s) => s.complete && s.injectionSignals.length === 0) ? "ready" : "needs_review", analysis);
    return analysis;
  }

  /** A run's task, for a comparison that has no finished row yet (or never will, because the run failed). */
  async function taskOf(db: Db, ws: string, id: string): Promise<{ status: string; error: string | null; createdAt: string } | null> {
    const r = (await db.execute(sql`select status, result, created_at from bones.tasks where id = ${id} and app_id = ${server.app.id} and workspace_id = ${ws}`))[0];
    if (!r) return null;
    const result = (typeof r.result === "string" ? JSON.parse(r.result) : r.result) as { error?: unknown } | null;
    return { status: String(r.status), error: result?.error ? errorText(result.error, "the run failed") : null, createdAt: new Date(String(r.created_at)).toISOString() };
  }
  const RUNNING = new Set(["queued", "running", "waiting"]);
  /** A row the store still says is running, checked against its task: a run that ended without finishing it failed. */
  const shown = (status: string, task: { status: string } | null) => (status !== "running" ? status : task && RUNNING.has(task.status) ? "running" : "failed");

  async function daily(db: Db, ws: string) {
    return { left: await dailyTasksLeft(db, { appId: server.app.id, workspaceId: ws, cap }), cap };
  }

  /** Claim a daily slot, store the files as this workspace's uploads, and start the run. */
  async function start(req: Request, w: { id: string; setCookie?: string }, files: { name: string; mime?: string; bytes: Uint8Array }[], today?: string): Promise<Response> {
    const ws = w.id;
    const db = await server.db();
    const seen = new Set<string>();
    const unread: string[] = [];
    for (const f of files) {
      await parseDocument(f.name, f.bytes); // refuses an unsupported or unreadable file before any task starts
      seen.add(createHash("sha256").update(f.bytes).digest("hex"));
      if (server.canRead && !server.canRead(f.bytes)) unread.push(f.name);
    }
    if (unread.length > 0) {
      return json({ error: `${SAMPLES_ONLY}. ${unread.join(", ")} ${unread.length === 1 ? "isn't one of them" : "aren't among them"}: use "Try a sample", or download the sample quotes and upload those.`, samplesOnly: true }, 400);
    }
    if (seen.size < 2) return json({ error: "These are the same file more than once. A comparison needs at least two different quotes." }, 400);
    const slot = await claimDailyTaskSlot(db, { appId: server.app.id, workspaceId: ws, cap });
    if (!slot.ok) return json({ error: `This workspace has used its ${slot.cap} comparisons for today. You can run more tomorrow (from midnight UTC).`, daily: { left: 0, cap: slot.cap } }, 429);
    const { blobs } = await deps();
    const refs: { name: string; mime?: string; blobKey: string }[] = [];
    for (const f of files) {
      const blobKey = `uploads/${ws}/${createHash("sha256").update(f.bytes).digest("hex")}`;
      await blobs.put(blobKey, f.bytes, f.mime || "application/octet-stream");
      refs.push({ name: f.name.slice(0, 200), ...(f.mime ? { mime: f.mime.slice(0, 100) } : {}), blobKey });
    }
    const input = ComparisonInput.parse({ files: refs, ...(today ? { today } : {}) });
    const { taskId } = await createTask(server.app, { db, input, workspaceId: ws, actingFor: `workspace:${ws}` });
    await enqueue(db, { appId: server.app.id, workspaceId: ws, taskId, kind: "run" });
    // Run it: the worker loop on a long-lived server, a drain under this request's waitUntil on a Worker (D-173).
    server.kick();
    return json({ id: taskId, daily: { left: slot.remaining, cap } }, 202);
  }

  async function upload(req: Request, w: { id: string; setCookie?: string }): Promise<Response> {
    const form = await readForm(req);
    const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
    if (files.length < 2 || files.length > MAX_FILES) return json({ error: "Upload between 2 and 6 quotes." }, 400);
    const read: { name: string; mime?: string; bytes: Uint8Array }[] = [];
    for (const f of files) {
      const name = f.name.slice(0, 200) || "unnamed file";
      if (f.size === 0) throw new UnsupportedFileError(name, "the file is empty");
      if (f.size > MAX_FILE) return json({ error: tooLargeText(name, f.size, MAX_FILE) }, 413);
      read.push({ name, ...(f.type ? { mime: f.type } : {}), bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    return start(req, w, read);
  }

  /** A person edits one figure, or fills in a charge the quote left out: saved as feedback, person-verified, recomputed. */
  async function edit(req: Request, ws: string, comparison: ComparisonRow): Promise<Response> {
    const { supplierId, path, text } = EditIn.parse(await readJson(req));
    const db = await server.db();
    const doc = (await getDocs(db, comparison.id)).find((x) => x.supplierId === supplierId);
    if (!doc) return notFound();
    const extraction = structuredClone(doc.extraction) as QuoteExtraction;
    const target = fieldsOf(extraction).find(([p]) => p === path)?.[1] as Field | undefined;
    const charge = /^(freight|insurance)\.amount$/.exec(path)?.[1] as "freight" | "insurance" | undefined;
    const categoryLine = /^lines\.(\d+)\.category$/.exec(path)?.[1];
    if (target) target.text = text;
    else if (categoryLine !== undefined && extraction.lines[Number(categoryLine)]) {
      // A line's duty category, corrected by a person: it is then person-verified like any edited figure (M6).
      extraction.lines[Number(categoryLine)]!.category = text.trim();
    }
    else if (charge && extraction[charge].state === "not_quoted") {
      // Only a charge the comparison counts as missing: one the incoterm already covers needs no figure.
      const summary = (comparison.result as Analysis | null)?.suppliers.find((x) => x.supplierId === supplierId);
      if (!summary?.missing.some((m) => m.toLowerCase().startsWith(charge))) return json({ error: `${charge} isn't missing from this quote, so there is nothing to fill in.` }, 400);
      if (!/\d/.test(text)) return json({ error: `Enter the ${charge} amount as a figure, in the quote's currency.` }, 400);
      // The figure isn't on the quote: its citation says so, and who entered it (requirement 21).
      extraction[charge] = { state: "quoted", amount: { text, ref: extraction.supplier.ref, snippet: `Not on the quote: entered by a person on ${new Date().toISOString().slice(0, 10)}: ${text}` } };
    } else return json({ error: `no field "${path}" in this quote` }, 400);
    QuoteExtraction.parse(extraction);
    const checks: Checks = { ...doc.checks, [path]: "person" };
    await updateExtraction(db, comparison.id, supplierId, extraction, checks, { ...doc.edits, [path]: text });
    const analysis = await recompute(db, comparison);
    await audit(db, { actor: `person:workspace:${ws}`, onBehalfOf: `workspace:${ws}`, event: "feedback.edit", taskId: comparison.taskId, workspaceId: ws, detail: { supplierId, path, filled: !target && categoryLine === undefined } });
    return json({ analysis });
  }

  /** A person clears a quote's injection warning: the text stays ignored, but the quote may now be shortlisted. Who and when are recorded. */
  async function clearWarning(req: Request, ws: string, comparison: ComparisonRow): Promise<Response> {
    const { supplierId } = SupplierIn.parse(await readJson(req));
    const db = await server.db();
    const doc = (await getDocs(db, comparison.id)).find((x) => x.supplierId === supplierId);
    if (!doc) return notFound();
    if (doc.signals.length + doc.extraction.injection_signals.length === 0) return json({ error: "This quote has no warning to clear." }, 409);
    if (doc.edits[CLEARED]) return json({ error: "This warning was already cleared." }, 409);
    const by = `person:workspace:${ws}`;
    await updateExtraction(db, comparison.id, supplierId, doc.extraction, doc.checks, { ...doc.edits, [CLEARED]: `cleared by ${by} at ${new Date().toISOString()}` });
    await audit(db, { actor: by, onBehalfOf: `workspace:${ws}`, event: "injection.cleared", taskId: comparison.taskId, workspaceId: ws, detail: { supplierId, signals: doc.signals.length + doc.extraction.injection_signals.length } });
    return json({ analysis: await recompute(db, comparison) });
  }

  async function route(req: Request, w: { id: string; setCookie?: string }, parts: string[]): Promise<Response> {
    const ws = w.id;
    const db = await server.db();
    await deps(); // makes sure the exhume tables exist
    const [a, b, c, d] = parts;
    const get = req.method === "GET";
    const post = req.method === "POST";

    if (a === "comparisons" && !b && get) {
      await ensureDemoComparisons(server, ws);
      const rows = await listComparisons(db, ws);
      const listed = [];
      for (const r of rows) {
        if (r.demo && r.status === "running") continue; // a demo still being made appears when it is whole
        listed.push({ ...r, status: r.status === "running" ? shown(r.status, await taskOf(db, ws, r.id)) : r.status });
      }
      // Runs still going that haven't written their comparison yet.
      const pending = await db.execute(sql`select t.id, t.created_at from bones.tasks t where t.app_id = ${server.app.id} and t.workspace_id = ${ws} and t.status in ('queued', 'running')
        and not exists (select 1 from exhume.comparisons c where c.id = t.id) order by t.created_at desc limit 10`);
      const running = pending.map((t) => ({ id: String(t.id), status: "running", today: new Date(String(t.created_at)).toISOString().slice(0, 10), demo: false, createdAt: new Date(String(t.created_at)).toISOString() }));
      return json({ comparisons: [...running, ...listed], daily: await daily(db, ws), retentionDays: RETENTION_DAYS });
    }
    if (a === "upload" && !b && post) return upload(req, w);
    if (a === "samples") {
      // samplesOnly: on the fake provider these are the only quotes the app can read, so the Upload screen says so.
      if (!b && get) return json({ files: sampleFiles().map((f) => ({ name: f.name, size: f.bytes.byteLength, url: `/api/exhume/samples/${encodeURIComponent(f.name)}` })), today: FIXTURE_TODAY, samplesOnly: server.canRead !== undefined });
      if (b === "run" && !c && post) return start(req, w, sampleFiles(), FIXTURE_TODAY);
      if (b && !c && get) {
        const f = sampleFile(decodeURIComponent(b));
        if (!f) return notFound();
        return new Response(f.bytes, { headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${f.name.replace(/[^\w.-]/g, "_")}"`, "x-content-type-options": "nosniff" } });
      }
      return notFound();
    }
    if (a === "comparisons" && b) {
      const comparison = await getComparison(db, ws, b);
      if (!comparison) {
        // A run writes its comparison when it finishes: until then, or if it failed, answer from its task.
        const task = !c && get ? await taskOf(db, ws, b) : null;
        if (!task) return notFound();
        return json({ id: b, taskId: b, status: RUNNING.has(task.status) ? "running" : "failed", error: RUNNING.has(task.status) ? null : (task.error ?? "The comparison didn't finish."), today: task.createdAt.slice(0, 10), demo: false, analysis: null, shortlist: {}, docs: [] });
      }
      if (!c && get) {
        const docs = await getDocs(db, b);
        const task = comparison.status === "running" ? await taskOf(db, ws, comparison.taskId) : null;
        const status = shown(comparison.status, task);
        return json({
          id: comparison.id,
          taskId: comparison.taskId,
          status,
          error: status === "failed" ? (task?.error ?? "The comparison didn't finish.") : null,
          today: comparison.today,
          demo: comparison.demo,
          analysis: comparison.result ?? null,
          shortlist: comparison.shortlist,
          tables: comparison.tables,
          docs: docs.map((x) => ({ supplierId: x.supplierId, filename: x.filename, kind: x.kind, signals: x.signals, extraction: x.extraction, checks: x.checks, edits: x.edits, warningCleared: x.edits[CLEARED] ?? null })),
        });
      }
      if (!c && req.method === "DELETE") {
        if (comparison.demo) return json({ error: `Demo comparisons can't be deleted. Like every comparison, they are removed after ${RETENTION_DAYS} days.` }, 409);
        await removeComparison(server, ws, b);
        return json({ deleted: b });
      }
      if (!comparison.result && c) return json({ error: "That comparison hasn't finished." }, 409);
      if (c === "shortlist" && !d && post) {
        // The store refuses an item no supplier quotes, or a supplier that isn't in the comparison (a 400).
        const r = await shortlistOp(db, b, ShortlistIn.parse(await readJson(req)), "person");
        return json({ seq: r.seq, shortlist: r.state });
      }
      if (c === "shortlist" && d === "undo" && post) {
        const r = await undoLatestShortlist(db, b);
        return r ? json({ undone: r.undone, shortlist: r.state }) : json({ error: "nothing to undo" }, 409);
      }
      if (c === "edit" && !d && post) return edit(req, ws, comparison);
      if (c === "clear-warning" && !d && post) return clearWarning(req, ws, comparison);
      if (c === "clarify" && !d && post) {
        const { supplierId } = SupplierIn.parse(await readJson(req));
        const draft = await draftEmail(server, ws, b, supplierId);
        return json({ draft, approve: `/api/exhume/outbox/${encodeURIComponent(draft.id)}/approve`, outbox: "/outbox" }, 201);
      }
      return notFound();
    }
    if (a === "outbox" && !b && get) {
      await syncOutbox(db, ws); // follows decisions made through the generic approvals route
      return json({ outbox: await listOutbox(db, ws), note: "Demo outbox: nothing is sent." });
    }
    if (a === "outbox" && b && (c === "approve" || c === "reject") && !d && post) return json({ draft: await decideDraft(server, ws, decodeURIComponent(b), c === "approve" ? "approved" : "rejected") });
    if (a === "settings" && !b && get) return json(await getTables(db, ws));
    if (a === "settings" && b && !c && req.method === "PUT") {
      // An edited row is no longer a demo row.
      const body = await readJson(req);
      if (b === "fx") await upsertFx(db, ws, { ...FxIn.parse(body), demo: false });
      else if (b === "duty") await upsertDuty(db, ws, { ...DutyIn.parse(body), demo: false });
      else if (b === "local") await upsertLocal(db, ws, { ...LocalIn.parse(body), demo: false });
      else return notFound();
      return json(await getTables(db, ws));
    }
    if (a === "settings" && b && c && !d && req.method === "DELETE" && (b === "fx" || b === "duty" || b === "local")) {
      await deleteTableRow(db, ws, b, decodeURIComponent(c).slice(0, 120));
      return json(await getTables(db, ws));
    }
    return notFound();
  }

  /** An approval link from the MCP tool: it names one draft and its workspace, so no cookie is read or set. */
  async function byLink(req: Request, parts: string[]): Promise<Response> {
    const [, token, action, extra] = parts;
    if (!server.links) return json({ error: "This server has no WORKSPACE_SECRET, so it can't check approval links." }, 503);
    const link = server.links.verify(decodeURIComponent(token ?? ""));
    if (!link.ok) return link.reason === "expired" ? json({ error: "This approval link has expired. Ask for the draft again to get a new link." }, 410) : json({ error: "This approval link isn't valid." }, 404);
    const db = await server.db();
    await deps();
    if (!action && req.method === "GET") {
      await syncOutbox(db, link.workspaceId, link.draftId);
      const row = await getOutbox(db, link.workspaceId, link.draftId);
      if (!row) return json({ error: "That draft is gone: its comparison was deleted." }, 404);
      return json({ draft: { subject: row.subject, body: row.body, to: row.to, status: row.status, createdAt: row.createdAt }, expiresAt: link.expiresAt });
    }
    if ((action === "approve" || action === "reject") && !extra && req.method === "POST") {
      const row = await decideDraft(server, link.workspaceId, link.draftId, action === "approve" ? "approved" : "rejected", `approval-link:${link.workspaceId}`);
      return json({ draft: { subject: row.subject, body: row.body, to: row.to, status: row.status, createdAt: row.createdAt }, expiresAt: link.expiresAt });
    }
    return notFound();
  }

  async function guard(req: Request, fn: () => Promise<Response>): Promise<Response> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof RequestError) return json({ error: err.message }, err.status);
      if (err instanceof z.ZodError) return json({ error: "the request body is not valid", issues: err.issues.slice(0, 10).map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
      if (err instanceof UnsupportedFileError || err instanceof FileTooLargeError) return json({ error: err.message }, 400);
      if (err instanceof ClarifyError) return json({ error: err.message }, err.status);
      const code = (err as { code?: unknown }).code ?? (err instanceof Error ? err.name : "Error");
      // A blob store error names the variable or S3 status at fault and never a value (the blob module's rule), so
      // the operator's log carries it; the visitor still sees only "the request failed".
      console.warn(`[exhume] ${req.method} failed (${code})${code === "blob" && err instanceof Error ? `: ${err.message.slice(0, 200)}` : ""}`);
      return json({ error: "the request failed" }, 500);
    }
  }

  return async function handle(req: Request): Promise<Response> {
    const w = server.workspace(req);
    if (!w) return json({ error: "This server can't serve yet: a setting it needs is missing. Its health check (/api/health) says which." }, 503);
    if (server.purges) purgeSometimes(server);
    const parts = new URL(req.url).pathname.replace(/^.*\/api\/exhume\/?/, "").split("/").filter(Boolean);
    if (parts[0] === "drafts") return guard(req, () => byLink(req, parts));
    const res = await guard(req, () => route(req, w, parts));
    if (w.setCookie) res.headers.append("set-cookie", w.setCookie);
    return res;
  };
}
