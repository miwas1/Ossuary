// createDb(url): one Drizzle database over PGlite (tests, evals, no server) or node-postgres
// (WSL PostgreSQL locally, Render in production). D-35, D-37. Internal until Phase 1 exports it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "./schema.ts";

export type Schema = typeof schema;
export type Db = PgliteDatabase<Schema> | NodePgDatabase<Schema>;

export interface DbHandle {
  db: Db;
  driver: "pglite" | "postgres";
  /** Apply every pending migration in ./migrations. */
  migrate(): Promise<void>;
  /** Run a query and return its rows. */
  execute(query: SQL): Promise<Record<string, unknown>[]>;
  /** Run `fn` in one transaction: every query it makes through `tx` commits together, or none does. */
  transaction<T>(fn: (tx: Pick<DbHandle, "execute">) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

type Rows = { rows: unknown[] };
const rowsOf = (r: Rows) => r.rows as Record<string, unknown>[];

// A path join, not new URL(<literal>, import.meta.url), which Next.js bundlers would treat as an asset.
const MIGRATIONS_FOLDER = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

const errorClass = (err: unknown) => {
  const code = (err as { code?: unknown } | null)?.code;
  return `${err instanceof Error ? err.name : "Error"}${typeof code === "string" && /^[A-Z0-9_]{1,16}$/i.test(code) ? ` ${code}` : ""}`;
};

export const ACCEPTED_URLS = "pglite://memory, pglite://<folder> or postgres://";

/** Open a database. The URL is never echoed in errors, because it can hold a password. */
export async function createDb(url: string): Promise<DbHandle> {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();

  if (scheme === "pglite") {
    const target = url.slice("pglite://".length);
    const [{ PGlite }, { drizzle }, { migrate }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("drizzle-orm/pglite"),
      import("drizzle-orm/pglite/migrator"),
    ]);
    const client = target === "memory" || target === "" ? new PGlite() : new PGlite(path.resolve(target));
    const db = drizzle(client, { schema });
    return {
      db,
      driver: "pglite",
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
      execute: async (query) => rowsOf(await db.execute(query)),
      transaction: (fn) => db.transaction((tx) => fn({ execute: async (query) => rowsOf(await tx.execute(query)) })),
      close: () => client.close(),
    };
  }

  if (scheme === "postgres" || scheme === "postgresql") {
    const [pg, { drizzle }, { migrate }] = await Promise.all([
      import("pg"),
      import("drizzle-orm/node-postgres"),
      import("drizzle-orm/node-postgres/migrator"),
    ]);
    const pool = new pg.default.Pool({ connectionString: url, max: 4 });
    // An idle client that fails (a database restart, a dropped connection) is emitted here; with no
    // listener it would be an uncaught exception that ends the process. The pool drops that client and
    // opens a new one on the next query. Only the class is logged: the message can name the host.
    pool.on("error", (err) => console.warn(`[ossuary] db: an idle connection failed (${errorClass(err)}); the pool will reconnect`));
    const db = drizzle(pool, { schema });
    return {
      db,
      driver: "postgres",
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
      execute: async (query) => rowsOf(await db.execute(query)),
      transaction: (fn) => db.transaction((tx) => fn({ execute: async (query) => rowsOf(await tx.execute(query)) })),
      close: () => pool.end(),
    };
  }

  throw new Error(`createDb: unsupported URL scheme "${scheme ?? ""}"; use ${ACCEPTED_URLS}`);
}
