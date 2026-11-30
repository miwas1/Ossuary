// createDb(url): one Drizzle database over PGlite (tests, evals, no server) or node-postgres
// (WSL PostgreSQL locally, Render or Hyperdrive in production). D-35, D-37, D-173.
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { files } from "../runtime/files.ts";
import { onWorkers } from "../runtime/platform.ts";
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

interface MigrationMeta {
  sql: string[];
  bps: boolean;
  folderMillis: number;
  hash: string;
}
interface Journal {
  entries: { tag: string; when: number; breakpoints: boolean }[];
}

/**
 * Drizzle's own reader (drizzle-orm/migrator), the same journal, split and hash, but through `files`, so a
 * Worker reads the bundled migrations. A different hash would make Drizzle apply a migration twice.
 */
export function readMigrations(folder: string = MIGRATIONS_FOLDER): MigrationMeta[] {
  const journalPath = `${folder}/meta/_journal.json`;
  if (!files.existsSync(journalPath)) throw new Error("Can't find meta/_journal.json file");
  const journal = JSON.parse(files.readFileSync(journalPath).toString()) as Journal;
  return journal.entries.map((entry) => {
    const file = `${folder}/${entry.tag}.sql`;
    let query: string;
    try {
      query = files.readFileSync(file).toString();
    } catch {
      throw new Error(`No file ${file} found in ${folder} folder`);
    }
    return { sql: query.split("--> statement-breakpoint"), bps: entry.breakpoints, folderMillis: entry.when, hash: createHash("sha256").update(query).digest("hex") };
  });
}

/** Apply pending migrations the way drizzle's migrate() does, from `readMigrations`. */
async function applyMigrations(db: Db): Promise<void> {
  const d = db as unknown as { dialect: { migrate(m: MigrationMeta[], session: unknown, config: { migrationsFolder: string }): Promise<void> }; session: unknown };
  await d.dialect.migrate(readMigrations(), d.session, { migrationsFolder: MIGRATIONS_FOLDER });
}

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
    const [{ PGlite }, { drizzle }] = await Promise.all([import("@electric-sql/pglite"), import("drizzle-orm/pglite")]);
    const client = target === "memory" || target === "" ? new PGlite() : new PGlite(path.resolve(target));
    const db = drizzle(client, { schema });
    return {
      db,
      driver: "pglite",
      migrate: () => applyMigrations(db),
      execute: async (query) => rowsOf(await db.execute(query)),
      transaction: (fn) => db.transaction((tx) => fn({ execute: async (query) => rowsOf(await tx.execute(query)) })),
      close: () => client.close(),
    };
  }

  if (scheme === "postgres" || scheme === "postgresql") {
    const [pg, { drizzle }] = await Promise.all([import("pg"), import("drizzle-orm/node-postgres")]);
    if (onWorkers()) {
      // A Worker can't use a connection opened for another request, so each operation opens its own client
      // and closes it; Hyperdrive keeps the pool to the database, which makes that cheap (D-173).
      const once = async <T>(fn: (db: NodePgDatabase<Schema>) => Promise<T>): Promise<T> => {
        const client = new pg.default.Client({ connectionString: url });
        // Closing the socket ends pg-cloudflare's pending read with an error that pg re-emits on the client after
        // end(); unheard, it surfaces as an unhandled rejection. A failure during a query still rejects that query.
        client.on("error", () => undefined);
        await client.connect();
        try {
          return await fn(drizzle(client, { schema }));
        } finally {
          await client.end().catch(() => undefined);
        }
      };
      return {
        get db(): Db {
          throw new Error("createDb: on Workers each operation opens its own connection; use execute or transaction");
        },
        driver: "postgres",
        migrate: () => once((db) => applyMigrations(db)),
        execute: (query) => once(async (db) => rowsOf(await db.execute(query))),
        transaction: (fn) => once((db) => db.transaction((tx) => fn({ execute: async (query) => rowsOf(await tx.execute(query)) }))),
        close: async () => undefined,
      };
    }
    const pool = new pg.default.Pool({ connectionString: url, max: 4 });
    // An idle client that fails (a database restart, a dropped connection) is emitted here; with no
    // listener it would be an uncaught exception that ends the process. The pool drops that client and
    // opens a new one on the next query. Only the class is logged: the message can name the host.
    pool.on("error", (err) => console.warn(`[ossuary] db: an idle connection failed (${errorClass(err)}); the pool will reconnect`));
    const db = drizzle(pool, { schema });
    return {
      db,
      driver: "postgres",
      migrate: () => applyMigrations(db),
      execute: async (query) => rowsOf(await db.execute(query)),
      transaction: (fn) => db.transaction((tx) => fn({ execute: async (query) => rowsOf(await tx.execute(query)) })),
      close: () => pool.end(),
    };
  }

  throw new Error(`createDb: unsupported URL scheme "${scheme ?? ""}"; use ${ACCEPTED_URLS}`);
}
