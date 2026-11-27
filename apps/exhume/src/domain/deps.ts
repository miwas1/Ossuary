// What the steps need from outside: a database, a blob store and (for evals and tests) a fixtures folder.
// The server binds its own; a run with nothing bound (the eval runner, a unit test) gets an in-memory database
// and a temporary blob folder. Steps never read process.env or open files for themselves.
import os from "node:os";
import path from "node:path";
import { createBlobStore, createDb, localBlobStore, type BlobStore, type DbHandle } from "@ossuary/skeleton";
import { ensureSchema } from "./store/index.ts";

export interface Deps {
  db(): Promise<Pick<DbHandle, "execute">>;
  blobs: BlobStore;
  /** Fixture files an input may name instead of uploading bytes. Unset in production, so fixture references are refused. */
  fixturesDir?: string | undefined;
}
let bound: Deps | undefined;
let fallback: Promise<Deps> | undefined;
const ready = new WeakSet<object>();

export function bindDeps(d: Deps): void {
  bound = d;
}
export function fixturesFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.EXHUME_FIXTURES_DIR ? path.resolve(env.EXHUME_FIXTURES_DIR) : undefined;
}
export async function deps(): Promise<Deps> {
  const d = bound ?? (await (fallback ??= (async () => {
    const handle = await createDb("pglite://memory");
    await handle.migrate();
    return { db: async () => handle, blobs: localBlobStore(path.join(os.tmpdir(), `exhume-blobs-${process.pid}`)), fixturesDir: fixturesFromEnv() } satisfies Deps;
  })()));
  const db = await d.db();
  if (!ready.has(db)) {
    await ensureSchema(db);
    ready.add(db);
  }
  return d;
}
export const blobsFromEnv = (env: NodeJS.ProcessEnv = process.env): BlobStore => createBlobStore(env);
