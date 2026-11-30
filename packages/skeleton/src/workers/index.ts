// @ossuary/skeleton/workers: the Cloudflare Worker entry for an Ossuary app built with OpenNext (D-173).
// An app's worker.ts is one call:
//
//   import handler from "./.open-next/worker.js";
//   import files from "./.ossuary/files.ts";
//   export default createWorkerEntry({ handler, files });
//
// It registers the bundled files, sets DATABASE_URL from the Hyperdrive binding, wraps each request in the
// platform context (waitUntil and bindings), and turns the cron trigger into a POST to the app's jobs route,
// which drains queued jobs. This module imports nothing heavy: it is bundled into the Worker's entry.
import { registerBundledFiles, type BundledFile } from "../runtime/files.ts";
import { withPlatform } from "../runtime/platform.ts";

export type { BundledFile } from "../runtime/files.ts";

/** The part of a Worker's ExecutionContext the entry uses. */
export interface ExecutionContextLike {
  waitUntil(work: Promise<unknown>): void;
}

/** OpenNext's generated worker: a fetch handler. */
export interface FetchHandler {
  fetch(req: Request, env: never, ctx: never): Promise<Response> | Response;
}

export interface WorkerEntryOptions {
  handler: FetchHandler;
  files: Readonly<Record<string, BundledFile>>;
  /** The app's jobs route, which the cron trigger drains through (default /api/jobs). */
  jobsPath?: string;
  /** The Hyperdrive binding that supplies DATABASE_URL (default HYPERDRIVE). */
  hyperdrive?: string;
}

type Env = Record<string, unknown>;

export function createWorkerEntry(o: WorkerEntryOptions) {
  registerBundledFiles(o.files);
  const setup = (env: Env) => {
    const hd = env[o.hyperdrive ?? "HYPERDRIVE"] as { connectionString?: unknown } | undefined;
    if (typeof hd?.connectionString === "string") process.env.DATABASE_URL = hd.connectionString;
  };
  const call = (req: Request, env: Env, ctx: ExecutionContextLike) => Promise.resolve(o.handler.fetch(req, env as never, ctx as never));
  return {
    fetch(req: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
      setup(env);
      return withPlatform({ waitUntil: (work) => ctx.waitUntil(work), bindings: env }, () => call(req, env, ctx));
    },
    async scheduled(_event: unknown, env: Env, ctx: ExecutionContextLike): Promise<void> {
      setup(env);
      const req = new Request(`https://cron.invalid${o.jobsPath ?? "/api/jobs"}`, { method: "POST" });
      const res = await withPlatform({ waitUntil: (work) => ctx.waitUntil(work), bindings: env, trigger: "cron" }, () => call(req, env, ctx));
      if (!res.ok) console.warn(`[ossuary] cron: the jobs route answered ${res.status}`);
    },
  };
}
