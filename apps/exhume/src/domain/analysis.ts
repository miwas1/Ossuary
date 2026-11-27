// analyse (code): the extractions of one comparison to its result: normalise, landed cost, rank, flags, the cited
// view, and the best supplier per item. Pure and JSON-safe, so a step can save it and a person's edit can
// recompute it. No I/O.
import { buildComparisonView, type ComparisonView } from "./citations.ts";
import { bestPerItem, flagsFor, numericOf, rank, type CompareInput, type Flag } from "./compare.ts";
import { askableMissing } from "./clarify.ts";
import { landedCost } from "./landed-cost.ts";
import { normalise } from "./normalise.ts";
import type { Checks, QuoteExtraction, Tables } from "./schemas.ts";

export interface AnalysisDoc {
  supplierId: string;
  filename: string;
  extraction: QuoteExtraction;
  checks: Checks;
  /** Signals from the ingest scan (the extractor's own are in the extraction). */
  signals: readonly string[];
}
export interface SupplierSummary {
  supplierId: string;
  supplier: string;
  filename: string;
  totalKobo: number;
  goodsKobo: number;
  complete: boolean;
  missing: string[];
  injectionSignals: string[];
  unverified: string[];
  askable: string[];
}
export interface Analysis {
  today: string;
  ranking: { supplierId: string; supplier: string; totalKobo: number; complete: boolean }[];
  suppliers: SupplierSummary[];
  flags: Flag[];
  view: ComparisonView;
  best: Record<string, string>;
  injectionSuppliers: string[];
  askSuppliers: string[];
}

export function analyse(docs: readonly AnalysisDoc[], tables: Tables, today: string): Analysis {
  const items = docs.map((d) => {
    const norm = normalise(d.extraction, { supplierId: d.supplierId, tables });
    const landed = landedCost(norm, tables);
    const signals = [...new Set([...d.extraction.injection_signals, ...d.signals])];
    const unverified = Object.entries(d.checks).filter(([, c]) => c === "unverified").map(([p]) => p);
    const input: CompareInput = { supplierId: d.supplierId, norm, landed, injectionSignals: signals.length, unverifiedFields: unverified.length };
    return { d, norm, landed, signals, unverified, input };
  });
  const ids = rank(items.map((i) => numericOf(i.input)));
  const byId = new Map(items.map((i) => [i.d.supplierId, i]));
  const suppliers: SupplierSummary[] = ids.map((id) => {
    const i = byId.get(id)!;
    return { supplierId: id, supplier: i.d.extraction.supplier.text, filename: i.d.filename, totalKobo: i.landed.totalKobo, goodsKobo: i.landed.goodsKobo, complete: i.landed.complete && i.unverified.length === 0, missing: i.landed.missing, injectionSignals: i.signals, unverified: i.unverified, askable: askableMissing(i.landed.missing) };
  });
  const view = buildComparisonView(items.map((i) => ({ supplierId: i.d.supplierId, docId: i.d.supplierId, extraction: i.d.extraction, norm: i.norm, landed: i.landed, checks: i.d.checks })), ids, tables);
  const sorted = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : 1));
  return {
    today,
    ranking: suppliers.map((s) => ({ supplierId: s.supplierId, supplier: s.supplier, totalKobo: s.totalKobo, complete: s.complete })),
    suppliers,
    flags: flagsFor(items.map((i) => i.input), today),
    view,
    best: bestPerItem(items.map((i) => i.input)),
    injectionSuppliers: sorted(suppliers.filter((s) => s.injectionSignals.length > 0).map((s) => s.supplier)),
    askSuppliers: sorted(suppliers.filter((s) => s.askable.length > 0).map((s) => s.supplier)),
  };
}
