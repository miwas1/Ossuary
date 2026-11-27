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

/** Apply the migrations that this database hasn't seen. Returns the IDs it applied. Safe to call on every start. */
export async function applyAppMigrations(db: Pick<DbHandle, "execute">, appId: string, migrations: readonly AppMigration[]): Promise<string[]> {
  if (!/^[a-z][a-z0-9_]*$/.test(appId)) throw new Error(`applyAppMigrations: app schema "${appId}" must be lowercase letters, digits and _`);
  const memo = applied.get(db) ?? new Set<string>();
  applied.set(db, memo);
  await db.execute(sql`create table if not exists bones.app_migrations (app_id text not null, id text not null, applied_at timestamptz not null default now(), primary key (app_id, id))`);
  await db.execute(sql.raw(`create schema if not exists ${appId}`));
  const done: string[] = [];
  for (const m of migrations) {
    const key = `${appId}/${m.id}`;
    if (memo.has(key)) continue;
    const seen = await db.execute(sql`select 1 as x from bones.app_migrations where app_id = ${appId} and id = ${m.id}`);
    if (seen.length === 0) {
      for (const statement of m.statements) await db.execute(sql.raw(statement));
      await db.execute(sql`insert into bones.app_migrations (app_id, id) values (${appId}, ${m.id}) on conflict do nothing`);
      done.push(m.id);
    }
    memo.add(key);
  }
  return done;
}
