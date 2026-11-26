// createAppServer: everything an app's Next.js routes need, so each route is one line (Requirement 21).
// One database per process (DATABASE_URL, or in-memory PGlite), migrated once; the gateway in the
// provider mode (D-88); and the MCP, health and dashboard handlers.
import { sql } from "drizzle-orm";
import type { ZodType } from "zod";
import { createDb, type DbHandle } from "./db/client.ts";
import { GatewayError } from "./errors.ts";
import { providerMode } from "./evals/cli.ts";
import { estimateCalibration, type Calibration } from "./gateway/calibration.ts";
import { fakeModelRegister } from "./gateway/fake.ts";
import { createGateway, type Gateway } from "./gateway/gateway.ts";
import type { Provider } from "./gateway/types.ts";
import type { AppDefinition } from "./harness/define-app.ts";
import type { Pattern } from "./harness/types.ts";
import { loadProduct } from "./manifest/load.ts";
import { createMcpHandler, type McpAppTool } from "./mcp/handler.ts";
import { dashboardData, type DashboardData } from "./trace/dashboard.ts";

export interface AppServerOptions {
  app(opts: { models?: unknown }): AppDefinition<Pattern>;
  fakeProvider?: () => Provider;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools?: Record<string, McpAppTool<any, any>>;
  /** The schema of the MCP `run` tool's input. */
  input?: ZodType;
  env?: NodeJS.ProcessEnv;
}

export interface AppServer {
  readonly mode: "fake" | "live";
  readonly app: AppDefinition<Pattern>;
  db(): Promise<DbHandle>;
  gateway(): Gateway;
  mcp(req: Request): Promise<Response>;
  health(): Promise<Response>;
  dashboard(): Promise<{ data: DashboardData; calibration: Calibration; mode: "fake" | "live" }>;
}

// Kept on globalThis so a Next.js reload in development reuses the open database.
const CACHE = Symbol.for("ossuary.appServer.db");
type Cache = Map<string, Promise<DbHandle>>;

export function createAppServer(o: AppServerOptions): AppServer {
  const env = o.env ?? process.env;
  const mode = providerMode(env);
  if (mode === "fake" && !o.fakeProvider) throw new GatewayError("provider=fake needs a fakeProvider in createAppServer (set a vendor key, or OSSUARY_PROVIDER=live)");
  const app = o.app(mode === "fake" ? { models: fakeModelRegister() } : {});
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
  const url = env.DATABASE_URL || "pglite://memory";
  const g = globalThis as unknown as Record<symbol, Cache | undefined>;
  const cache = (g[CACHE] ??= new Map());
  let gateway: Gateway | undefined;

  const db = async () => {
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
  const mcp = createMcpHandler(app, { db, gateway: getGateway, env, ...(o.tools ? { tools: o.tools } : {}), ...(o.input ? { input: o.input } : {}) });

  return {
    mode,
    app,
    db,
    gateway: getGateway,
    mcp,
    async health() {
      const body = { app: app.id, code: app.policy.code, provider: mode };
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
