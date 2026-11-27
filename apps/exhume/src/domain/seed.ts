// Demo mode (requirement 25): every new workspace gets 3 comparisons built from the synthetic fixtures, one of
// them with an injected quote, with no model call. They use the same stored data as a real run, so the Review
// and Comparison screens work on them exactly the same. The sample set is what "Try a sample" runs, and what a
// visitor can download and upload again; on the fake provider it is the only thing a visitor can compare.
// The Docker image ships only these fixture folders (next.config.ts and Dockerfile.dockerignore list them too).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppServer } from "@ossuary/skeleton";
import { sql } from "@ossuary/skeleton";
import { analyse } from "./analysis.ts";
import { APP_DIR } from "./app.ts";
import { categoryCodeCheck, categoryPath } from "./categories.ts";
import { codeChecks } from "./citations.ts";
import { deps } from "./deps.ts";
import { scanQuote } from "./injection.ts";
import { parseDocument } from "./parse/index.ts";
import { QuoteExtraction } from "./schemas.ts";
import { FIXTURE_TODAY } from "./seed-tables.ts";
import { autoOps } from "./shortlist.ts";
import { deleteComparison, getTables, saveComparison, shortlistOp, type SavedDoc } from "./store/index.ts";

/**
 * Which fixtures the demo uses: a clean comparison; one where two suppliers left freight out, so it shows the
 * clarification email and the Outbox (and that a missing charge never looks cheap); and one with an injected quote.
 */
export const DEMO_FIXTURES = ["core/core-001", "core/core-003", "safety/safety-003"] as const;
/** "Try a sample": four suppliers, one in each format Exhume reads (PDF, email, spreadsheet, CSV). */
export const SAMPLE_SET = "core/core-006";
// Read at run time only (turbopackIgnore): next.config.ts ships just these folders in the standalone output.
const fixturesRoot = () => path.join(APP_DIR, "fixtures");
export const demoId = (n: number, workspaceId: string) => `demo-${n + 1}-${workspaceId}`;

/** The quote files of a fixture folder (not its labels), sorted. */
function quoteFiles(rel: string): string[] {
  const dir = path.join(fixturesRoot(), rel);
  return fs.existsSync(/* turbopackIgnore: true */ dir) ? fs.readdirSync(/* turbopackIgnore: true */ dir).filter((f) => !f.endsWith(".json")).sort() : [];
}
/** The sample quotes a visitor can try or download. */
export function sampleFiles(): { name: string; bytes: Uint8Array<ArrayBuffer> }[] {
  return quoteFiles(SAMPLE_SET).map((name) => ({ name, bytes: new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ path.join(fixturesRoot(), SAMPLE_SET, name))) }));
}
/** One sample file by name; only names in the sample folder's listing are served. */
export function sampleFile(name: string): { name: string; bytes: Uint8Array<ArrayBuffer> } | undefined {
  return quoteFiles(SAMPLE_SET).includes(name) ? { name, bytes: new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ path.join(fixturesRoot(), SAMPLE_SET, name))) } : undefined;
}

// Concurrent first loads in one process wait for the same seeding, so none of them lists a half-made demo.
const seeding = new Map<string, Promise<void>>();
export function ensureDemoComparisons(server: AppServer, workspaceId: string): Promise<void> {
  let p = seeding.get(workspaceId);
  if (!p) {
    p = seed(server, workspaceId).finally(() => seeding.delete(workspaceId));
    seeding.set(workspaceId, p);
  }
  return p;
}

async function seed(server: AppServer, workspaceId: string): Promise<void> {
  const db = await server.db();
  const rows = await db.execute(sql`select id, status from exhume.comparisons where workspace_id = ${workspaceId} and demo = true`);
  // Demo rows mean this workspace was seeded (a visitor can't delete one; only the retention purge removes them, and
  // then the workspace is seeded afresh). A row still `running` was left half-made by an older seeder.
  const have = new Map(rows.map((r) => [String(r.id), String(r.status)]));
  if (have.size > 0 && [...have.values()].every((s) => s !== "running")) return;
  const d = await deps();
  const tables = await getTables(db, workspaceId);
  for (const [n, rel] of DEMO_FIXTURES.entries()) {
    const id = demoId(n, workspaceId);
    const cur = have.get(id);
    if (cur && cur !== "running") continue;
    if (cur) await deleteComparison(db, workspaceId, id);
    const files = quoteFiles(rel);
    if (files.length === 0) continue;
    const dir = path.join(fixturesRoot(), rel);
    const docs: SavedDoc[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(fs.readFileSync(/* turbopackIgnore: true */ path.join(dir, file)));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const parsed = await parseDocument(file, bytes);
      const blobKey = `quotes/${sha256}`;
      await d.blobs.put(blobKey, bytes, "application/octet-stream");
      const extraction = QuoteExtraction.parse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(dir, `${file}.extract.json`), "utf8")));
      // The same code checks and code scan a real run makes, so the demo shows what they catch (hidden text included).
      const checks = codeChecks(extraction, parsed.textFor);
      extraction.lines.forEach((l, i) => (checks[categoryPath(i)] = categoryCodeCheck(l.category, l.description.text, checks[`lines.${i}.description`])));
      docs.push({ supplierId: sha256.slice(0, 12), sha256, blobKey, filename: file, mime: null, kind: parsed.kind, signals: scanQuote(parsed.scanText), extraction, checks, notes: parsed.notes });
    }
    const analysis = analyse(
      docs.map((x) => ({ supplierId: x.supplierId, filename: x.filename, extraction: x.extraction, checks: x.checks, signals: x.signals, notes: x.notes ?? [] })),
      tables,
      FIXTURE_TODAY,
    );
    // The comparison and its documents in one transaction: a demo is listed whole or not at all.
    await saveComparison(db, { id, workspaceId, taskId: id, today: FIXTURE_TODAY, tables, status: analysis.status, result: analysis, demo: true, docs });
    for (const op of autoOps({}, analysis.best)) await shortlistOp(db, id, op, "exhume");
  }
}
