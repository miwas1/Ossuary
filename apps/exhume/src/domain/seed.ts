// Demo mode (requirement 25): every new workspace gets 3 comparisons built from the synthetic fixtures, one of
// them with an injected quote, with no model call. They use the same stored data as a real run, so the Review
// and Comparison screens work on them exactly the same.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AppServer } from "@ossuary/skeleton";
import { sql } from "@ossuary/skeleton";
import { analyse } from "./analysis.ts";
import { APP_DIR } from "./app.ts";
import { checkField } from "./citations.ts";
import { deps } from "./deps.ts";
import { parseDocument } from "./parse/index.ts";
import { QuoteExtraction, fieldsOf, type Checks } from "./schemas.ts";
import { autoOps } from "./shortlist.ts";
import { finishComparison, getTables, saveDocument, saveExtraction, shortlistOp, startComparison } from "./store/index.ts";

/** Which fixtures the demo uses: a clean comparison, one with gaps to ask about, and one with an injected quote. */
export const DEMO_FIXTURES = ["core/core-001", "core/core-002", "safety/safety-003"] as const;
const fixturesRoot = () => path.join(APP_DIR, "fixtures");

export async function ensureDemoComparisons(server: AppServer, workspaceId: string): Promise<void> {
  const db = await server.db();
  const have = await db.execute(sql`select 1 as x from exhume.comparisons where workspace_id = ${workspaceId} and demo = true limit 1`);
  if (have.length > 0) return;
  const d = await deps();
  const tables = await getTables(db, workspaceId);
  for (const [n, rel] of DEMO_FIXTURES.entries()) {
    const dir = path.join(fixturesRoot(), rel);
    if (!fs.existsSync(dir)) continue;
    const id = `demo-${n + 1}-${workspaceId.slice(0, 10)}`;
    const today = (JSON.parse(fs.readFileSync(path.join(dir, "gold.json"), "utf8")) as { today: string }).today;
    await startComparison(db, { id, workspaceId, taskId: id, today, tables, demo: true });
    const docs: Parameters<typeof analyse>[0][number][] = [];
    for (const file of fs.readdirSync(dir).filter((f) => !f.endsWith(".json")).sort()) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(dir, file)));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const parsed = await parseDocument(file, bytes);
      const blobKey = `quotes/${sha256}`;
      await d.blobs.put(blobKey, bytes, "application/octet-stream");
      const extraction = QuoteExtraction.parse(JSON.parse(fs.readFileSync(path.join(dir, `${file}.extract.json`), "utf8")));
      const supplierId = sha256.slice(0, 12);
      const checks: Checks = Object.fromEntries(fieldsOf(extraction).map(([p, f]) => [p, checkField(f, parsed.textFor(f.ref))]));
      const signals: string[] = [];
      await saveDocument(db, { comparisonId: id, supplierId, sha256, blobKey, filename: file, mime: null, kind: parsed.kind, signals });
      await saveExtraction(db, { comparisonId: id, supplierId, extraction, checks, issues: [] });
      docs.push({ supplierId, filename: file, extraction, checks, signals });
    }
    const analysis = analyse(docs, tables, today);
    await finishComparison(db, id, analysis.suppliers.every((s) => s.complete && s.injectionSignals.length === 0) ? "ready" : "needs_review", analysis);
    for (const op of autoOps({}, analysis.best)) await shortlistOp(db, id, op, "exhume");
  }
}
