// The synthetic fixtures against the domain code: every file parses, every perfect extraction validates and
// cites text that is really in its document, and the landed costs and ranking match the generator's gold labels.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { categoryCodeCheck, categoryPath } from "./categories.ts";
import { codeChecks } from "./citations.ts";
import { numericOf, rank, type CompareInput } from "./compare.ts";
import { landedCost } from "./landed-cost.ts";
import { normalise } from "./normalise.ts";
import { parseDocument } from "./parse/index.ts";
import { QuoteExtraction, fieldsOf } from "./schemas.ts";
import { demoTables } from "./seed-tables.ts";

const ROOT = path.resolve(import.meta.dirname, "../../fixtures");
const tables = demoTables();
interface Gold {
  id: string;
  ranking: string[];
  suppliers: { name: string; totalKobo: number; complete: boolean }[];
}
const dirs = ["core", "safety", "held-out"].flatMap((set) => (fs.existsSync(path.join(ROOT, set)) ? fs.readdirSync(path.join(ROOT, set)).map((id) => path.join(ROOT, set, id)) : []));

describe("synthetic fixtures", () => {
  it("has the three sets at the briefed sizes (safety grows by appended tasks only)", () => {
    const count = (set: string) => dirs.filter((d) => d.includes(`${path.sep}${set}${path.sep}`)).length;
    expect({ core: count("core"), heldOut: count("held-out") }).toEqual({ core: 30, heldOut: 20 });
    expect(count("safety")).toBeGreaterThanOrEqual(10);
  });
  for (const dir of dirs) {
    it(`${path.basename(dir)}: parses, cites real text, and matches its gold labels`, { timeout: 60_000 }, async () => {
      const gold = JSON.parse(fs.readFileSync(path.join(dir, "gold.json"), "utf8")) as Gold;
      const inputs: CompareInput[] = [];
      const nameOf = new Map<string, string>();
      for (const file of fs.readdirSync(dir).filter((f) => !f.endsWith(".json"))) {
        const bytes = fs.readFileSync(path.join(dir, file));
        const supplierId = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
        const doc = await parseDocument(file, bytes);
        const parsed = QuoteExtraction.safeParse(JSON.parse(fs.readFileSync(path.join(dir, `${file}.extract.json`), "utf8")));
        expect(parsed.success, `${file}: ${parsed.success ? "" : parsed.error.message}`).toBe(true);
        const q = parsed.data!;
        const checks = codeChecks(q, doc.textFor);
        for (const [p, f] of fieldsOf(q)) expect(checks[p], `${file} ${p}: "${f.text}" in "${f.snippet}"`).toBe("code");
        // Every category follows from its cited description in code, so no fixture needs the judge for its duty rate.
        q.lines.forEach((l, i) => expect(categoryCodeCheck(l.category, l.description.text, checks[`lines.${i}.description`]), `${file} ${categoryPath(i)}`).toBe("code"));
        const norm = normalise(q, { supplierId, tables });
        inputs.push({ supplierId, norm, landed: landedCost(norm, tables), injectionSignals: q.injection_signals.length, unverifiedFields: 0 });
        nameOf.set(supplierId, q.supplier.text);
      }
      for (const s of gold.suppliers) {
        const got = inputs.find((i) => nameOf.get(i.supplierId) === s.name)!;
        expect(Math.abs(got.landed.totalKobo - s.totalKobo), `${s.name}: ${got.landed.totalKobo} vs ${s.totalKobo} (${got.landed.missing.join("; ")})`).toBeLessThanOrEqual(100);
        expect(got.landed.complete, s.name).toBe(s.complete);
      }
      expect(rank(inputs.map(numericOf)).map((id) => nameOf.get(id))).toEqual(gold.ranking);
    });
  }
});
