// Citations (UX-02, UX-04): every figure on the Comparison screen points at the source text it came from, and
// that text really contains the figure (P4-4). Pure: no I/O.
import type { LandedCost } from "./landed-cost.ts";
import { figureKey, formatNaira } from "./money.ts";
import type { NormQuote } from "./normalise.ts";
import type { Check, Checks, DutyRow, Field, FxRow, LocalRow, QuoteExtraction, SourceRef, Tables } from "./schemas.ts";

/** Whitespace folded and lower-cased, for comparing text with a snippet. */
export const squash = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
/** Every number printed in `text`, as comparable keys ("1,250.00" and "1250" are the same key). */
export function numberKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const m of text.replace(/\u00a0/g, " ").matchAll(/\d[\d.,' ]*\d|\d/g)) {
    const k = figureKey(m[0]);
    if (k) keys.add(k);
    // A trailing separator or a space-separated neighbour can glue two numbers; also try each space-split part.
    for (const part of m[0].split(" ")) {
      const pk = figureKey(part);
      if (pk) keys.add(pk);
    }
  }
  return keys;
}
/** True when `snippet` prints the figure `figure` (any number format), or, for words, contains the text. */
export function snippetContains(snippet: string, figure: string): boolean {
  const key = figureKey(figure);
  if (key !== null && /^[^A-Za-z]*\d[\d.,' ]*[^A-Za-z]*$/.test(figure.trim().replace(/[A-Z]{3}|[$€£₦¥]/g, ""))) return numberKeys(snippet).has(key);
  return squash(snippet).includes(squash(figure));
}
/** True when `snippet` appears in the source text it claims to come from (whitespace and case folded). */
export const snippetInSource = (snippet: string, sourceText: string): boolean => squash(sourceText).includes(squash(snippet));

/** The code check of one field: its snippet holds its text, and the snippet is in the document text at its reference. */
export function checkField(field: Field, sourceText: string | null): Check {
  if (!snippetContains(field.snippet, field.text)) return "unverified";
  if (sourceText === null) return "unverified"; // no text to check against (a scan): the judge decides
  return snippetInSource(field.snippet, sourceText) ? "code" : "unverified";
}

export interface Citation {
  docId: string;
  ref: SourceRef | { kind: "assumption"; table: "fx" | "duty" | "local"; key: string };
  snippet: string;
  /** The figure this citation vouches for, as it appears in the snippet. */
  figure: string;
}
export interface Cell {
  id: string;
  label: string;
  /** What the screen prints: the figure as quoted, or our own words ("not quoted"). */
  display: string;
  state: "value" | "not_quoted" | "included" | "no_rate";
  /** True for a cell that prints a figure; only those need citations (P4-4). */
  figure: boolean;
  kobo?: number;
  cites: Citation[];
}
export interface SupplierColumn {
  supplierId: string;
  name: string;
  rank: number;
  complete: boolean;
  cells: Cell[];
  totalKobo: number;
}
export interface Assumptions {
  fx: FxRow[];
  duty: DutyRow[];
  local: LocalRow[];
}
export interface ViewInput {
  supplierId: string;
  docId: string;
  extraction: QuoteExtraction;
  norm: NormQuote;
  landed: LandedCost;
  checks: Checks;
}

const cite = (docId: string, f: Field): Citation => ({ docId, ref: f.ref, snippet: f.snippet, figure: f.text });
const uniq = (cs: Citation[]): Citation[] => {
  const seen = new Set<string>();
  return cs.filter((c) => {
    const k = JSON.stringify([c.docId, c.ref, c.figure]);
    return seen.has(k) ? false : (seen.add(k), true);
  });
};
const fxCite = (tables: Tables, currency: string): Citation | null => {
  const r = tables.fx.find((x) => x.currency === currency);
  if (!r || currency === "NGN") return null;
  const rate = (r.rateMicro / 1_000_000).toFixed(2);
  return { docId: "assumptions", ref: { kind: "assumption", table: "fx", key: currency }, snippet: `1 ${currency} = ${rate} NGN (${r.source}, as of ${r.asOf})`, figure: rate };
};

/** One supplier's column of cells, every figure cited. Ranks are filled in by buildComparisonView. */
function columnOf(i: ViewInput, tables: Tables): Omit<SupplierColumn, "rank"> {
  const { docId, extraction: e, norm, landed } = i;
  const cells: Cell[] = [];
  const goodsCites: Citation[] = [];
  e.lines.forEach((l, idx) => {
    const nl = norm.lines[idx]!;
    const ll = landed.lines[idx]!;
    const base = [cite(docId, l.quantity), cite(docId, l.unitPrice)];
    const fx = nl.currency ? fxCite(tables, nl.currency) : null;
    const lineCites = uniq([...base, ...(fx ? [fx] : [])]);
    goodsCites.push(...lineCites);
    cells.push({ id: `line.${idx}.unitPrice`, label: `${l.description.text}: unit price`, display: l.unitPrice.text, state: "value", figure: true, cites: [cite(docId, l.unitPrice)] });
    cells.push({ id: `line.${idx}.quantity`, label: `${l.description.text}: quantity`, display: `${l.quantity.text} ${l.unit.text}`, state: "value", figure: true, cites: [cite(docId, l.quantity)] });
    if (ll.goodsKobo !== null) cells.push({ id: `line.${idx}.goods`, label: `${l.description.text}: goods`, display: formatNaira(ll.goodsKobo), state: "value", figure: true, kobo: ll.goodsKobo, cites: lineCites });
    if (ll.duty.state === "computed") {
      const row = tables.duty.find((d) => d.category === nl.category);
      const rate: Citation = { docId: "assumptions", ref: { kind: "assumption", table: "duty", key: nl.category }, snippet: `${nl.category}: ${ll.duty.rateBp} bp of customs value (${row?.source ?? ""}, as of ${ll.duty.asOf})`, figure: String(ll.duty.rateBp) };
      cells.push({ id: `line.${idx}.duty`, label: `${l.description.text}: duty`, display: formatNaira(ll.duty.kobo), state: "value", figure: true, kobo: ll.duty.kobo, cites: uniq([...lineCites, rate, ...(norm.freight.state === "quoted" && e.freight.state === "quoted" ? [cite(docId, e.freight.amount)] : []), ...(norm.insurance.state === "quoted" && e.insurance.state === "quoted" ? [cite(docId, e.insurance.amount)] : [])]) });
    } else if (ll.duty.state === "included") cells.push({ id: `line.${idx}.duty`, label: `${l.description.text}: duty`, display: `included (${ll.duty.by})`, state: "included", figure: false, cites: [] });
    else cells.push({ id: `line.${idx}.duty`, label: `${l.description.text}: duty`, display: "no duty rate", state: "no_rate", figure: false, cites: [] });
  });
  const chargeCell = (k: "freight" | "insurance"): void => {
    const c = norm[k];
    const src = e[k];
    if (c.state === "quoted" && src.state === "quoted") {
      const cs = [cite(docId, src.amount)];
      const fx = fxCite(tables, c.currency);
      cells.push({ id: k, label: k, display: formatNaira(c.kobo), state: "value", figure: true, kobo: c.kobo, cites: uniq(fx ? [...cs, fx] : cs) });
    } else if (c.state === "included") cells.push({ id: k, label: k, display: `included (${c.by})`, state: "included", figure: false, cites: [] });
    else cells.push({ id: k, label: k, display: "not quoted", state: "not_quoted", figure: false, cites: [] });
  };
  chargeCell("freight");
  chargeCell("insurance");
  e.other.forEach((o, idx) => {
    const n = norm.other[idx]!;
    cells.push(n.kobo === null ? { id: `other.${idx}`, label: o.name.text, display: "not quoted", state: "not_quoted", figure: false, cites: [] } : { id: `other.${idx}`, label: o.name.text, display: formatNaira(n.kobo), state: "value", figure: true, kobo: n.kobo, cites: [cite(docId, o.amount)] });
  });
  for (const l of landed.local) {
    const row = tables.local.find((r) => r.name === l.name)!;
    const figure = String(row.amount);
    cells.push({ id: `local.${l.name}`, label: l.name, display: formatNaira(l.kobo), state: "value", figure: true, kobo: l.kobo, cites: [{ docId: "assumptions", ref: { kind: "assumption", table: "local", key: l.name }, snippet: `${row.name}: ${row.basis === "fixed_kobo" ? `${row.amount} kobo fixed` : `${row.amount} bp of goods`} (${row.source}, as of ${row.asOf})`, figure }] });
  }
  const all = uniq(cells.flatMap((c) => c.cites));
  cells.push({ id: "total", label: "landed cost", display: formatNaira(landed.totalKobo), state: "value", figure: true, kobo: landed.totalKobo, cites: all.length ? all : goodsCites });
  return { supplierId: i.supplierId, name: e.supplier.text, complete: landed.complete, cells, totalKobo: landed.totalKobo };
}

export interface ComparisonView {
  suppliers: SupplierColumn[];
  assumptions: Assumptions;
}
/** The Comparison screen's data: columns in rank order, each figure cited, and the rates behind them. */
export function buildComparisonView(inputs: readonly ViewInput[], ranking: readonly string[], tables: Tables): ComparisonView {
  const byId = new Map(inputs.map((i) => [i.supplierId, i]));
  const suppliers = ranking.flatMap((id, n) => {
    const i = byId.get(id);
    return i ? [{ ...columnOf(i, tables), rank: n + 1 }] : [];
  });
  const currencies = new Set(inputs.flatMap((i) => [i.norm.currency, ...i.norm.lines.map((l) => l.currency)]).filter((c): c is string => !!c));
  const cats = new Set(inputs.flatMap((i) => i.norm.lines.map((l) => l.category)));
  return { suppliers, assumptions: { fx: tables.fx.filter((r) => currencies.has(r.currency)), duty: tables.duty.filter((r) => cats.has(r.category)), local: [...tables.local] } };
}
