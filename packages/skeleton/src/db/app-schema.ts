// App tables (D-147): an app keeps its own tables in its own Postgres schema, created by an ordered list of
// migrations it hands to applyAppMigrations. Each runs once per database and is recorded in
// bones.app_migrations, so a restart re-applies nothing. The skeleton's own migrations (drizzle) are untouched.
import { sql } from "drizzle-orm";
import type { DbHandle } from "./client.ts";

export interface AppMigration {
  /** Unique within the app and never reused: "0001_tables". */
  id: string;
  /** One statement each; PGlite and node-postgres both run a single statement per query. */
  statements: readonly string[];
}
const applied = new WeakMap<object, Set<string>>();

type Db = Pick<DbHandle, "execute"> & Partial<Pick<DbHandle, "transaction">>;

/**
 * Apply the migrations that this database hasn't seen. Returns the IDs it applied. Safe to call on every start.
 * Given a handle with `transaction` (every DbHandle), the whole run is one transaction under an advisory lock
 * on the app, so a failure part-way applies nothing and two instances starting at once take turns. A bare
 * `execute` gets the same steps without those guarantees.
 */
export async function applyAppMigrations(db: Db, appId: string, migrations: readonly AppMigration[]): Promise<string[]> {
  if (!/^[a-z][a-z0-9_]*$/.test(appId)) throw new Error(`applyAppMigrations: app schema "${appId}" must be lowercase letters, digits and _`);
  const memo = applied.get(db) ?? new Set<string>();
  applied.set(db, memo);
  if (migrations.every((m) => memo.has(`${appId}/${m.id}`))) return [];
  const run = async (tx: Pick<DbHandle, "execute">, locked: boolean) => {
    if (locked) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ossuary.app_migrations:${appId}`}))`);
    await tx.execute(sql`create table if not exists bones.app_migrations (app_id text not null, id text not null, applied_at timestamptz not null default now(), primary key (app_id, id))`);
    await tx.execute(sql.raw(`create schema if not exists ${appId}`));
    const done: string[] = [];
    for (const m of migrations) {
      const seen = await tx.execute(sql`select 1 as x from bones.app_migrations where app_id = ${appId} and id = ${m.id}`);
      if (seen.length > 0) continue;
      for (const statement of m.statements) await tx.execute(sql.raw(statement));
      await tx.execute(sql`insert into bones.app_migrations (app_id, id) values (${appId}, ${m.id}) on conflict do nothing`);
      done.push(m.id);
    }
    return done;
  };
  const done = db.transaction ? await db.transaction((tx) => run(tx, true)) : await run(db, false);
  // Remembered only once committed, so a failed run is tried again on the next call.
  for (const m of migrations) memo.add(`${appId}/${m.id}`);
  return done;
}
