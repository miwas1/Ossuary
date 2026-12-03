// createAppServer: everything an app's Next.js routes need, so each route is one line (Requirement 21).
// One database per process (DATABASE_URL, or in-memory PGlite), migrated once; the gateway in the
// provider mode (D-88); the MCP, health and dashboard handlers; and the web runtime with its worker
// (D-116, D-119): `handle` serves the task and approval routes, and the worker runs their jobs. On a
// Cloudflare Worker there is no process to keep a worker loop in, so jobs run in drains: one kept alive by
// the request's waitUntil, and one from the cron trigger through `jobs` (D-173).
import { sql } from "drizzle-orm";
import type { ZodType } from "zod";
import { createDb, type DbHandle } from "./db/client.ts";
import { GatewayError } from "./errors.ts";
import { estimateCalibration, type Calibration } from "./gateway/calibration.ts";
import { fakeModelRegister } from "./gateway/fake.ts";
import { createGateway, type Gateway } from "./gateway/gateway.ts";
import type { Provider } from "./gateway/types.ts";
import type { AppDefinition } from "./harness/define-app.ts";
import { runPlan } from "./harness/realtime.ts";
import type { Pattern } from "./harness/types.ts";
import { loadProduct } from "./manifest/load.ts";
import { createMcpHandler, type McpAppTool } from "./mcp/handler.ts";
import { createWorker, onEnqueued, type JobHandler, type Worker } from "./runtime/jobs.ts";
import { background, onWorkers, platform } from "./runtime/platform.ts";
import { createWebRuntime } from "./runtime/web.ts";
import { dashboardData, type DashboardData } from "./trace/dashboard.ts";

export interface AppServerOptions {
  app(opts: { models?: unknown }): AppDefinition<Pattern>;
  fakeProvider?: () => Provider;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools?: Record<string, McpAppTool<any, any>>;
  /** The schema of a task's input, for the MCP `run` tool and `POST /api/tasks`. */
  input?: ZodType;
  env?: NodeJS.ProcessEnv;
  /** Job handlers beside the built-in `run`. */
  jobs?: Record<string, JobHandler>;
  /** False leaves the worker to the caller (tests drive `worker().tick()` themselves). */
  autoStart?: boolean;
  /** Error classes whose own message a visitor may see on a failed task (the app's errors with text for people). */
  visibleErrors?: readonly string[];
}

export interface AppServer {
  readonly mode: "fake" | "live";
  readonly app: AppDefinition<Pattern>;
  db(): Promise<DbHandle>;
  gateway(): Gateway;
  mcp(req: Request): Promise<Response>;
  /** The web runtime: task, event, approval, undo and feedback routes, scoped to the visitor's workspace. */
  handle(req: Request): Promise<Response>;
  /** The visitor's workspace for a request (and the cookie to set when it is new), for an app's own routes; undefined when the server can't serve. */
  workspace(req: Request): { id: string; setCookie?: string } | undefined;
  /** Why the server can't serve (a setting the deployment needs is missing), for an app's own 503; undefined when it can. */
  unavailable(): string | undefined;
  /** The worker that runs this app's jobs; started by the first `handle` call. */
  worker(): Worker;
  /**
   * Make sure queued jobs run: start the worker loop on a long-lived server; on a Worker, drain fresh jobs
   * under the request's waitUntil (a retry waits for the cron run, which has longer). Call after enqueueing.
   */
  kick(): void;
  /** The jobs route (POST /api/jobs): drains due jobs for a Worker's cron trigger, and answers 404 to anything else. */
  jobs(req: Request): Promise<Response>;
  /** Stop the worker and wait for the job in hand. */
  close(): Promise<void>;
  health(): Promise<Response>;
  dashboard(): Promise<{ data: DashboardData; calibration: Calibration; mode: "fake" | "live" }>;
}

// Kept on globalThis so a Next.js reload in development reuses the open database, and so the worker of
// the code that was replaced is stopped before the new one starts.
const CACHE = Symbol.for("ossuary.appServer.db");
const WORKERS = Symbol.for("ossuary.appServer.workers");
type Cache = Map<string, Promise<DbHandle>>;

/** How long a request-time drain claims jobs: inside the roughly 30 seconds a Worker's waitUntil allows. */
export const REQUEST_DRAIN_MS = 25_000;
/** How long a request-time drain keeps looking after the queue empties, for a job its request is about to commit. */
export const REQUEST_DRAIN_IDLE_MS = 3_000;
/** How long a cron drain claims jobs: inside a scheduled run's 15 minutes, leaving room for the job in hand. */
export const CRON_DRAIN_MS = 10 * 60_000;

/**
 * The key that makes each vendor's adapter live. For Bedrock only its API key counts: AWS role credentials are
 * in every Lambda's environment, so they never switch an app to live; set OSSUARY_PROVIDER=live for them (D-183).
 */
const VENDOR_KEYS: Readonly<Record<string, string>> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", bedrock: "AWS_BEARER_TOKEN_BEDROCK" };

/**
 * live when a key is set for a vendor the app's `models.vendors` allowlist permits (any vendor when it has
 * none), fake otherwise; OSSUARY_PROVIDER=fake or live wins (D-88, D-140). A key the app may not use, such
 * as an OpenAI key in an env group shared with an Anthropic-only app, leaves it on the fake provider.
 */
export function appProviderMode(env: NodeJS.ProcessEnv, vendors?: readonly string[]): "fake" | "live" {
  if (env.OSSUARY_PROVIDER === "fake" || env.OSSUARY_PROVIDER === "live") return env.OSSUARY_PROVIDER;
  return Object.entries(VENDOR_KEYS).some(([vendor, name]) => env[name] && (!vendors || vendors.includes(vendor))) ? "live" : "fake";
}

export function createAppServer(o: AppServerOptions): AppServer {
  const env = o.env ?? process.env;
  const fakeModels = () => ({ models: fakeModelRegister() });
  let mode = appProviderMode(env);
  let probe: AppDefinition<Pattern> | undefined;
  if (mode === "live" && env.OSSUARY_PROVIDER !== "live") {
    // A vendor key is set: whether it counts depends on the app's allowlist, which product.yaml holds.
    probe = o.app(fakeModels());
    mode = appProviderMode(env, probe.product.models?.vendors);
  }
  if (mode === "fake" && !o.fakeProvider) {
    throw new GatewayError("provider=fake needs a fakeProvider in createAppServer (set a key for a vendor the app's models.vendors allows, or OSSUARY_PROVIDER=live)");
  }
  const app = mode === "fake" ? (probe ?? o.app(fakeModels())) : o.app({});
  // Calibration is about the real register, whichever mode serves requests; an app outside the repo
  // (a test fixture) has none to read, so it reports on the register it runs on.
  const realModels = () => {
    if (mode === "live") return app.models;
    try {
      return loadProduct(app.dir).models;
    } catch {
      return app.models;
    }
  };
// Read when the database is first opened, not when the module loads: a Worker's entry sets DATABASE_URL
  // from its Hyperdrive binding before the first request reaches the app (D-173).
  const dbUrl = () => env.DATABASE_URL || "pglite://memory";
  const g = globalThis as unknown as Record<symbol, Cache | undefined>;
  const cache = (g[CACHE] ??= new Map());
  let gateway: Gateway | undefined;

  const db = async () => {
    const url = dbUrl();
    let p = cache.get(`${app.id}|${url}`);
    if (!p) {
      p = createDb(url).then(async (h) => {
        await h.migrate();
        return h;
      });
      p.catch(() => cache.delete(`${app.id}|${url}`));
      cache.set(`${app.id}|${url}`, p);
    }
    const h = await p;
    gateway ??= mode === "fake" ? createGateway({ models: app.models, db: h, providers: [o.fakeProvider!()], vendorAdapters: false, env }) : createGateway({ models: app.models, db: h, env });
    return h;
  };
  const getGateway = () => {
    if (!gateway) throw new GatewayError("the gateway is created with the database; call db() first");
    return gateway;
  };
  const mcpHandler = createMcpHandler(app, { db, gateway: getGateway, env, ...(o.tools ? { tools: o.tools } : {}), ...(o.input ? { input: o.input } : {}) });

  const worker = createWorker({
    db,
    appId: app.id,
    handlers: {
      // A run that ends `waiting` is done as a job: the approval's decision queues the next one.
      run: async (job) => {
        if (job.taskId) await app.runTask({ taskId: job.taskId, db: await db(), gateway: getGateway() });
      },
      // A realtime-split session's slow layer: the next move, saved for the next turn (HAR-09).
      plan: async (job) => {
        if (job.taskId) await runPlan(app, { taskId: job.taskId, turn: Number((job.payload as { turn?: unknown }).turn ?? 0) || undefined, db: await db(), gateway: getGateway() });
      },
      ...o.jobs,
    },
    onError: (kind, errorClass) => console.warn(`[ossuary] ${app.id}: job ${kind} failed (${errorClass})`),
  });
  const workers = ((globalThis as unknown as Record<symbol, Map<string, Worker> | undefined>)[WORKERS] ??= new Map());
  let started: Promise<void> | undefined;
  const startWorker = () =>
    // A Worker has no process to keep a polling loop in; its jobs run in drains (`kick`, `jobs`).
    onWorkers()
      ? Promise.resolve()
      : (started ??= (async () => {
          const key = `${app.id}|${dbUrl()}`;
          await workers.get(key)?.stop();
          workers.set(key, worker);
          worker.start();
        })());
  // One request-time drain at a time per isolate; one older than its window has been cut off by the platform.
  let drainingSince = 0;
  const kick = () => {
    if (!onWorkers()) {
      void startWorker();
      return;
    }
    const now = Date.now();
    if (now - drainingSince < REQUEST_DRAIN_MS) return;
    drainingSince = now;
    const run = worker.drain({ maxMs: REQUEST_DRAIN_MS, freshOnly: true, idleMs: REQUEST_DRAIN_IDLE_MS }).finally(() => {
      drainingSince = 0;
    });
    if (!background(run)) run.catch(() => undefined);
  };
  // On a Worker, a job queued anywhere in a request (a route, a turn's planner) starts a drain from that request.
  if (onWorkers() && o.autoStart !== false) onEnqueued(app.id, kick);
  const web = createWebRuntime({ app, db, gateway: getGateway, mode, env, ...(o.input ? { input: o.input } : {}), ...(o.visibleErrors ? { visibleErrors: o.visibleErrors } : {}) });
  // MCP refuses for the same missing settings as the web routes: a run would spend or store the same way.
  const mcp = async (req: Request) => {
    const problem = web.unavailable();
    return problem ? Response.json({ jsonrpc: "2.0", error: { code: -32001, message: problem }, id: null }, { status: 503 }) : mcpHandler(req);
  };

  return {
    mode,
    app,
    db,
    gateway: getGateway,
    mcp,
    async handle(req) {
      if (o.autoStart !== false) await startWorker();
      const res = await web(req);
      if (o.autoStart !== false && onWorkers()) kick();
      return res;
    },
    workspace: (req) => web.workspace(req),
    unavailable: () => web.unavailable(),
    worker: () => worker,
    kick,
    async jobs(req) {
      // Only the Worker's own scheduled handler sets trigger "cron"; a visitor's request can't (platform.ts).
      if (req.method !== "POST" || platform()?.trigger !== "cron") return new Response("Not Found", { status: 404 });
      const ran = await worker.drain({ maxMs: CRON_DRAIN_MS });
      return Response.json({ ran });
    },
    async close() {
      await started;
      await worker.stop();
    },
    async health() {
      const body = { app: app.id, code: app.policy.code, provider: mode };
      // Up but unable to serve is not healthy: the host's probe should see it (D-120, D-121).
      const problem = web.unavailable();
      if (problem) return Response.json({ status: "error", ...body, problem }, { status: 503 });
      try {
        const h = await db();
        await h.execute(sql`select 1`);
        return Response.json({ status: "ok", ...body, db: h.driver }, { status: 200 });
      } catch {
        return Response.json({ status: "error", ...body, db: "unreachable" }, { status: 503 });
      }
    },
    async dashboard() {
      return { data: await dashboardData(await db(), app.id), calibration: estimateCalibration(realModels()), mode };
    },
  };
}
