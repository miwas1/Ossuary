// applyAppMigrations (D-147): once per database, all or nothing, one instance at a time.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memDb } from "../harness/__tests__/helpers.ts";
import { applyAppMigrations } from "./app-schema.ts";
import type { DbHandle } from "./client.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

const tables = async (schema: string) => (await db.execute(sql`select table_name from information_schema.tables where table_schema = ${schema} order by table_name`)).map((r) => r.table_name);

describe("applyAppMigrations", () => {
  it("applies each migration once, also when two starts race", async () => {
    const migrations = [{ id: "0001_a", statements: ["create table appone.a (id text primary key)"] }];
    // Two handles over one database, as two instances would have: the memo is per handle.
    const other = { execute: db.execute, transaction: db.transaction };
    const [x, y] = await Promise.all([applyAppMigrations(db, "appone", migrations), applyAppMigrations(other, "appone", migrations)]);
    expect([...x, ...y]).toEqual(["0001_a"]);
    expect(await applyAppMigrations(db, "appone", migrations)).toEqual([]);
    expect(await tables("appone")).toEqual(["a"]);
  });

  it("applies nothing from a run that fails part-way, and applies it all on the next try", async () => {
    const broken = [
      { id: "0001_a", statements: ["create table apptwo.a (id text primary key)"] },
      { id: "0002_b", statements: ["create table apptwo.b (id text primary key)", "this is not sql"] },
    ];
    await expect(applyAppMigrations(db, "apptwo", broken)).rejects.toThrow();
    expect(await tables("apptwo")).toEqual([]);
    expect(await db.execute(sql`select id from bones.app_migrations where app_id = 'apptwo'`)).toEqual([]);
    const fixed = [broken[0]!, { id: "0002_b", statements: ["create table apptwo.b (id text primary key)"] }];
    expect(await applyAppMigrations(db, "apptwo", fixed)).toEqual(["0001_a", "0002_b"]);
    expect(await tables("apptwo")).toEqual(["a", "b"]);
  });
});
