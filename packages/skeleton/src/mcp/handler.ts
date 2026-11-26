// createMcpHandler: the app's MCP server on the official SDK's Streamable HTTP transport, stateless,
// with the four standard tools, the app's tools and its Skills (INT-01, INT-02, framework §13). Every
// request is authenticated per caller and rate limited in the database; every call is audited, and
// every output is redacted and validated before it leaves (INT-08, SEC-03).
import { createHash, randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { sql } from "drizzle-orm";
import { z, type ZodObject, type ZodRawShape, type ZodType } from "zod";
import type { DbHandle } from "../db/client.ts";
import { ManifestError } from "../errors.ts";
import type { Gateway } from "../gateway/gateway.ts";
import { audit } from "../guard/audit.ts";
import type { AppDefinition } from "../harness/define-app.ts";
import type { Pattern } from "../harness/types.ts";
import { createRedactor } from "../trace/redact.ts";
import { callerFor, parseKeys } from "./keys.ts";
import { hitRateLimit } from "./rate-limit.ts";
import { loadSkills, type Skill } from "./skills.ts";

type Db = Pick<DbHandle, "execute">;

export interface McpToolContext {
  caller: string;
  workspaceId: string;
  db: Db;
}

export interface McpAppTool<I = unknown, O = unknown> {
  description: string;
  input: ZodObject<ZodRawShape>;
  output: ZodObject<ZodRawShape>;
  run(input: I, ctx: McpToolContext): Promise<O>;
}

export interface McpHandlerOptions {
  db: () => Promise<Db>;
  gateway: () => Gateway;
  env?: NodeJS.ProcessEnv;
  /** The schema of `run`'s `input`; any JSON when omitted. */
  input?: ZodType;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools?: Record<string, McpAppTool<any, any>>;
  skills?: readonly Skill[];
  now?: () => number;
}

export const STANDARD_TOOLS = ["run", "status", "result", "feedback"] as const;

const Status = z.enum(["running", "waiting", "completed", "failed", "stopped"]);
const RefusalOut = z.object({ kind: z.string(), action: z.string().optional(), approvalId: z.string().optional(), categories: z.array(z.string()).optional() });

export const OUTPUT_SCHEMAS = {
  run: z.object({ task_id: z.string(), status: Status }),
  status: z.object({
    task_id: z.string(),
    status: Status,
    steps: z.number().int().min(0),
    approvals_waiting: z.array(z.object({ id: z.string(), action: z.string(), summary: z.string().nullable() })),
  }),
  result: z.object({ task_id: z.string(), status: Status, output: z.unknown(), refusal: RefusalOut.nullable(), summary: z.string() }),
  feedback: z.object({ feedback_id: z.string(), task_id: z.string() }),
} as const;

const TaskId = z.string().min(1).max(200);

/** A UUID-shaped task ID from the caller and an idempotency key, so a retried run finds its task (HAR-07). */
export function idempotentTaskId(caller: string, key: string): string {
  const h = createHash("sha256").update(`${caller}\u0000${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface TaskRow {
  id: string;
  status: z.infer<typeof Status>;
  result: { output?: unknown; refusal?: z.infer<typeof RefusalOut>; error?: { class: string }; steps?: number; spendMicros?: number; approval?: { id: string } } | null;
  state: { budget?: { steps?: number } } | null;
}

async function findTask(db: Db, appId: string, workspaceId: string, taskId: string): Promise<TaskRow | undefined> {
  const rows = await db.execute(sql`select id, status, result, state from bones.tasks where id = ${taskId} and app_id = ${appId} and workspace_id = ${workspaceId}`);
  return rows[0] as TaskRow | undefined;
}

/** A one-sentence final-state summary, never a bare "done" (UX-02). */
export function summarize(t: TaskRow): string {
  const r = t.result ?? {};
  const steps = r.steps ?? t.state?.budget?.steps ?? 0;
  switch (t.status) {
    case "completed":
      return `Completed in ${steps} step${steps === 1 ? "" : "s"} for $${((r.spendMicros ?? 0) / 1e6).toFixed(6)}.`;
    case "waiting":
      return `Waiting for a person to decide approval ${r.approval?.id ?? "(unknown)"}.`;
    case "stopped":
      return r.refusal ? `Stopped: ${r.refusal.kind}${r.refusal.action ? ` (${r.refusal.action})` : ""}; nothing was shown or changed by it.` : `Stopped at a budget cap after ${steps} steps.`;
    case "failed":
      return `Failed with ${r.error?.class ?? "an error"} after ${steps} steps.`;
    default:
      return `Still running after ${steps} steps.`;
  }
}

function jsonRpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), { status, headers: { "content-type": "application/json", ...headers } });
}

export function createMcpHandler(app: AppDefinition<Pattern>, opts: McpHandlerOptions): (req: Request) => Promise<Response> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const redact = createRedactor(env);
  const declared = app.product.interfaces?.mcp?.tools ?? [];
  const tools = opts.tools ?? {};
  const label = `${app.id}/product.yaml`;
  for (const name of declared) {
    if ((STANDARD_TOOLS as readonly string[]).includes(name)) throw new ManifestError(label, [{ path: "interfaces.mcp.tools", message: `"${name}" is a standard tool; list only app tools` }]);
    if (!tools[name]) throw new ManifestError(label, [{ path: "interfaces.mcp.tools", message: `declares "${name}", but createMcpHandler got no implementation for it` }]);
  }
  for (const name of Object.keys(tools)) {
    if (!declared.includes(name)) throw new ManifestError(label, [{ path: "interfaces.mcp.tools", message: `"${name}" is implemented but not declared` }]);
  }
  const skills = opts.skills ?? loadSkills(app.dir, { appId: app.id, declared: app.product.interfaces?.skills ?? [] });
  const limit = app.product.interfaces?.mcp?.rate_limit_per_minute ?? 60;
  const inputSchema = opts.input ?? z.unknown();

  function buildServer(caller: string, db: Db): McpServer {
    const workspaceId = `mcp:${caller}`;
    const actor = `mcp:${caller}`;
    const server = new McpServer({ name: app.id, version: "0.1.0" }, { capabilities: { tools: {}, resources: {} } });
    // Redact, then validate: nothing leaves that isn't schema-valid and secret-free (INT-08).
    async function respond(tool: string, schema: ZodType, taskId: string | null, fn: () => Promise<unknown>) {
      let ok = false;
      try {
        const value = schema.parse(redact(await fn()));
        ok = true;
        return { content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> };
      } catch (err) {
        const message = redact(err instanceof z.ZodError ? "the tool's output didn't match its schema" : (err as Error).message);
        return { content: [{ type: "text" as const, text: message }], isError: true };
      } finally {
        await audit(db, { actor, onBehalfOf: actor, event: `mcp.${tool}`, taskId, workspaceId, detail: { ok } }, redact).catch(() => undefined);
      }
    }
    const notFound = (id: string) => new Error(`no task ${id} for this caller`);

    server.registerTool(
      "run",
      {
        description: `Start a ${app.product.name} task. Returns its task ID and status; poll status and result for the rest.`,
        inputSchema: z.object({ input: inputSchema, idempotency_key: z.string().min(1).max(200).optional(), wait_ms: z.number().int().min(0).max(30_000).default(10_000) }),
        outputSchema: OUTPUT_SCHEMAS.run,
      },
      async (args) => {
        const taskId = args.idempotency_key ? idempotentTaskId(caller, args.idempotency_key) : undefined;
        return respond("run", OUTPUT_SCHEMAS.run, taskId ?? null, async () => {
          if (taskId) {
            const existing = await findTask(db, app.id, workspaceId, taskId);
            if (existing) return { task_id: existing.id, status: existing.status };
          }
          const id = taskId ?? randomUUID();
          const running = app.runTask({ input: args.input ?? null, taskId: id, workspaceId, actingFor: actor, db, gateway: opts.gateway() });
          running.catch(() => undefined); // a run that outlives wait_ms keeps going; its result is saved on the task row
          let timer: ReturnType<typeof setTimeout> | undefined;
          const done = await Promise.race([running, new Promise<null>((r) => (timer = setTimeout(() => r(null), args.wait_ms)))]);
          clearTimeout(timer);
          return { task_id: id, status: done ? done.status : "running" };
        });
      },
    );

    server.registerTool(
      "status",
      { description: "Progress of a task: its status, the steps taken and any approvals waiting for a person.", inputSchema: z.object({ task_id: TaskId }), outputSchema: OUTPUT_SCHEMAS.status },
      async ({ task_id }) =>
        respond("status", OUTPUT_SCHEMAS.status, task_id, async () => {
          const t = await findTask(db, app.id, workspaceId, task_id);
          if (!t) throw notFound(task_id);
          const pending = await db.execute(sql`select id, action, summary from bones.approvals where task_id = ${task_id} and status = 'pending' order by created_at`);
          return {
            task_id,
            status: t.status,
            steps: t.result?.steps ?? t.state?.budget?.steps ?? 0,
            approvals_waiting: pending.map((p) => ({ id: String(p.id), action: String(p.action), summary: (p.summary as string | null) ?? null })),
          };
        }),
    );

    server.registerTool(
      "result",
      { description: "A task's artifacts and a final-state summary.", inputSchema: z.object({ task_id: TaskId }), outputSchema: OUTPUT_SCHEMAS.result },
      async ({ task_id }) =>
        respond("result", OUTPUT_SCHEMAS.result, task_id, async () => {
          const t = await findTask(db, app.id, workspaceId, task_id);
          if (!t) throw notFound(task_id);
          return { task_id, status: t.status, output: t.result?.output ?? null, refusal: t.result?.refusal ?? null, summary: summarize(t) };
        }),
    );

    server.registerTool(
      "feedback",
      {
        description: "Rate a result with 1 or -1, optionally with a note or a correction. Feedback feeds the eval datasets (OPS-07).",
        inputSchema: z.object({ task_id: TaskId, rating: z.union([z.literal(1), z.literal(-1)]), note: z.string().max(2_000).optional(), correction: z.unknown().optional() }),
        outputSchema: OUTPUT_SCHEMAS.feedback,
      },
      async ({ task_id, rating, note, correction }) =>
        respond("feedback", OUTPUT_SCHEMAS.feedback, task_id, async () => {
          const t = await findTask(db, app.id, workspaceId, task_id);
          if (!t) throw notFound(task_id);
          const id = randomUUID();
          await db.execute(sql`
            insert into bones.feedback (id, task_id, rating, note, caller, correction)
            values (${id}, ${task_id}, ${rating}, ${note ?? null}, ${caller}, ${correction === undefined ? null : JSON.stringify(redact(correction))}::jsonb)`);
          return { feedback_id: id, task_id };
        }),
    );

    for (const [name, tool] of Object.entries(tools)) {
      server.registerTool(name, { description: tool.description, inputSchema: tool.input, outputSchema: tool.output }, async (args: unknown) =>
        respond(name, tool.output, null, () => tool.run(args, { caller, workspaceId, db })),
      );
    }

    for (const skill of skills) {
      server.registerResource(skill.name, skill.uri, { mimeType: "text/markdown", description: skill.description }, async (uri) => ({
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: skill.text }],
      }));
    }
    return server;
  }

  return async function handle(req: Request): Promise<Response> {
    const keys = parseKeys(env);
    const caller = keys.length ? callerFor(req.headers.get("authorization"), keys) : undefined;
    if (!caller) return jsonRpcError(401, keys.length ? "unauthorized: send Authorization: Bearer <key>" : "unauthorized: no MCP key is configured (OSSUARY_MCP_KEY)", { "www-authenticate": "Bearer" });
    const db = await opts.db();
    const rate = await hitRateLimit(db, `${app.id}:${caller}`, limit, now());
    if (!rate.allowed) return jsonRpcError(429, `rate limit: ${limit} requests a minute`, { "retry-after": String(rate.retryAfterS) });
    const server = buildServer(caller, db);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(req);
    } finally {
      await server.close().catch(() => undefined);
    }
  };
}
