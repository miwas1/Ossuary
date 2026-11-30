// Where the app is running (D-173). A long-lived Node server needs nothing from here. A Cloudflare Worker's
// entry wraps each request and each cron run in `withPlatform`, which gives the skeleton the request's
// `waitUntil` (work that may continue after the response) and the Worker's bindings (R2, Images), and says
// whether a cron trigger started it. Nothing in a request can set or forge it: only the entry runs it.
import { AsyncLocalStorage } from "node:async_hooks";

export interface PlatformContext {
  /** Keep the isolate alive for `work` after the response is sent (Workers allow about 30 seconds). */
  waitUntil?(work: Promise<unknown>): void;
  /** The Worker's bindings, such as an R2 bucket or the Images binding. */
  bindings?: Readonly<Record<string, unknown>>;
  /** Set by the entry's scheduled handler, so the jobs route serves cron runs and nothing else. */
  trigger?: "cron";
}

// On globalThis, so the entry's copy of this module and the server's share one store.
const KEY = Symbol.for("ossuary.platform");

function store(): AsyncLocalStorage<PlatformContext> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<PlatformContext> | undefined>;
  return (g[KEY] ??= new AsyncLocalStorage<PlatformContext>());
}

/** Run `fn` with a platform context; every call it makes, awaited or not, sees it. */
export function withPlatform<T>(ctx: PlatformContext, fn: () => T): T {
  return store().run(ctx, fn);
}

export function platform(): PlatformContext | undefined {
  return store().getStore();
}

/** True inside the Cloudflare Workers runtime. */
export function onWorkers(): boolean {
  return typeof navigator !== "undefined" && (navigator as { userAgent?: string }).userAgent === "Cloudflare-Workers";
}

/** A binding of the running Worker, or undefined outside one. */
export function binding<T>(name: string): T | undefined {
  return platform()?.bindings?.[name] as T | undefined;
}

/**
 * Hand `work` to the platform to finish after the response. True when it was handed over; false when there is
 * no platform to take it (Node, a test), and the caller's own loop or await covers it.
 */
export function background(work: Promise<unknown>): boolean {
  const waitUntil = platform()?.waitUntil;
  if (!waitUntil) return false;
  waitUntil(work.catch((err: unknown) => console.warn(`[ossuary] background work failed (${err instanceof Error ? err.name : "Error"})`)));
  return true;
}
