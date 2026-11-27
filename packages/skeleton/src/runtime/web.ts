// The web runtime (D-116 to D-118, D-120, D-121): the routes every app's first screen calls. A task is
// created `queued` with a `run` job, the worker runs it, and the browser follows it over SSE. Every
// query names the caller's workspace, which comes from a signed cookie, so a task or approval in
// another workspace is a 404.
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ZodType } from "zod";
import type { DbHandle } from "../db/client.ts";
import { BodyTooLargeError, GuardError } from "../errors.ts";
import type { Gateway } from "../gateway/gateway.ts";
import { decideApproval } from "../guard/approval.ts";
import type { AppDefinition } from "../harness/define-app.ts";
import { createSession } from "../harness/realtime.ts";
import { createTask, undoable, undoTask } from "../harness/run-task.ts";
import type { Pattern } from "../harness/types.ts";
import { createRedactor } from "../trace/redact.ts";
import { requestStop, resetEvents, subscribe, type TaskEvent } from "./events.ts";
import { enqueue } from "./jobs.ts";
import { servingProblem } from "./readiness.ts";
import { claimDailyTaskSlot } from "./task-cap.ts";
import { workspaceOf } from "./workspace.ts";

/** Every DbHandle has `transaction`; without it, the steps that belong together run one after another. */
type Db = Pick<DbHandle, "execute"> & Partial<Pick<DbHandle, "transaction">>;
const atomically = <T>(db: Db, fn: (tx: Pick<DbHandle, "execute">) => Promise<T>): Promise<T> => (db.transaction ? db.transaction(fn) : fn(db));

export interface WebRuntimeOptions {
  app: AppDefinition<Pattern>;
  db(): Promise<Db>;
  gateway(): Gateway;
  mode: "fake" | "live";
  /** The schema of a task's input; anything is accepted when omitted. */
  input?: ZodType;
  env?: NodeJS.ProcessEnv;
  /** How often the event stream reads the task row, for runs in another process. */
  pollMs?: number;
  /** Error classes whose own message is written for the visitor (an app's errors); any other class is shown with a fixed sentence. */
  visibleErrors?: readonly string[];
  log?(message: string): void;
}

export const DEFAULT_TASKS_PER_DAY = 50;
const ENDED = new Set(["completed", "failed", "stopped", "undone", "waiting"]);
const MAX_BODY_BYTES = 1_000_000;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ error: "not found" }, 404);

/**
 * A request body's bytes, read as they arrive: past `maxBytes` the read stops and BodyTooLargeError is
 * thrown, so an oversized body never sits whole in memory. A declared Content-Length over the limit fails first.
 */
export async function readBodyBytes(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new BodyTooLargeError(maxBytes);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** A JSON request body under `maxBytes` (1 MB by default); `{}` when empty. Bad JSON throws SyntaxError. */
export async function readJsonBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const text = new TextDecoder().decode(await readBodyBytes(req, maxBytes));
  return text ? (JSON.parse(text) as unknown) : {};
}
const readJson = (req: Request) => readJsonBody(req);

// What a visitor is told about a failed task: its class and a fixed sentence for that class, never the
// exception's own text, which can hold a query, a file path or a vendor's reply (SEC-03).
const SAFE_ERRORS: Record<string, string> = {
  GatewayError: "The model service didn't answer. Try again in a minute.",
  ProviderError: "The model service didn't answer. Try again in a minute.",
  PromptTooLongError: "The input is too long for the models this app uses.",
  StructuredOutputError: "The model's answer wasn't in the expected form, even after a repair.",
  Truncated: "The model's answer was cut off at its length limit.",
  Refused: "The model declined to answer.",
  BudgetExceeded: "The task reached one of its limits.",
  TaskStateError: "This task's saved state couldn't be read.",
  BlobError: "A stored file couldn't be read or written.",
  GuardError: "A safety check stopped this task.",
  ModelNotAllowedError: "This app isn't set up for the model that task needed.",
  JudgeConflictError: "This app isn't set up for the model that task needed.",
  PriceMissingError: "This app isn't set up for the model that task needed.",
};

/**
 * A failed task's error as a visitor may see it: `{ class, message }` with a fixed, safe message. A class
 * in `visible` (an app's own error, written for the visitor) keeps its stored message, already redacted.
 */
export function safeTaskError(error: unknown, visible: readonly string[] = []): { class: string; message: string } | null {
  if (!error || typeof error !== "object") return null;
  const raw = (error as { class?: unknown }).class;
  const cls = typeof raw === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(raw) ? raw : "Error";
  const own = (error as { message?: unknown }).message;
  if (visible.includes(cls) && typeof own === "string" && own) return { class: cls, message: own.slice(0, 300) };
  return { class: cls, message: SAFE_ERRORS[cls] ?? "Something went wrong while running this task." };
}

export type WebRuntime = ((req: Request) => Promise<Response>) & {
  /** The visitor's workspace for this request, and the Set-Cookie to send when it is new; undefined when the server can't serve (see `unavailable`). For an app's own routes (D-147). */
  workspace(req: Request): { id: string; setCookie?: string } | undefined;
  /** Why this server can't serve (a missing WORKSPACE_SECRET, DAILY_SPEND_CAP_USD or production DATABASE_URL), or undefined. */
  unavailable(): string | undefined;
};
export function createWebRuntime(o: WebRuntimeOptions): WebRuntime {
  const env = o.env ?? process.env;
  const { app } = o;
  const redact = createRedactor(env);
  const cap = app.product.limits.max_tasks_per_workspace_per_day ?? DEFAULT_TASKS_PER_DAY;
  let secret = env.WORKSPACE_SECRET;
  if (!secret && o.mode === "fake") {
    // Fake mode needs no set-up: a secret for this process only (D-120).
    secret = randomBytes(32).toString("base64url");
    (o.log ?? console.warn)(`[ossuary] ${app.id}: WORKSPACE_SECRET is not set, so workspace cookies won't survive a restart`);
  }

  const task = async (db: Db, ws: string, id: string) =>
    (await db.execute(sql`select id, status, result, state from bones.tasks where id = ${id} and app_id = ${app.id} and workspace_id = ${ws}`))[0];

  function view(row: Record<string, unknown>) {
    const result = (row.result ?? {}) as Record<string, unknown>;
    const used = (row.state as { budget?: { steps?: number; spendMicros?: number } } | null)?.budget;
    return {
      id: row.id,
      status: row.status,
      output: result.output ?? null,
      refusal: result.refusal ?? null,
      stop: result.stop ?? null,
      error: safeTaskError(result.error, o.visibleErrors),
      approval: row.status === "waiting" ? (result.approval ?? null) : null,
      undoable: row.status === "completed" && undoable(app, row.state),
      steps: used?.steps ?? 0,
      spendMicros: used?.spendMicros ?? 0,
    };
  }

  /** Server-sent events for one task: what the run publishes, plus status read from the task row. */
  function events(db: Db, ws: string, id: string, first: string): Response {
    const encoder = new TextEncoder();
    let close = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true;
        let status = "";
        const send = (event: string, data: unknown) => {
          if (open) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        // The browser going away cancels the stream, which closes it: only the listeners are let go then.
        const release = () => {
          if (!open) return false;
          open = false;
          clearInterval(timer);
          unsubscribe();
          return true;
        };
        const end = () => {
          if (release()) controller.close();
        };
        const seen = (next: string) => {
          if (next === status) return;
          status = next;
          send("status", { status });
          if (ENDED.has(status)) {
            send("done", { status });
            end();
          }
        };
        const onEvent = (e: TaskEvent) => {
          if (e.type === "done") seen(e.status);
          else if (e.type !== "status") send(e.type, e);
        };
        const poll = () => {
          void task(db, ws, id).then(
            (row) => row && seen(String(row.status)),
            () => undefined,
          );
        };
        const timer = setInterval(poll, o.pollMs ?? 500);
        let unsubscribe = () => {};
        close = release;
        seen(first);
        if (open) unsubscribe = subscribe(id, onEvent);
        if (!open) unsubscribe();
      },
      cancel() {
        close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } });
  }

  async function route(req: Request, ws: string): Promise<Response> {
    const path = new URL(req.url).pathname.replace(/\/+$/, "");
    const db = await o.db();
    const actor = `workspace:${ws}`;

    // One atomic claim per task, so concurrent requests can't pass the cap (Requirement 17.2).
    const atCap = async () => {
      const slot = await claimDailyTaskSlot(db, { appId: app.id, workspaceId: ws, cap });
      return slot.ok ? undefined : json({ error: `this workspace has reached its cap of ${cap} tasks a day`, cap }, 429);
    };

    // A voice session (realtime-split): made here in the visitor's workspace, then named to the voice agent.
    if (path.endsWith("/api/sessions") && req.method === "POST") {
      if (app.pattern.kind !== "realtime-split") return notFound();
      const capped = await atCap();
      if (capped) return capped;
      const { taskId } = await createSession(app, { db, gateway: o.gateway(), workspaceId: ws });
      return json({ id: taskId }, 201);
    }

    if (path.endsWith("/api/tasks") && req.method === "POST") {
      if (app.pattern.kind === "realtime-split") return json({ error: "this app runs voice sessions; start one with POST /api/sessions" }, 409);
      const body = (await readJson(req)) as { input?: unknown };
      const parsed = o.input ? o.input.safeParse(body.input) : { success: true as const, data: body.input ?? null };
      if (!parsed.success) return json({ error: "invalid input", issues: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`) }, 400);
      const capped = await atCap();
      if (capped) return capped;
      const { taskId } = await createTask(app, { db, input: parsed.data, workspaceId: ws, actingFor: actor });
      await enqueue(db, { appId: app.id, workspaceId: ws, taskId, kind: "run" });
      return json({ id: taskId }, 202);
    }

    if (path.endsWith("/api/approvals") && req.method === "GET") {
      // An approval whose task was stopped, failed or undone can no longer lead anywhere, so it isn't offered.
      // A completed task's can: an app may ask for approval after the task's own run (Exhume's outbox).
      const rows = await db.execute(sql`
        select a.id, a.task_id, a.action, a.summary, a.reversible, a.external, a.preview, a.created_at
        from bones.approvals a join bones.tasks t on t.id = a.task_id
        where a.status = 'pending' and a.workspace_id = ${ws} and t.app_id = ${app.id} and t.status not in ('stopped', 'failed', 'undone')
        order by a.created_at`);
      return json({ approvals: rows.map((r) => ({ id: r.id, taskId: r.task_id, action: r.action, summary: r.summary, reversible: r.reversible === true, external: r.external === true, preview: r.preview ?? null })) });
    }

    const decide = /\/api\/approvals\/([^/]+)\/(approve|reject)$/.exec(path);
    if (decide && req.method === "POST") {
      const id = decodeURIComponent(decide[1]!);
      const row = (await db.execute(sql`
        select a.status, a.task_id from bones.approvals a join bones.tasks t on t.id = a.task_id
        where a.id = ${id} and a.workspace_id = ${ws} and t.app_id = ${app.id}`))[0];
      if (!row) return notFound();
      if (row.status !== "pending") return json({ error: "this approval was already decided" }, 409);
      const body = (await readJson(req).catch(() => ({}))) as { reason?: unknown };
      const decision = decide[2] === "approve" ? "approved" : "rejected";
      const taskId = String(row.task_id);
      // The decision, the task's return to the queue and its run job commit together, so a crash between
      // them can't leave a task waiting on an approval that is no longer pending (D-85).
      try {
        await atomically(db, async (tx) => {
          await decideApproval(tx, { id, decision, decidedBy: actor, ...(typeof body.reason === "string" ? { reason: redact(body.reason.slice(0, 500)) } : {}) });
          await tx.execute(sql`update bones.tasks set status = 'queued', updated_at = now() where id = ${taskId} and status = 'waiting'`);
          await enqueue(tx, { appId: app.id, workspaceId: ws, taskId, kind: "run" });
        });
      } catch (err) {
        if (err instanceof GuardError) return json({ error: "this approval was already decided" }, 409); // decided by a request that raced this one
        throw err;
      }
      resetEvents(taskId);
      return json({ id, status: decision, taskId });
    }

    const one = /\/api\/tasks\/([^/]+)(?:\/(events|stop|undo|feedback))?$/.exec(path);
    if (!one) return notFound();
    const id = decodeURIComponent(one[1]!);
    const row = await task(db, ws, id);
    if (!row) return notFound(); // also a task in another workspace: its existence isn't revealed (D-117)
    const action = one[2];

    if (!action && req.method === "GET") return json(view(row));
    if (action === "events" && req.method === "GET") return events(db, ws, id, String(row.status));
    if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

    if (action === "stop") {
      requestStop(id);
      await atomically(db, async (tx) => {
        // A session (realtime-split) has no run to queue: the flag is what its next turn reads (Requirement 13.4).
        await tx.execute(sql`update bones.tasks set stop_requested = true, updated_at = now() where id = ${id}`);
        // A waiting task has no run in hand, so one is queued to end it.
        if (row.status === "waiting" && app.pattern.kind !== "realtime-split") {
          const moved = await tx.execute(sql`update bones.tasks set status = 'queued' where id = ${id} and status = 'waiting' returning id`);
          if (moved.length > 0) await enqueue(tx, { appId: app.id, workspaceId: ws, taskId: id, kind: "run" });
        }
      });
      return json({ id, stop: "requested" }, 202);
    }
    if (action === "undo") {
      const r = await undoTask(app, { db, gateway: o.gateway(), taskId: id, workspaceId: ws });
      if (r.ok) return json({ id, status: "undone", undone: r.undone });
      if (r.reason === "not_found") return notFound();
      return json({ error: r.reason === "not_completed" ? "only a completed task can be undone" : r.reason === "nothing_left" ? "there is nothing left to undo: it has been changed since" : "this task has nothing that can be undone" }, 409);
    }
    if (action === "feedback") {
      const body = (await readJson(req)) as { rating?: unknown; note?: unknown };
      if (body.rating !== 1 && body.rating !== -1) return json({ error: "rating must be 1 or -1" }, 400);
      const feedbackId = randomUUID();
      await db.execute(sql`
        insert into bones.feedback (id, task_id, rating, note, caller)
        values (${feedbackId}, ${id}, ${body.rating}, ${typeof body.note === "string" ? redact(body.note.slice(0, 2_000)) : null}, ${actor})`);
      return json({ id: feedbackId, taskId: id }, 201);
    }
    return notFound();
  }

  // A setting the deployment needs is missing: every route says so (D-120, D-121).
  const problem = () => servingProblem(env, o.mode) ?? (secret ? undefined : "WORKSPACE_SECRET is not set, so tasks can't be tied to a visitor");

  async function handle(req: Request): Promise<Response> {
    const unavailable = problem();
    if (unavailable || !secret) return json({ error: unavailable }, 503);
    const ws = workspaceOf(req, secret);
    let res: Response;
    try {
      res = await route(req, ws.id);
    } catch (err) {
      const bad = err instanceof SyntaxError || err instanceof BodyTooLargeError;
      res = bad ? json({ error: "the request body must be JSON under 1 MB" }, err instanceof BodyTooLargeError ? 413 : 400) : json({ error: "the request failed" }, 500);
      if (!bad) (o.log ?? console.warn)(`[ossuary] ${app.id}: ${req.method} failed (${err instanceof Error ? err.name : "Error"})`);
    }
    if (ws.setCookie) res.headers.append("set-cookie", ws.setCookie);
    return res;
  }
  return Object.assign(handle, {
    workspace: (req: Request) => (secret && !problem() ? workspaceOf(req, secret) : undefined),
    unavailable: problem,
  });
}
