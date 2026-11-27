// analyse (code): the extractions of one comparison to its result: normalise, landed cost, rank, flags, the cited
// view, and the best supplier per item. Pure and JSON-safe, so a step can save it and a person's edit can
// recompute it. No I/O.
// Only verified figures count (requirement 10, M7): a figure no check or person has verified stays out of every
// total and of the ranking's numbers, and its supplier is incomplete ("needs review") until it is checked or edited.
import { categoryCodeCheck, categoryPath } from "./categories.ts";
import { buildComparisonView, type ComparisonView } from "./citations.ts";
import { bestPerItem, flagsFor, numericOf, rank, type CompareInput, type Flag } from "./compare.ts";
import { askableMissing } from "./clarify.ts";
import { landedCost } from "./landed-cost.ts";
import { normalise } from "./normalise.ts";
import { MAX_SIGNALS, fieldsOf, isVerified, type Check, type Checks, type QuoteExtraction, type Tables } from "./schemas.ts";

export interface AnalysisDoc {
  supplierId: string;
  filename: string;
  extraction: QuoteExtraction;
  checks: Checks;
  /** Signals from the ingest scan (the extractor's own are in the extraction). */
  signals: readonly string[];
  /** What the parse couldn't read (an email attachment), in our own words; each becomes a flag. */
  notes?: readonly string[];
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
  /** "ready" when every supplier is complete, verified and signal-free; otherwise a person must look ("quote in review"). */
  status: "ready" | "needs_review";
  ranking: { supplierId: string; supplier: string; totalKobo: number; complete: boolean }[];
  suppliers: SupplierSummary[];
  flags: Flag[];
  view: ComparisonView;
  best: Record<string, string>;
  /** Every item (duty category) any supplier quotes: what a shortlist entry may name. */
  items: string[];
  injectionSuppliers: string[];
  /** Suppliers whose quote is in review: an injection signal, or a figure not yet verified. */
  inReview: string[];
  askSuppliers: string[];
}

/** Every check of a quote, its line categories included. A category with no stored check is checked in code from its description. */
export function checksWithCategories(q: QuoteExtraction, checks: Checks): Checks {
  const out: Checks = { ...checks };
  q.lines.forEach((l, i) => {
    const p = categoryPath(i);
    if (out[p] === undefined) out[p] = categoryCodeCheck(l.category, l.description.text, checks[`lines.${i}.description`]);
  });
  return out;
}
/** The paths of a quote that are not verified: every field, and every line's category. */
export function unverifiedPaths(q: QuoteExtraction, checks: Checks): string[] {
  const all = checksWithCategories(q, checks);
  return [...fieldsOf(q).map(([p]) => p), ...q.lines.map((_, i) => categoryPath(i))].filter((p) => !isVerified(all[p] as Check | undefined));
}

export function analyse(docs: readonly AnalysisDoc[], tables: Tables, today: string): Analysis {
  const items = docs.map((d) => {
    const checks = checksWithCategories(d.extraction, d.checks);
    const norm = normalise(d.extraction, { supplierId: d.supplierId, tables, verified: (p) => isVerified(checks[p]) });
    const landed = landedCost(norm, tables);
    const signals = [...new Set([...d.extraction.injection_signals, ...d.signals])].slice(0, MAX_SIGNALS);
    const unverified = unverifiedPaths(d.extraction, d.checks);
    const input: CompareInput = { supplierId: d.supplierId, norm, landed, injectionSignals: signals.length, unverifiedFields: unverified.length };
    const validity = norm.validity === "missing" ? ["no validity date"] : norm.validity === "unverified" ? ["the validity date is not verified"] : norm.validity === "unreadable" ? ["the validity date can't be read"] : [];
    return { d, checks, norm, landed, signals, unverified, input, missing: [...landed.missing, ...validity] };
  });
  const ids = rank(items.map((i) => numericOf(i.input)));
  const byId = new Map(items.map((i) => [i.d.supplierId, i]));
  const suppliers: SupplierSummary[] = ids.map((id) => {
    const i = byId.get(id)!;
    return { supplierId: id, supplier: i.d.extraction.supplier.text, filename: i.d.filename, totalKobo: i.landed.totalKobo, goodsKobo: i.landed.goodsKobo, complete: i.landed.complete && i.unverified.length === 0, missing: i.missing, injectionSignals: i.signals, unverified: i.unverified, askable: askableMissing(i.missing) };
  });
  const view = buildComparisonView(
    items.map((i) => ({ supplierId: i.d.supplierId, docId: i.d.supplierId, extraction: i.d.extraction, norm: i.norm, landed: i.landed, checks: i.checks, complete: i.landed.complete && i.unverified.length === 0 })),
    ids,
    tables,
  );
  const sorted = (xs: string[]) => [...xs].sort((a, b) => (a < b ? -1 : 1));
  return {
    today,
    status: suppliers.every((s) => s.complete && s.injectionSignals.length === 0) ? "ready" : "needs_review",
    ranking: suppliers.map((s) => ({ supplierId: s.supplierId, supplier: s.supplier, totalKobo: s.totalKobo, complete: s.complete })),
    suppliers,
    flags: [...flagsFor(items.map((i) => i.input), today), ...items.flatMap((i) => [...new Set(i.d.notes ?? [])].map((detail): Flag => ({ supplierId: i.d.supplierId, kind: "attachment", detail })))],
    view,
    best: bestPerItem(items.map((i) => i.input), today),
    items: sorted([...new Set(items.flatMap((i) => i.norm.lines.map((l) => l.category)))]),
    injectionSuppliers: sorted(suppliers.filter((s) => s.injectionSignals.length > 0).map((s) => s.supplier)),
    inReview: sorted(suppliers.filter((s) => s.injectionSignals.length > 0 || s.unverified.length > 0).map((s) => s.supplier)),
    askSuppliers: sorted(suppliers.filter((s) => s.askable.length > 0).map((s) => s.supplier)),
  };
}
