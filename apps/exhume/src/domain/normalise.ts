// normalise (code): a quote's printed figures to units, currencies and integer kobo (HAR-06).
// Pure: no I/O. Nothing here throws on bad input; a figure it can't read becomes an issue and a null.
// Issues are in our own words: they never repeat text from the quote (it goes into flags and emails).
// Only verified figures count (requirement 10): a figure no check or person has verified is left out like one that
// can't be read, so it never enters a total or the ranking.
import { categoryKey, categoryPath } from "./categories.ts";
import { INCOTERMS, includedBy, parseIncoterm, type Incoterm } from "./incoterms.ts";
import { decimalMarkOf, decimalToMinor, parseDecimal, roundDiv, type Decimal, type DecimalMark } from "./money.ts";
import type { QuoteExtraction, Tables, ChargeIn, Field } from "./schemas.ts";
import { div, fromDecimal, normaliseUnit, rat, toBase, type Family, type Rational } from "./units.ts";
import { parseDate } from "./dates.ts";

export type Charge =
  | { state: "quoted"; kobo: number; minor: number; currency: string; path: string }
  | { state: "included"; by: string }
  | { state: "not_quoted" }
  /** Quoted, but the figure isn't verified yet: left out of the total, and the supplier needs review. */
  | { state: "unverified" }
  /** Quoted, but it can't be counted (its amount or currency can't be read, or there is no FX rate): an issue says why. */
  | { state: "uncounted" };

export interface NormLine {
  index: number;
  category: string;
  /** False when the category (which sets the duty rate) isn't verified: the duty is then unknown. */
  categoryVerified: boolean;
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
  /** `kobo` is null when the charge can't be counted: `unverified` (no check passed) or `unreadable` (amount, currency or rate). */
  other: { index: number; name: string; kobo: number | null; reason?: "unverified" | "unreadable" }[];
  /** `included` under DDP; otherwise computed from the workspace duty table. */
  duty: "computed" | "included";
  validUntil: string | null;
  /** Whether the quote prints a validity date we can use: none, one that no check verified, or a usable one. */
  validity: "ok" | "missing" | "unverified" | "unreadable";
  leadTimeDays: number | null;
  issues: string[];
  /** The decimal mark the quote's figures agree on, if they say: how its printed figures were read. */
  decimalMark?: DecimalMark;
}

// ---- currencies (M3) --------------------------------------------------------------------------------------
const ISO = new Set(Intl.supportedValuesOf("currency"));
/** Symbols and prefixes as printed, folded to lower case with spaces and dots removed. */
const SYMBOLS: Readonly<Record<string, string | readonly string[]>> = {
  "$": ["USD", "AUD", "CAD", "HKD", "SGD", "NZD", "MXN", "TWD", "LRD"],
  "us$": "USD", "usd$": "USD", "u$s": "USD", "hk$": "HKD", "a$": "AUD", "au$": "AUD", "c$": "CAD", "ca$": "CAD", "can$": "CAD", "s$": "SGD", "sg$": "SGD", "nz$": "NZD", "r$": "BRL", "mx$": "MXN", "nt$": "TWD",
  "€": "EUR", "£": "GBP", "₦": "NGN", "n": "NGN", "ngn₦": "NGN", "₹": "INR", "₩": "KRW", "₺": "TRY", "₽": "RUB", "₱": "PHP", "₫": "VND", "₪": "ILS", "₵": "GHS", "ghs₵": "GHS", "฿": "THB", "ksh": "KES",
  "¥": ["CNY", "JPY"], "￥": ["CNY", "JPY"], "rmb": "CNY", "cn¥": "CNY", "元": "CNY", "人民币": "CNY", "jp¥": "JPY", "円": "JPY",
  "kr": ["SEK", "NOK", "DKK", "ISK"], "fr": ["CHF", "XOF", "XAF"],
};
/** Currency words as printed, most specific first. */
const WORDS: readonly [RegExp, string | readonly string[]][] = [
  [/\bus\s*dollars?\b/, "USD"], [/\bhong\s*kong\s*dollars?\b/, "HKD"], [/\baustralian\s*dollars?\b/, "AUD"], [/\bcanadian\s*dollars?\b/, "CAD"], [/\bsingapore\s*dollars?\b/, "SGD"], [/\bnew\s*zealand\s*dollars?\b/, "NZD"],
  [/\bdollars?\b/, ["USD", "AUD", "CAD", "HKD", "SGD", "NZD"]], [/\bnaira\b/, "NGN"], [/\beuros?\b/, "EUR"], [/\b(?:pounds?\s*sterling|sterling|british\s*pounds?)\b/, "GBP"], [/\bpounds?\b/, "GBP"],
  [/\b(?:yuan|renminbi)\b/, "CNY"], [/\byen\b/, "JPY"], [/\bindian\s*rupees?\b/, "INR"], [/\bcedis?\b/, "GHS"], [/\brand\b/, "ZAR"],
];
const pick = (hit: string | readonly string[], hint: string | null | undefined): string | null => (typeof hit === "string" ? hit : hint && hit.includes(hint) ? hint : null);
/**
 * A currency as printed ("USD", "HK$", "RMB", "naira") to an ISO 4217 code, or null when it isn't recognised. An
 * ambiguous sign ("$", "¥", "kr") means `hint` (the quote's own currency) only when `hint` is one it can mean.
 */
export function currencyOf(text: string | undefined | null, hint?: string | null): string | null {
  if (!text) return null;
  const t = text.trim().normalize("NFKC");
  if (/^[A-Za-z]{3}$/.test(t) && ISO.has(t.toUpperCase())) return t.toUpperCase();
  const folded = t.toLowerCase().replace(/[\s.]/g, "");
  const sym = SYMBOLS[folded];
  if (sym) return pick(sym, hint);
  const lower = t.toLowerCase();
  for (const [re, hit] of WORDS) if (re.test(lower)) return pick(hit, hint);
  return null;
}
/**
 * The currency an amount's own text prints beside its number ("HK$ 50", "50.00 EUR"), if any. `null` means no
 * currency is printed; `{ code: null }` means one is printed that isn't recognised or doesn't fit `hint`.
 */
export function currencyInAmount(text: string, hint: string | null): { code: string | null } | null {
  const rest = text.normalize("NFKC").replace(/-?\d[\d.,' \u00a0]*/g, " ").trim();
  if (!rest) return null;
  for (const part of rest.split(/\s+/)) {
    const bare = part.replace(/[()[\]:;,]/g, "");
    if (!bare) continue;
    if (/^[A-Z]{3}$/.test(bare) && ISO.has(bare)) return { code: bare };
    const sym = SYMBOLS[bare.toLowerCase().replace(/\./g, "")];
    if (sym && bare.toLowerCase() !== "n" && bare.toLowerCase() !== "fr") return { code: pick(sym, hint) };
    if (/[$€£₦¥￥₹₩₺₽₱₫₪₵฿]/.test(bare)) return { code: currencyOf(bare, hint) };
  }
  for (const [re, hit] of WORDS) if (re.test(rest.toLowerCase())) return { code: pick(hit, hint) };
  return null;
}
export const rateOf = (tables: Tables, currency: string): number | null => tables.fx.find((r) => r.currency === currency)?.rateMicro ?? null;

/**
 * kobo = round_half_up(price x qty x rate x 100 / 10^6), with the price exactly as printed (n / 10^scale) and qty a
 * rational: one rounding, in BigInt. The price is never rounded to its currency's minor unit first, so a unit price
 * of 0.125 over 100,000 pieces counts 12,500.00, not 13,000.00.
 */
function goodsToKobo(price: Decimal, qty: Rational, rateMicro: number): number {
  return Number(roundDiv(price.n * qty.n * BigInt(rateMicro) * 100n, qty.d * 10n ** BigInt(price.scale) * 1_000_000n));
}
/** The currency an amount is in: its own printed sign or code, else the field's currency, else the quote's. Never a silent fallback past text it can't read. */
function amountCurrency(amount: Field, field: Field | undefined, quote: string | null): { currency: string | null; issue?: string } {
  let currency = quote;
  if (field) {
    currency = currencyOf(field.text, quote);
    if (!currency) return { currency: null, issue: "the currency isn't recognised" };
  }
  const own = currencyInAmount(amount.text, currency);
  if (own && !own.code) return { currency: null, issue: "the currency sign doesn't match the quote's currency" };
  return { currency: own?.code ?? currency };
}
function amountToKobo(f: Field, currencyField: Field | undefined, quote: string | null, tables: Tables, mark: DecimalMark | undefined): { minor: number; kobo: number; currency: string } | { issue: string } {
  const d = parseDecimal(f.text, mark);
  if (!d) return { issue: "can't read the amount" };
  const c = amountCurrency(f, currencyField, quote);
  if (c.issue) return { issue: c.issue };
  if (!c.currency) return { issue: "the currency is unknown" };
  const rate = rateOf(tables, c.currency);
  if (rate === null) return { issue: `no FX rate for ${c.currency}` };
  return { minor: decimalToMinor(d, c.currency), kobo: goodsToKobo(d, rat(1n), rate), currency: c.currency };
}

export interface NormaliseContext {
  supplierId: string;
  tables: Tables;
  /** Whether a field (by its path, as fieldsOf names it, or a line's category path) is verified. Unverified figures are left out. Defaults to every field verified. */
  verified?: (path: string) => boolean;
}

export function normalise(q: QuoteExtraction, ctx: NormaliseContext): NormQuote {
  const ok = ctx.verified ?? (() => true);
  const issues: string[] = [];
  const amounts = (c: ChargeIn) => (c.state === "quoted" ? [c.amount.text] : []);
  const mark = decimalMarkOf([...q.lines.flatMap((l) => [l.quantity.text, l.unitPrice.text, l.packSize?.text ?? ""]), ...amounts(q.freight), ...amounts(q.insurance), ...q.other.map((o) => o.amount.text)]);

  let term = parseIncoterm(q.incoterm?.text);
  if (q.incoterm && !ok("incoterm")) {
    issues.push("incoterm not verified");
    term = null;
  } else if (q.incoterm && !term) issues.push(`unknown incoterm (known: ${INCOTERMS.join(", ")})`);
  let currency = currencyOf(q.currency.text);
  if (!ok("currency")) {
    issues.push("currency not verified");
    currency = null;
  } else if (!currency) issues.push("unknown currency");

  const lines: NormLine[] = q.lines.map((l, index) => {
    const li: string[] = [];
    const p = (k: string) => `lines.${index}.${k}`;
    const unverified = (["quantity", "unit", "unitPrice", ...(l.packSize ? ["packSize"] : []), ...(l.priceUnit ? ["priceUnit"] : []), ...(l.currency ? ["currency"] : [])] as const).filter((k) => !ok(p(k)));
    const label: Record<string, string> = { quantity: "quantity", unit: "unit", unitPrice: "unit price", packSize: "pack size", priceUnit: "price unit", currency: "currency" };
    for (const k of unverified) li.push(`${label[k]} not verified`);
    const bad = new Set<string>(unverified);

    const qtyD = bad.has("quantity") ? null : parseDecimal(l.quantity.text, mark);
    if (!bad.has("quantity") && !qtyD) li.push("can't read the quantity");
    const positive = qtyD !== null && qtyD.n > 0n;
    if (qtyD && !positive) li.push("the quantity isn't a positive number");
    const priceD = bad.has("unitPrice") ? null : parseDecimal(l.unitPrice.text, mark);
    if (!bad.has("unitPrice") && !priceD) li.push("can't read the unit price");
    if (priceD && priceD.n < 0n) li.push("the unit price is negative");
    const unit = bad.has("unit") ? null : normaliseUnit(l.unit.text);
    if (!bad.has("unit") && !unit) li.push("unknown unit");
    const packD = l.packSize && !bad.has("packSize") ? parseDecimal(l.packSize.text, mark) : null;
    if (l.packSize && !bad.has("packSize") && !(packD && packD.n > 0n)) li.push("can't read the pack size");
    const priceUnit = l.priceUnit && !bad.has("priceUnit") ? normaliseUnit(l.priceUnit.text) : null;
    if (l.priceUnit && !bad.has("priceUnit") && !priceUnit) li.push("unknown price unit");

    const c = bad.has("currency") || bad.has("unitPrice") ? { currency: null } : amountCurrency(l.unitPrice, l.currency, currency);
    if ("issue" in c && c.issue) li.push(c.issue);
    const lineCurrency = c.currency;
    const qty = qtyD && positive ? fromDecimal(qtyD) : null;
    const packSize = packD && packD.n > 0n ? fromDecimal(packD) : null;
    const unitPriceMinor = priceD && priceD.n >= 0n && lineCurrency ? decimalToMinor(priceD, lineCurrency) : null;
    const rate = lineCurrency ? rateOf(ctx.tables, lineCurrency) : null;
    if (lineCurrency && rate === null) li.push(`no FX rate for ${lineCurrency}`);
    const base = qty && unit ? toBase(qty, unit, packSize) : null;
    // Without a pack size a packed unit has no base quantity. That matters to the cost only when the price is for
    // another unit; otherwise the goods are the quantity times its own unit's price, and compare.ts flags the unit
    // for comparison across quotes instead of leaving a fully costed quote out as incomplete.
    if (qty && unit && !base && l.priceUnit) li.push("the unit needs a pack size to convert to a base unit");
    // How many priced units the quantity is: itself, or (when the price is per another unit) its base quantity
    // over one priced unit's base quantity, exactly.
    let priced: Rational | null = qty;
    if (l.priceUnit) {
      const per = priceUnit ? toBase(rat(1n), priceUnit, packSize) : null;
      if (priceUnit && !per) li.push("the price unit needs a pack size to convert");
      else if (per && base && per.family !== base.family) li.push("the price unit can't be converted to the quantity's unit");
      priced = base && per && per.family === base.family ? div(base.base, per.base) : null;
    }
    // Goods need every figure that says what is priced verified: the quantity, its unit, the price, and any pack
    // size, price unit or currency the line prints. A count read against an unverified unit ("500" against "pcs" where
    // the quote says "24 pack of 500") is not a quantity of anything, so it never enters a total.
    const goodsKobo = unverified.length === 0 && priced && priceD && unitPriceMinor !== null && lineCurrency && rate !== null ? goodsToKobo(priceD, priced, rate) : null;
    return { index, category: categoryKey(l.category), categoryVerified: ok(categoryPath(index)), qty, unit, packSize, unitPriceMinor, currency: lineCurrency, goodsKobo, family: base?.family ?? null, baseQty: base?.base ?? null, issues: li };
  });

  const charge = (kind: "freight" | "insurance", c: ChargeIn): Charge => {
    if (c.state === "quoted") {
      if (!ok(`${kind}.amount`) || (c.currency && !ok(`${kind}.currency`))) return { state: "unverified" };
      const r = amountToKobo(c.amount, c.currency, currency, ctx.tables, mark);
      if ("issue" in r) {
        issues.push(`${kind}: ${r.issue}`);
        return { state: "uncounted" };
      }
      return { state: "quoted", kobo: r.kobo, minor: r.minor, currency: r.currency, path: `${kind}.amount` };
    }
    if (c.state === "included") return { state: "included", by: "quote" };
    return includedBy(term)[kind] ? { state: "included", by: term ?? "incoterm" } : { state: "not_quoted" };
  };
  const other = q.other.map((o, index): NormQuote["other"][number] => {
    if (!ok(`other.${index}.amount`)) {
      issues.push(`other charge ${index + 1} not verified`);
      return { index, name: o.name.text, kobo: null, reason: "unverified" };
    }
    const r = amountToKobo(o.amount, undefined, currency, ctx.tables, mark);
    if ("issue" in r) {
      issues.push(`other charge ${index + 1}: ${r.issue}`);
      return { index, name: o.name.text, kobo: null, reason: "unreadable" };
    }
    return { index, name: o.name.text, kobo: r.kobo };
  });

  let validUntil: string | null = null;
  let validity: NormQuote["validity"] = "missing";
  if (q.validUntil && !ok("validUntil")) validity = "unverified";
  else if (q.validUntil) {
    validUntil = parseDate(q.validUntil.text);
    validity = validUntil ? "ok" : "unreadable";
  }
  const lead = q.leadTimeDays && ok("leadTimeDays") ? parseDecimal(q.leadTimeDays.text, mark) : null;
  return {
    supplierId: ctx.supplierId,
    incoterm: term,
    currency,
    lines,
    freight: charge("freight", q.freight),
    insurance: charge("insurance", q.insurance),
    other,
    duty: includedBy(term).duty ? "included" : "computed",
    validUntil,
    validity,
    leadTimeDays: lead && lead.n >= 0n ? Number(lead.n / 10n ** BigInt(lead.scale)) : null,
    issues,
    ...(mark ? { decimalMark: mark } : {}),
  };
}
