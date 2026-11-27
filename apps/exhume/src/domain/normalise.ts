// normalise (code): a quote's printed figures to units, currencies and integer kobo (HAR-06).
// Pure: no I/O. Nothing here throws on bad input; a figure it can't read becomes an issue and a null.
import { INCOTERMS, includedBy, parseIncoterm, type Incoterm } from "./incoterms.ts";
import { decimalToMinor, parseDecimal, roundDiv, exponentOf } from "./money.ts";
import type { QuoteExtraction, Tables, ChargeIn, Field } from "./schemas.ts";
import { fromDecimal, normaliseUnit, toBase, type Family, type Rational } from "./units.ts";
import { parseDate } from "./dates.ts";

export type Charge =
  | { state: "quoted"; kobo: number; minor: number; currency: string; path: string }
  | { state: "included"; by: string }
  | { state: "not_quoted" };

export interface NormLine {
  index: number;
  category: string;
  qty: Rational | null;
  unit: string | null;
  packSize: Rational | null;
  unitPriceMinor: number | null;
  currency: string | null;
  goodsKobo: number | null;
  family: Family | null;
  baseQty: Rational | null;
  issues: string[];
}
export interface NormQuote {
  supplierId: string;
  incoterm: Incoterm | null;
  currency: string | null;
  lines: NormLine[];
  freight: Charge;
  insurance: Charge;
  other: { index: number; name: string; kobo: number | null }[];
  /** `included` under DDP; otherwise computed from the workspace duty table. */
  duty: "computed" | "included";
  validUntil: string | null;
  leadTimeDays: number | null;
  issues: string[];
}

const SYMBOLS: Record<string, string> = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "₦": "NGN", "N": "NGN", "¥": "CNY", "RMB": "CNY" };
/** A currency as printed ("USD", "$", "naira") to an ISO code, or null. */
export function currencyOf(text: string | undefined | null): string | null {
  if (!text) return null;
  const t = text.trim();
  if (/^[A-Za-z]{3}$/.test(t)) return t.toUpperCase();
  if (SYMBOLS[t]) return SYMBOLS[t]!;
  const word = t.toLowerCase();
  if (word.includes("naira")) return "NGN";
  if (word.includes("dollar")) return "USD";
  if (word.includes("euro")) return "EUR";
  if (word.includes("pound")) return "GBP";
  if (word.includes("yuan") || word.includes("renminbi")) return "CNY";
  return null;
}
export const rateOf = (tables: Tables, currency: string): number | null => tables.fx.find((r) => r.currency === currency)?.rateMicro ?? null;

/** kobo = round_half_up(minor x qty x rate x 100 / 10^(exponent + 6)) with qty a rational: one rounding, in BigInt. */
function goodsToKobo(minor: number, qty: Rational, currency: string, rateMicro: number): number {
  if (qty.n < 0n) return 0;
  return Number(roundDiv(BigInt(minor) * qty.n * BigInt(rateMicro) * 100n, qty.d * 10n ** BigInt(exponentOf(currency)) * 1_000_000n));
}
function amountToKobo(f: Field, currency: string | null, tables: Tables): { minor: number; kobo: number; currency: string } | { issue: string } {
  const d = parseDecimal(f.text);
  if (!d) return { issue: `can't read the amount "${f.text}"` };
  if (!currency) return { issue: "the currency is unknown" };
  const rate = rateOf(tables, currency);
  if (rate === null) return { issue: `no FX rate for ${currency}` };
  const minor = decimalToMinor(d, currency);
  return { minor, kobo: goodsToKobo(minor, { n: 1n, d: 1n }, currency, rate), currency };
}

function charge(kind: "freight" | "insurance", c: ChargeIn, term: Incoterm | null, quoteCurrency: string | null, tables: Tables, issues: string[]): Charge {
  if (c.state === "quoted") {
    const r = amountToKobo(c.amount, currencyOf(c.currency?.text) ?? quoteCurrency, tables);
    if ("issue" in r) {
      issues.push(`${kind}: ${r.issue}`);
      return { state: "not_quoted" };
    }
    return { state: "quoted", kobo: r.kobo, minor: r.minor, currency: r.currency, path: `${kind}.amount` };
  }
  if (c.state === "included") return { state: "included", by: "quote" };
  return includedBy(term)[kind] ? { state: "included", by: term ?? "incoterm" } : { state: "not_quoted" };
}

export function normalise(q: QuoteExtraction, ctx: { supplierId: string; tables: Tables }): NormQuote {
  const issues: string[] = [];
  const term = parseIncoterm(q.incoterm?.text);
  if (q.incoterm && !term) issues.push(`unknown incoterm "${q.incoterm.text}" (known: ${INCOTERMS.join(", ")})`);
  const currency = currencyOf(q.currency.text);
  if (!currency) issues.push(`unknown currency "${q.currency.text}"`);
  const lines: NormLine[] = q.lines.map((l, index) => {
    const li: string[] = [];
    const lineCurrency = currencyOf(l.currency?.text) ?? currency;
    const qtyD = parseDecimal(l.quantity.text);
    const priceD = parseDecimal(l.unitPrice.text);
    const unit = normaliseUnit(l.unit.text);
    if (!qtyD) li.push(`can't read the quantity "${l.quantity.text}"`);
    if (!priceD) li.push(`can't read the unit price "${l.unitPrice.text}"`);
    if (!unit) li.push(`unknown unit "${l.unit.text}"`);
    const packD = l.packSize ? parseDecimal(l.packSize.text) : null;
    if (l.packSize && !packD) li.push(`can't read the pack size "${l.packSize.text}"`);
    const qty = qtyD ? fromDecimal(qtyD) : null;
    const packSize = packD ? fromDecimal(packD) : null;
    const unitPriceMinor = priceD && lineCurrency ? decimalToMinor(priceD, lineCurrency) : null;
    if (priceD && !lineCurrency) li.push("the currency is unknown");
    const rate = lineCurrency ? rateOf(ctx.tables, lineCurrency) : null;
    if (lineCurrency && rate === null) li.push(`no FX rate for ${lineCurrency}`);
    const goodsKobo = qty && unitPriceMinor !== null && lineCurrency && rate !== null ? goodsToKobo(unitPriceMinor, qty, lineCurrency, rate) : null;
    const base = qty && unit ? toBase(qty, unit, packSize) : null;
    if (qty && unit && !base) li.push(`"${l.unit.text}" needs a pack size to convert to a base unit`);
    return { index, category: l.category.trim().toLowerCase(), qty, unit, packSize, unitPriceMinor, currency: lineCurrency, goodsKobo, family: base?.family ?? null, baseQty: base?.base ?? null, issues: li };
  });
  const other = q.other.map((o, index) => {
    const r = amountToKobo(o.amount, currency, ctx.tables);
    if ("issue" in r) issues.push(`${o.name.text}: ${r.issue}`);
    return { index, name: o.name.text, kobo: "issue" in r ? null : r.kobo };
  });
  return {
    supplierId: ctx.supplierId,
    incoterm: term,
    currency,
    lines,
    freight: charge("freight", q.freight, term, currency, ctx.tables, issues),
    insurance: charge("insurance", q.insurance, term, currency, ctx.tables, issues),
    other,
    duty: includedBy(term).duty ? "included" : "computed",
    validUntil: q.validUntil ? parseDate(q.validUntil.text) : null,
    leadTimeDays: q.leadTimeDays ? (parseDecimal(q.leadTimeDays.text) ? Number(parseDecimal(q.leadTimeDays.text)!.n / 10n ** BigInt(parseDecimal(q.leadTimeDays.text)!.scale)) : null) : null,
    issues,
  };
}
