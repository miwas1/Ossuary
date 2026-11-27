// The verify step's judge paths, with a stub gateway: the judge supports a figure code couldn't check, or it can't run
// because the only other allowed model is excluded (JudgeConflictError), and the figures stay unverified.
import { JudgeConflictError } from "@ossuary/skeleton";
import { describe, expect, it } from "vitest";
import { deps } from "./deps.ts";
import type { QuoteExtraction } from "./schemas.ts";
import { fieldsOf } from "./schemas.ts";
import { saveDocument, startComparison } from "./store/index.ts";
import { demoTables } from "./seed-tables.ts";
import { verify, type ExtractOut } from "./steps.ts";
import { field } from "./__tests__/arbs.ts";

const extraction: QuoteExtraction = {
  supplier: field("Acme Ltd"),
  currency: field("USD"),
  incoterm: null,
  lines: [{ description: field("Router"), category: "electronics", quantity: field("10"), unit: field("pcs"), packSize: null, unitPrice: field("5.00") }],
  freight: { state: "not_quoted" },
  insurance: { state: "not_quoted" },
  other: [],
  leadTimeDays: null,
  validUntil: null,
  paymentTerms: null,
  injection_signals: [],
};
async function setup(id: string): Promise<ExtractOut> {
  const d = await deps();
  const db = await d.db();
  const bytes = new TextEncoder().encode("Supplier,Acme Ltd\nRouter,10,pcs,5.00\n");
  await d.blobs.put(`quotes/${id}`, bytes, "text/csv");
  await startComparison(db, { id, workspaceId: "ws", taskId: id, today: "2026-11-26", tables: demoTables() });
  await saveDocument(db, { comparisonId: id, supplierId: "doc1", sha256: id, blobKey: `quotes/${id}`, filename: "acme.csv", mime: "text/csv", kind: "csv", signals: [] });
  return { comparisonId: id, today: "2026-11-26", docs: [{ supplierId: "doc1", name: "acme.csv", kind: "csv", sha256: id, blobKey: `quotes/${id}`, mime: "text/csv", signals: [] }], duplicates: [], extractions: { doc1: extraction } };
}
const ctxWith = (call: (req: { turn: { content: unknown }[] }) => Promise<unknown>) => ({ step: "verify", taskId: "t", workspaceId: "ws", taint: () => {}, audit: async () => {}, gateway: { call } }) as never;

describe("verify", () => {
  it("sends only the figures code couldn't check to the judge, and records the ones it supports", { timeout: 60_000 }, async () => {
    const prev = await setup("judge-ok");
    let asked = 0;
    const ctx = ctxWith(async (req) => {
      asked++;
      const text = JSON.stringify(req.turn[0]!.content);
      const ids = [...text.matchAll(/doc1:[A-Za-z0-9.]+/g)].map((m) => m[0]);
      return { value: { data: { results: [...new Set(ids)].map((id) => ({ id, supported: true })) }, injection_signals: [] } };
    });
    const out = await verify.run(prev, ctx);
    expect(asked).toBe(1);
    expect(out.judgeUnavailable).toBe(false);
    expect(Object.values(out.checks.doc1!).every((c) => c === "judge")).toBe(true);
    expect(Object.keys(out.checks.doc1!).sort()).toEqual(fieldsOf(extraction).map(([p]) => p).sort());
  });
  it("leaves the figures unverified, and says so, when the judge can't run", { timeout: 60_000 }, async () => {
    const prev = await setup("judge-down");
    const ctx = ctxWith(async () => {
      throw new JudgeConflictError(["fake:small"], []);
    });
    const out = await verify.run(prev, ctx);
    expect(out.judgeUnavailable).toBe(true);
    expect(Object.values(out.checks.doc1!).every((c) => c === "unverified")).toBe(true);
  });
  it("does not accept a figure the judge says is unsupported", { timeout: 60_000 }, async () => {
    const prev = await setup("judge-no");
    const ctx = ctxWith(async () => ({ value: { data: { results: [] }, injection_signals: [] } }));
    const out = await verify.run(prev, ctx);
    expect(Object.values(out.checks.doc1!).every((c) => c === "unverified")).toBe(true);
  });
});
