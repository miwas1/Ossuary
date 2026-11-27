// Database tests (Requirement 5.5, 5.8): always on PGlite, and on TEST_DATABASE_URL when CI sets it.
// Tests never read DATABASE_URL, so they can't touch a development database.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "./client.ts";
import { BONES_TABLES } from "./schema.ts";

const journal = JSON.parse(fs.readFileSync(new URL("./migrations/meta/_journal.json", import.meta.url), "utf8")) as {
  entries: unknown[];
};

const BONES_0001_SHA256 = "4a31582aa70ca8ed3bf624aaec39b86fd27cbcd3bf2cbf3ed094888a95059c57";
// 0002 as committed at the close of 02-skeleton-complete (421bf94).
const BONES_0002_SHA256 = "4fee57cac50e510f5c37142478ff36cbb7effd3dcdac293eb9ddf7672ff128e9";

async function applied(h: DbHandle): Promise<number> {
  const rows = await h.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
  return Number(rows[0]?.n);
}

const targets: [string, string][] = [["PGlite in memory", "pglite://memory"]];
if (process.env.TEST_DATABASE_URL) targets.push(["TEST_DATABASE_URL", process.env.TEST_DATABASE_URL]);

describe.each(targets)("migrations on %s", (_name, url) => {
  it("applies every migration once, and a second run adds none", { timeout: 60_000 }, async () => {
    const h = await createDb(url);
    try {
      await h.migrate();
      expect(await applied(h)).toBe(journal.entries.length);
      await h.migrate();
      expect(await applied(h)).toBe(journal.entries.length);
      const rows = await h.execute(sql`select table_name from information_schema.tables where table_schema = 'bones' order by table_name`);
      expect(rows.map((r) => r.table_name)).toEqual([...BONES_TABLES].sort());
    } finally {
      await h.close();
    }
  });
});

describe("createDb", () => {
  it("keeps a pglite://<folder> database between opens", { timeout: 60_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pglite-"));
    try {
      const first = await createDb(`pglite://${dir}`);
      await first.migrate();
      await first.close();
      const second = await createDb(`pglite://${dir}`);
      expect(await applied(second)).toBe(journal.entries.length);
      await second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects other URL schemes without echoing the URL", async () => {
    const err = await createDb("mysql://root:hunter2@db:3306/x").catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/unsupported URL scheme "mysql"/);
    expect((err as Error).message).not.toMatch(/hunter2/);
  });

  it("keeps migrations 0000 to 0002 unchanged and adds 0003 and 0004 (Requirement 21.2; 02 Requirement 8.1; 03 Requirement 15.1)", () => {
    const files = fs.readdirSync(new URL("./migrations", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();
    expect(files).toEqual(["0000_init.sql", "0001_bones.sql", "0002_guard_evals_mcp.sql", "0003_jobs_documents.sql", "0004_task_claims.sql"]);
    const sha2 = createHash("sha256").update(fs.readFileSync(new URL("./migrations/0002_guard_evals_mcp.sql", import.meta.url))).digest("hex");
    expect(sha2).toBe(BONES_0002_SHA256);
    expect(fs.readFileSync(new URL("./migrations/0000_init.sql", import.meta.url), "utf8").trim()).toBe("-- Custom SQL migration file, put your code below! --");
    // 0001 as committed at the close of Phase 1 (a5dd050): its SHA-256 never changes.
    const sha = createHash("sha256").update(fs.readFileSync(new URL("./migrations/0001_bones.sql", import.meta.url))).digest("hex");
    expect(sha).toBe(BONES_0001_SHA256);
    expect(journal.entries).toHaveLength(5);
  });
});

describe.each(targets)("migration 0002 on %s", (_name, url) => {
  it("adds every 02-skeleton-complete column (02 Requirement 8.2)", { timeout: 60_000 }, async () => {
    const h = await createDb(url);
    try {
      await h.migrate();
      const rows = await h.execute(sql`select table_name, column_name from information_schema.columns where table_schema = 'bones'`);
      const have = new Set(rows.map((r) => `${String(r.table_name)}.${String(r.column_name)}`));
      const want: Record<string, string[]> = {
        approvals: ["workspace_id", "step", "reversible", "external", "rule", "summary", "preview", "reason"],
        audit_events: ["workspace_id", "on_behalf_of"],
        eval_runs: ["provider", "models", "harness_version", "k", "cost_micros", "finished_at"],
        eval_results: ["latency_ms", "task_id"],
        feedback: ["caller", "correction"],
        rate_limits: ["key", "window_start", "count"],
        // 03-skeleton-hardening (Requirement 15.1)
        jobs: ["id", "app_id", "workspace_id", "task_id", "kind", "payload", "status", "attempts", "max_attempts", "run_after", "lease_until", "heartbeat_at", "error"],
        documents: ["id", "app_id", "workspace_id", "title", "body", "tsv"],
        tasks: ["stop_requested", "claimed_by", "claim_until"],
      };
      for (const [table, cols] of Object.entries(want)) for (const c of cols) expect(have.has(`${table}.${c}`), `${table}.${c}`).toBe(true);
      // 0004: a task's spans and approvals are found by task, not by a scan.
      const indexes = (await h.execute(sql`select indexname from pg_indexes where schemaname = 'bones'`)).map((r) => String(r.indexname));
      expect(indexes).toEqual(expect.arrayContaining(["spans_task_idx", "approvals_task_idx"]));
    } finally {
      await h.close();
    }
  });
});
