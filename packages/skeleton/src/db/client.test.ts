// createDb: the pool's error listener and transactions (Requirement 5; review fixes).
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createDb } from "./client.ts";

describe("createDb", () => {
  it("survives an idle Postgres connection failing, and logs only its class", async () => {
    // No connection is opened: the pool connects on its first query, and this test makes none.
    const h = await createDb("postgres://nobody:not-a-password@127.0.0.1:9/none");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const pool = (h.db as unknown as { $client: { emit(event: string, err: Error): boolean } }).$client;
      const err = Object.assign(new Error("terminating connection due to administrator command at 127.0.0.1"), { code: "57P01" });
      expect(() => pool.emit("error", err)).not.toThrow();
      expect(warn).toHaveBeenCalledWith("[ossuary] db: an idle connection failed (Error 57P01); the pool will reconnect");
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/127\.0\.0\.1|administrator/);
    } finally {
      warn.mockRestore();
      await h.close();
    }
  });

  it("commits a transaction's queries together, or none of them", { timeout: 60_000 }, async () => {
    const h = await createDb("pglite://memory");
    try {
      await h.execute(sql`create table t (n int)`);
      await h.transaction(async (tx) => {
        await tx.execute(sql`insert into t values (1)`);
        await tx.execute(sql`insert into t values (2)`);
      });
      await expect(
        h.transaction(async (tx) => {
          await tx.execute(sql`insert into t values (3)`);
          throw new Error("part-way");
        }),
      ).rejects.toThrow("part-way");
      expect((await h.execute(sql`select n from t order by n`)).map((r) => r.n)).toEqual([1, 2]);
    } finally {
      await h.close();
    }
  });
});
