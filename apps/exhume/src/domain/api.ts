// Exhume's own routes (everything under /api/exhume), beside the skeleton's task, approval and MCP routes. Each is
// scoped to the visitor's workspace; a comparison or draft from another workspace answers 404. Mounted by
// src/app/api/exhume/[[...path]]/route.ts, and called directly by tests.
import { createHash } from "node:crypto";
import { audit, type AppServer } from "@ossuary/skeleton";
import { z } from "zod";
import { analyse, type Analysis } from "./analysis.ts";
import { ClarifyError, decideDraft, draftEmail } from "./clarify-flow.ts";
import { deps } from "./deps.ts";
import { FileTooLargeError, UnsupportedFileError } from "./errors.ts";
import { parseDocument } from "./parse/index.ts";
import { DutyRow, FxRow, LocalRow, QuoteExtraction, fieldsOf, type Checks, type Field } from "./schemas.ts";
import { ensureDemoComparisons } from "./seed.ts";
import { deleteComparison, deleteTableRow, finishComparison, getComparison, getDocs, getTables, listComparisons, listOutbox, shortlistOp, undoLatestShortlist, updateExtraction, upsertDuty, upsertFx, upsertLocal } from "./store/index.ts";

const MAX_FILE = 10 * 1024 * 1024;
const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "not found" }, 404);

export function createApi(server: AppServer) {
  async function route(req: Request, ws: string, url: URL): Promise<Response> {
    const parts = url.pathname.replace(/^.*\/api\/exhume\/?/, "").split("/").filter(Boolean);
    const db = await server.db();
    await deps(); // makes sure the exhume tables exist
    const [a, b, c, d] = parts;

    if (a === "comparisons" && !b && req.method === "GET") {
      await ensureDemoComparisons(server, ws);
      return json({ comparisons: await listComparisons(db, ws) });
    }
    if (a === "upload" && req.method === "POST") return upload(req, ws);
    if (a === "comparisons" && b) {
      const comparison = await getComparison(db, ws, b);
      if (!comparison) return notFound();
      if (!c && req.method === "GET") {
        const docs = await getDocs(db, b);
        return json({ id: comparison.id, taskId: comparison.taskId, status: comparison.status, today: comparison.today, demo: comparison.demo, analysis: comparison.result, shortlist: comparison.shortlist, tables: comparison.tables, docs: docs.map((x) => ({ supplierId: x.supplierId, filename: x.filename, kind: x.kind, signals: x.signals, extraction: x.extraction, checks: x.checks, edits: x.edits })) });
      }
      if (!c && req.method === "DELETE") {
        if (comparison.demo) return json({ error: "demo comparisons stay; they expire with the workspace" }, 409);
        const keys = await deleteComparison(db, ws, b);
        const blobs = (await deps()).blobs;
        for (const k of keys) await blobs.delete(k).catch(() => undefined);
        return json({ deleted: b });
      }
      if (c === "shortlist" && !d && req.method === "POST") {
        const body = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("set"), item: z.string().min(1).max(60), supplierId: z.string().min(1).max(40) }), z.strictObject({ type: z.literal("clear"), item: z.string().min(1).max(60) })]).parse(await req.json());
        const r = await shortlistOp(db, b, body, "person");
        return json({ seq: r.seq, shortlist: r.state });
      }
      if (c === "shortlist" && d === "undo" && req.method === "POST") {
        const r = await undoLatestShortlist(db, b);
        return r ? json({ undone: r.undone, shortlist: r.state }) : json({ error: "nothing to undo" }, 409);
      }
      if (c === "edit" && req.method === "POST") return edit(req, ws, b, comparison.taskId);
      if (c === "clarify" && req.method === "POST") {
        const { supplierId } = z.strictObject({ supplierId: z.string().min(1).max(40) }).parse(await req.json());
        const draft = await draftEmail(server, ws, b, supplierId);
        return json({ draft, approve: `/api/exhume/outbox/${encodeURIComponent(draft.id)}/approve`, outbox: "/outbox" }, 201);
      }
      return notFound();
    }
    if (a === "outbox" && !b && req.method === "GET") return json({ outbox: await listOutbox(db, ws), note: "Demo outbox: nothing is sent." });
    if (a === "outbox" && b && (c === "approve" || c === "reject") && req.method === "POST") return json({ draft: await decideDraft(server, ws, decodeURIComponent(b), c === "approve" ? "approved" : "rejected") });
    if (a === "settings" && !b && req.method === "GET") return json(await getTables(db, ws));
    if (a === "settings" && b && req.method === "PUT") {
      // An edited row is no longer a demo row.
      if (b === "fx") await upsertFx(db, ws, { ...FxRow.parse(await req.json()), demo: false });
      else if (b === "duty") await upsertDuty(db, ws, { ...DutyRow.parse(await req.json()), demo: false });
      else if (b === "local") await upsertLocal(db, ws, { ...LocalRow.parse(await req.json()), demo: false });
      else return notFound();
      return json(await getTables(db, ws));
    }
    if (a === "settings" && b && c && req.method === "DELETE" && (b === "fx" || b === "duty" || b === "local")) {
      await deleteTableRow(db, ws, b, decodeURIComponent(c));
      return json(await getTables(db, ws));
    }
    return notFound();
  }

  /** Store the uploaded files, then start the comparison as a task through the skeleton's own route (the daily cap applies there). */
  async function upload(req: Request, ws: string): Promise<Response> {
    const form = await req.formData();
    const files = form.getAll("files").filter((f): f is File => typeof f !== "string");
    if (files.length < 2 || files.length > 6) return json({ error: "upload between 2 and 6 quotes" }, 400);
    const blobs = (await deps()).blobs;
    const refs: { name: string; mime?: string; blobKey: string }[] = [];
    for (const f of files) {
      if (f.size > MAX_FILE) throw new FileTooLargeError(f.name, `${Math.round(f.size / 1024 / 1024)} MB`, "10 MB");
      const bytes = new Uint8Array(await f.arrayBuffer());
      await parseDocument(f.name, bytes); // refuses an unsupported or unreadable file before any task starts
      const key = `uploads/${ws}/${createHash("sha256").update(bytes).digest("hex")}`;
      await blobs.put(key, bytes, f.type || "application/octet-stream");
      refs.push({ name: f.name.slice(0, 200), ...(f.type ? { mime: f.type } : {}), blobKey: key });
    }
    const res = await server.handle(new Request(new URL("/api/tasks", req.url), { method: "POST", headers: { cookie: req.headers.get("cookie") ?? "" }, body: JSON.stringify({ input: { files: refs } }) }));
    return res;
  }

  /** A person edits one figure: it is stored as feedback, marked person-verified, and the comparison is recomputed. */
  async function edit(req: Request, ws: string, comparisonId: string, taskId: string): Promise<Response> {
    const { supplierId, path, text } = z.strictObject({ supplierId: z.string().max(40), path: z.string().max(80), text: z.string().min(1).max(300) }).parse(await req.json());
    const db = await server.db();
    const docs = await getDocs(db, comparisonId);
    const doc = docs.find((x) => x.supplierId === supplierId);
    if (!doc) return notFound();
    const extraction = structuredClone(doc.extraction) as QuoteExtraction;
    const target = fieldsOf(extraction).find(([p]) => p === path)?.[1] as Field | undefined;
    if (!target) return json({ error: `no field "${path}" in this quote` }, 400);
    target.text = text;
    QuoteExtraction.parse(extraction);
    const checks: Checks = { ...doc.checks, [path]: "person" };
    await updateExtraction(db, comparisonId, supplierId, extraction, checks, { ...doc.edits, [path]: text });
    const comparison = (await getComparison(db, ws, comparisonId))!;
    const all = (await getDocs(db, comparisonId)).map((x) => ({ supplierId: x.supplierId, filename: x.filename, extraction: x.extraction, checks: x.checks, signals: x.signals }));
    const analysis: Analysis = analyse(all, comparison.tables, comparison.today);
    await finishComparison(db, comparisonId, analysis.suppliers.every((s) => s.complete && s.injectionSignals.length === 0) ? "ready" : "needs_review", analysis);
    await audit(db, { actor: `person:workspace:${ws}`, onBehalfOf: `workspace:${ws}`, event: "feedback.edit", taskId, workspaceId: ws, detail: { supplierId, path } });
    return json({ analysis });
  }

  return async function handle(req: Request): Promise<Response> {
    const w = server.workspace(req);
    if (!w) return json({ error: "WORKSPACE_SECRET is not set, so work can't be tied to a visitor" }, 503);
    let res: Response;
    try {
      res = await route(req, w.id, new URL(req.url));
    } catch (err) {
      const known = err instanceof z.ZodError ? json({ error: "the request body is not valid", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400) : err instanceof UnsupportedFileError || err instanceof FileTooLargeError || err instanceof ClarifyError ? json({ error: err.message }, err instanceof ClarifyError ? 409 : 400) : undefined;
      if (!known) console.warn(`[exhume] ${req.method} failed (${err instanceof Error ? err.name : "Error"})`);
      res = known ?? json({ error: "the request failed" }, 500);
    }
    if (w.setCookie) res.headers.append("set-cookie", w.setCookie);
    return res;
  };
}
