// Citations (UX-02, UX-04): every figure on the Comparison screen points at the source text it came from, and
// that text really contains the figure (P4-4). Pure: no I/O.
import type { LandedCost } from "./landed-cost.ts";
import { datesIn, parseDate } from "./dates.ts";
import { formatDecimal, formatNaira, formatQuoted, parseDecimal, percentText, rateText, roundDiv } from "./money.ts";
import type { NormQuote } from "./normalise.ts";
import { normaliseUnit } from "./units.ts";
import { fieldsOf, isVerified, type Check, type Checks, type DutyRow, type Field, type FxRow, type LocalRow, type QuoteExtraction, type SourceRef, type Tables } from "./schemas.ts";

// ---- the code citation check (requirement 10, H1) ---------------------------------------------------------------
// A figure is compared token by token: words whole and case-folded, numbers whole and as printed (spaces aside), and
// dates as whole dates. So "1" is not in "100", "5 kg" is not in "25 kg", and 2026-12-31 is not 2026-01-05.

interface Tok {
  kind: "num" | "word";
  /** Words in lower case; numbers as printed, spaces removed. */
  text: string;
}
const CJK = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}";
const TOKEN = new RegExp(`(?:(?![${CJK}])[\\p{L}\\p{M}])+|[${CJK}]|(?:(?<![\\p{L}\\p{N}])-)?\\d+(?:[.,']\\d+)*`, "gu");
const SPACE = /^[ \u00a0\u202f\u2009]$/;
const ISO = new Set([...Intl.supportedValuesOf("currency").map((c) => c.toLowerCase()), "rmb"]);

/** Words and numbers in `text`. Numbers split only by single spaces into groups of three ("1 250 000.00") are one number. */
export function tokens(text: string): Tok[] {
  const t = text.normalize("NFKC");
  const out: (Tok & { end: number; open: boolean })[] = [];
  for (const m of t.matchAll(TOKEN)) {
    const raw = m[0];
    const isNum = /^-?\d/.test(raw);
    const prev = out[out.length - 1];
    if (isNum && prev?.open && SPACE.test(t.slice(prev.end, m.index)) && /^\d{3}(?:[.,]\d+)?$/.test(raw)) {
      prev.text += raw;
      prev.end = m.index + raw.length;
      prev.open = /^\d{3}$/.test(raw);
    } else out.push({ kind: isNum ? "num" : "word", text: isNum ? raw : raw.toLowerCase(), end: m.index + raw.length, open: isNum && /^-?\d{1,3}$/.test(raw) });
  }
  return out.map(({ kind, text: x }) => ({ kind, text: x }));
}
const tokEq = (a: Tok, b: Tok): boolean => a.kind === b.kind && a.text === b.text;
/** Every index at which `needle` appears whole and in order in `hay`. */
function findAll(hay: readonly Tok[], needle: readonly Tok[]): number[] {
  const at: number[] = [];
  if (needle.length === 0) return at;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((n, j) => tokEq(hay[i + j]!, n))) at.push(i);
  return at;
}
/** The tokens a figure must match: a number's currency code ("USD 12.50") is not part of the figure. */
function figureTokens(figure: string): Tok[] {
  const t = tokens(figure);
  return t.some((x) => x.kind === "num") ? t.filter((x) => x.kind === "num" || !ISO.has(x.text)) : t;
}
const dateOf = (figure: string): string | null => (/\d/.test(figure) ? parseDate(figure) : null);

/** True when `text` prints the figure `figure` whole: the same words, the same number as printed, or the same date. */
export function snippetContains(text: string, figure: string): boolean {
  const date = dateOf(figure);
  if (date) return datesIn(text.normalize("NFKC")).includes(date);
  return findAll(tokens(text), figureTokens(figure)).length > 0;
}

/** What a parsed document holds at a reference, for the code check and for the judge. */
export interface SourceAt {
  /** The lines the snippet may sit on, nearest the reference first. A PDF reference allows a little drift (a model counts PDF lines by eye); every other reference names its line exactly. */
  lines: string[];
  /** A spreadsheet or CSV row's cells, in order, with the column's label when a header row above names it. */
  cells?: { value: string; label?: string }[];
  /** A cell reference's own cell: the figure must be in it. */
  cell?: { value: string; label?: string };
  /** The source text around the reference, as the judge sees it. */
  context: string;
}
export type FieldRole = "unitPrice" | "other";
export interface CheckOptions {
  role?: FieldRole;
  /** For a unit price: the line's quantity as printed, so a line total (price x quantity) is not taken for the price. */
  quantity?: string | undefined;
}

const TOTAL_WORDS = new Set(["total", "totals", "subtotal", "amount", "sum", "extended", "ext", "grand"]);
/** True when a label names a total rather than a unit price ("Total", "Line amount", "Grand total"). */
const totalLabel = (label: string | undefined): boolean => !!label && tokens(label).some((t) => t.kind === "word" && TOTAL_WORDS.has(t.text));
/** True when the up to four words before `at` (back to the previous number) name a total. */
function labelledTotal(toks: readonly Tok[], at: number): boolean {
  const words: string[] = [];
  for (let i = at - 1; i >= 0 && words.length < 4; i--) {
    const t = toks[i]!;
    if (t.kind === "num") break;
    if (!ISO.has(t.text)) words.push(t.text);
  }
  return words.some((w) => TOTAL_WORDS.has(w));
}
/** True when another number in `numbers` times the quantity is the figure: the figure is then that line's total, not its unit price. */
function productOfOthers(numbers: readonly string[], figure: string, quantity: string | undefined): boolean {
  const f = parseDecimal(figure);
  const q = quantity ? parseDecimal(quantity) : null;
  if (!f || !q || f.n <= 0n || q.n <= 0n) return false;
  for (const raw of numbers) {
    const p = parseDecimal(raw);
    if (!p || p.n <= 0n || p.n * 10n ** BigInt(f.scale) === f.n * 10n ** BigInt(p.scale)) continue;
    // p x q, rounded half up to the figure's decimal places, equals the figure.
    if (roundDiv(p.n * q.n * 10n ** BigInt(f.scale), 10n ** BigInt(p.scale + q.scale)) === f.n) return true;
  }
  return false;
}
/** True when a cell holds the figure whole, and (for a unit price) is not a total by its label or its own words. */
function cellHolds(cell: { value: string; label?: string }, figure: string, role: FieldRole): boolean {
  if (!snippetContains(cell.value, figure)) return false;
  if (role !== "unitPrice") return true;
  if (totalLabel(cell.label)) return false;
  const toks = tokens(cell.value);
  return findAll(toks, figureTokens(figure)).some((at) => !labelledTotal(toks, at));
}

/**
 * The code check of one field (requirement 10): the snippet prints the figure whole; the snippet is on the line the
 * reference names (or in the row of the cell it names); and the figure is in that cell, or on that line, and not
 * there as a line total when it is a unit price. Anything less is "unverified", and the judge decides.
 */
export function checkField(field: Field, src: SourceAt | null, opts: CheckOptions = {}): Check {
  const role = opts.role ?? "other";
  if (!src || !snippetContains(field.snippet, field.text)) return "unverified";
  const snippet = tokens(field.snippet);
  const date = dateOf(field.text);
  for (const line of src.lines) {
    const lt = tokens(line);
    const starts = findAll(lt, snippet);
    if (starts.length === 0) continue;
    if (src.cell) {
      if (!cellHolds(src.cell, field.text, role)) return "unverified";
    } else if (src.cells) {
      if (!src.cells.some((c) => cellHolds(c, field.text, role))) return "unverified";
    } else if (role === "unitPrice" && !date) {
      // The figure where the snippet sits on the line, with the line's own words before it as its label.
      const inSnippet = findAll(snippet, figureTokens(field.text));
      if (!starts.some((s) => inSnippet.some((f) => !labelledTotal(lt, s + f)))) return "unverified";
    }
    if (role === "unitPrice") {
      const numbers = src.cells ? src.cells.flatMap((c) => tokens(c.value)) : lt;
      if (productOfOthers(numbers.filter((t) => t.kind === "num").map((t) => t.text), field.text, opts.quantity)) return "unverified";
    }
    return "code";
  }
  return "unverified";
}

/** The code check of every field of an extraction, against a parsed document's text. Category checks are separate (categories.ts). */
export function codeChecks(q: QuoteExtraction, textFor: (ref: SourceRef) => SourceAt | null): Checks {
  const out: Checks = {};
  for (const [p, f] of fieldsOf(q)) {
    const unit = /^lines\.(\d+)\.unitPrice$/.exec(p);
    out[p] = checkField(f, textFor(f.ref), unit ? { role: "unitPrice", quantity: q.lines[Number(unit[1])]?.quantity.text } : {});
  }
  return out;
}

/**
 * Quantities the document's own layout contradicts (requirement 10): the count of a unit is the number printed right
 * before it ("24 pack of 500" and the row "24 | pack | 500" order 24 packs of 500). When the cited line or row prints
 * another number right before the unit and never the extracted quantity, the reading is wrong, most often a pack
 * size taken for the quantity, which multiplies the goods by the pack size over the count. The quantity (and a pack
 * size printed in the quantity's place) are returned so they stay unverified: no code check passes them and the
 * judge is not asked, so the quote is incomplete rather than wrong. Nothing is returned when the line doesn't say.
 */
export function contradictedQuantities(q: QuoteExtraction, textFor: (ref: SourceRef) => SourceAt | null): string[] {
  const out: string[] = [];
  const num = (s: string): string | null => {
    const t = tokens(s);
    return t.length === 1 && t[0]!.kind === "num" ? t[0]!.text : null;
  };
  q.lines.forEach((l, i) => {
    const qty = num(l.quantity.text);
    const unit = tokens(l.unit.text);
    const src = textFor(l.quantity.ref);
    if (!qty || unit.length === 0 || unit.some((t) => t.kind === "num") || !src) return;
    // The numbers printed right before the unit, on the cited row or on each cited line that prints the quantity.
    const before: string[][] = [];
    if (src.cells) {
      const cells = src.cells.map((c) => tokens(c.value));
      if (cells.some((c) => c.length === 1 && c[0]!.text === qty)) before.push(cells.flatMap((c, n) => (n > 0 && c.length === unit.length && findAll(c, unit).length === 1 ? [num(src.cells![n - 1]!.value)].filter((x): x is string => !!x) : [])));
    } else {
      for (const line of src.lines) {
        const lt = tokens(line);
        if (!lt.some((t) => t.kind === "num" && t.text === qty)) continue;
        before.push(findAll(lt, unit).flatMap((at) => (at > 0 && lt[at - 1]!.kind === "num" ? [lt[at - 1]!.text] : [])));
      }
    }
    const said = before.filter((b) => b.length > 0);
    if (said.length === 0 || said.some((b) => b.includes(qty))) return;
    out.push(`lines.${i}.quantity`);
    const pack = l.packSize ? num(l.packSize.text) : null;
    if (pack && said.some((b) => b.includes(pack))) out.push(`lines.${i}.packSize`);
  });
  return out;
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
  /** What the screen prints: the figure as quoted, or our own words ("not quoted", "needs review"). */
  display: string;
  /** `unverified`: the figure is in the quote but no check has verified it, so it is not shown as a cited figure and is not in the total. */
  state: "value" | "not_quoted" | "included" | "no_rate" | "unverified";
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
  /** The checks behind the figures (category checks included). Only verified figures are cited (M7). */
  checks: Checks;
  /** Complete and fully verified; defaults to the landed cost's own `complete`. */
  complete?: boolean;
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
  const rate = rateText(r.rateMicro);
  return { docId: "assumptions", ref: { kind: "assumption", table: "fx", key: currency }, snippet: `1 ${currency} = ${rate} (${r.source}, as of ${r.asOf})`, figure: rate };
};
/** A quantity as one style for every quote ("1.800" read with the quote's "," decimal mark is "1,800"), or as printed when it can't be read. */
const quantityText = (text: string, mark: NormQuote["decimalMark"]): string => {
  const d = parseDecimal(text, mark);
  return d ? formatDecimal(d) : text;
};
/**
 * A quoted unit price with its currency, in one style for every quote ("805.876,92" in a euro quote is "EUR
 * 805,876.92"), and the unit it is per when that unit is verified and known. As printed when the currency or the
 * number can't be read; the citation always shows the quote's own text.
 */
function unitPriceText(l: QuoteExtraction["lines"][number], currency: string | null, mark: NormQuote["decimalMark"], ok: (k: string) => boolean): string {
  const shown = currency ? formatQuoted(l.unitPrice.text, currency, mark) : null;
  if (!shown) return l.unitPrice.text;
  const per = l.priceUnit ? (ok("priceUnit") ? l.priceUnit.text : null) : ok("unit") ? l.unit.text : null;
  return per && normaliseUnit(per) ? `${shown} per ${per.trim()}` : shown;
}
const review = (id: string, label: string, display = "needs review"): Cell => ({ id, label, display, state: "unverified", figure: false, cites: [] });

/** One supplier's column of cells, every figure cited by a verified field. Ranks are filled in by buildComparisonView. */
function columnOf(i: ViewInput, tables: Tables): Omit<SupplierColumn, "rank"> {
  const { docId, extraction: e, norm, landed } = i;
  const ok = (p: string) => isVerified(i.checks[p]);
  const cells: Cell[] = [];
  const goodsCites: Citation[] = [];
  e.lines.forEach((l, idx) => {
    const nl = norm.lines[idx]!;
    const ll = landed.lines[idx]!;
    const p = (k: string) => `lines.${idx}.${k}`;
    const fx = nl.currency ? fxCite(tables, nl.currency) : null;
    const lineCites = uniq([cite(docId, l.quantity), cite(docId, l.unitPrice), ...(l.priceUnit && ok(p("priceUnit")) ? [cite(docId, l.priceUnit)] : []), ...(l.packSize && ok(p("packSize")) ? [cite(docId, l.packSize)] : []), ...(fx ? [fx] : [])]);
    cells.push(ok(p("unitPrice")) ? { id: `line.${idx}.unitPrice`, label: `${l.description.text}: unit price`, display: unitPriceText(l, nl.currency, norm.decimalMark, (k) => ok(p(k))), state: "value", figure: true, cites: [cite(docId, l.unitPrice)] } : review(`line.${idx}.unitPrice`, `${l.description.text}: unit price`));
    cells.push(ok(p("quantity")) && ok(p("unit")) ? { id: `line.${idx}.quantity`, label: `${l.description.text}: quantity`, display: `${quantityText(l.quantity.text, norm.decimalMark)} ${l.unit.text}`, state: "value", figure: true, cites: [cite(docId, l.quantity)] } : review(`line.${idx}.quantity`, `${l.description.text}: quantity`));
    // Goods exist only when the quantity and unit price are verified (normalise leaves out anything else).
    if (ll.goodsKobo !== null) {
      goodsCites.push(...lineCites);
      cells.push({ id: `line.${idx}.goods`, label: `${l.description.text}: goods`, display: formatNaira(ll.goodsKobo), state: "value", figure: true, kobo: ll.goodsKobo, cites: lineCites });
    }
    if (ll.duty.state === "computed") {
      const row = tables.duty.find((d) => d.category === nl.category);
      const rate: Citation = { docId: "assumptions", ref: { kind: "assumption", table: "duty", key: nl.category }, snippet: `Duty on ${nl.category}: ${percentText(ll.duty.rateBp)} of customs value (${row?.source ?? ""}, as of ${ll.duty.asOf})`, figure: percentText(ll.duty.rateBp) };
      const parts = ll.goodsKobo !== null ? lineCites : [];
      cells.push({ id: `line.${idx}.duty`, label: `${l.description.text}: duty`, display: formatNaira(ll.duty.kobo), state: "value", figure: true, kobo: ll.duty.kobo, cites: uniq([...parts, rate, ...(norm.freight.state === "quoted" && e.freight.state === "quoted" ? [cite(docId, e.freight.amount)] : []), ...(norm.insurance.state === "quoted" && e.insurance.state === "quoted" ? [cite(docId, e.insurance.amount)] : [])]) });
    } else if (ll.duty.state === "included") cells.push({ id: `line.${idx}.duty`, label: `${l.description.text}: duty`, display: `included (${ll.duty.by})`, state: "included", figure: false, cites: [] });
    else if (ll.duty.state === "unverified") cells.push(review(`line.${idx}.duty`, `${l.description.text}: duty`, "duty category not verified"));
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
    else if (c.state === "unverified") cells.push(review(k, k));
    else if (c.state === "uncounted") cells.push(review(k, k, "can't be counted"));
    else cells.push({ id: k, label: k, display: "not quoted", state: "not_quoted", figure: false, cites: [] });
  };
  chargeCell("freight");
  chargeCell("insurance");
  e.other.forEach((o, idx) => {
    const n = norm.other[idx]!;
    const label = ok(`other.${idx}.name`) ? o.name.text : `other charge ${idx + 1}`;
    cells.push(n.kobo === null ? review(`other.${idx}`, label, n.reason === "unverified" ? "needs review" : "can't be counted") : { id: `other.${idx}`, label, display: formatNaira(n.kobo), state: "value", figure: true, kobo: n.kobo, cites: [cite(docId, o.amount)] });
  });
  for (const l of landed.local) {
    const row = tables.local.find((r) => r.name === l.name)!;
    const figure = row.basis === "fixed_kobo" ? formatNaira(row.amount) : percentText(row.amount);
    cells.push({ id: `local.${l.name}`, label: l.name, display: formatNaira(l.kobo), state: "value", figure: true, kobo: l.kobo, cites: [{ docId: "assumptions", ref: { kind: "assumption", table: "local", key: l.name }, snippet: `${row.name}: ${figure} ${row.basis === "fixed_kobo" ? "fixed" : "of goods"} (${row.source}, as of ${row.asOf})`, figure }] });
  }
  const all = uniq(cells.flatMap((c) => c.cites));
  cells.push({ id: "total", label: "landed cost", display: formatNaira(landed.totalKobo), state: "value", figure: true, kobo: landed.totalKobo, cites: all.length ? all : goodsCites });
  return { supplierId: i.supplierId, name: e.supplier.text, complete: i.complete ?? landed.complete, cells, totalKobo: landed.totalKobo };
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
