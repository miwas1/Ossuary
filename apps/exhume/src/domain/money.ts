// Money in integer kobo (HAR-06). Pure: no I/O. Amounts in a quote are decimal text ("1,250.00", "12,50 €"),
// parsed here into integer minor units of their currency, then converted once to kobo with BigInt, so no
// float ever touches a figure.

/** Decimal places of each currency's minor unit. Anything not listed has two. */
const EXPONENT: Readonly<Record<string, number>> = { NGN: 2, USD: 2, EUR: 2, GBP: 2, CNY: 2, JPY: 0, KWD: 3 };
export const exponentOf = (currency: string): number => EXPONENT[currency] ?? 2;

/** Integer division of non-negative BigInts, rounding half up. */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new RangeError("roundDiv: divisor must be positive");
  if (n < 0n) return -roundDiv(-n, d);
  return (2n * n + d) / (2n * d);
}

/**
 * Minor units of `currency` to kobo, at `rateMicro` (NGN per one major unit, times 10^6).
 * kobo = round_half_up(minor x rateMicro x 100 / (10^exponent x 10^6)).
 */
export function minorToKobo(minor: number, currency: string, rateMicro: number): number {
  if (!Number.isSafeInteger(minor) || !Number.isSafeInteger(rateMicro) || rateMicro <= 0) throw new RangeError("minorToKobo: integers required");
  const kobo = roundDiv(BigInt(minor) * BigInt(rateMicro) * 100n, 10n ** BigInt(exponentOf(currency)) * 1_000_000n);
  return Number(kobo);
}

/** Split `total` across `weights` exactly (largest remainder, ties to the earlier index), so the parts always sum to `total`. */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.length === 0) return [];
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const T = BigInt(total);
  const S = BigInt(sum);
  const base = weights.map((w) => (T * BigInt(w)) / S);
  let left = T - base.reduce((a, b) => a + b, 0n);
  const order = weights
    .map((w, i) => ({ i, r: (T * BigInt(w)) % S }))
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (left <= 0n) break;
    base[i] = (base[i] ?? 0n) + 1n;
    left -= 1n;
  }
  return base.map(Number);
}

/** A decimal as an exact fraction: value = n / 10^scale. */
export interface Decimal {
  n: bigint;
  scale: number;
}

/** The decimal mark a document uses: "." (1,250.00) or "," (1.250,00). */
export type DecimalMark = "." | ",";

/**
 * Read a figure as it is printed: strips currency symbols, letters and spaces. Where a number has both "," and
 * ".", the last one is the decimal mark. A single separator followed by one, two or four or more digits is the
 * decimal mark ("12,50", "3.18"). A single separator followed by exactly three digits is ambiguous: it is the
 * decimal mark when it matches `mark` (the document's own convention), and otherwise "," is a thousands separator
 * ("1,250" is 1250) while "." is a decimal mark ("2.375" is 2.375, never 2375). A repeated separator is always a
 * thousands separator ("1.250.000"). Returns null when there is no number, or a grouping that can't be read.
 */
export function parseDecimal(text: string, mark?: DecimalMark): Decimal | null {
  const m = text.replace(/[\u00a0\u202f\u2009]/g, " ").match(/-?\d[\d.,' ]*/);
  if (!m) return null;
  let s = m[0].trim().replace(/[ ']/g, "").replace(/[.,]+$/, "");
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  let decimal: DecimalMark | null = null;
  if (dots && commas) decimal = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
  else if (dots + commas === 1) {
    const sep: DecimalMark = dots ? "." : ",";
    const at = s.indexOf(sep);
    const after = s.length - at - 1;
    if (after !== 3 || /^0*$/.test(s.slice(0, at))) decimal = sep;
    else decimal = mark ? (sep === mark ? sep : null) : sep === "." ? "." : null;
  }
  let intPart = s;
  let frac = "";
  if (decimal) {
    const at = s.lastIndexOf(decimal);
    intPart = s.slice(0, at);
    frac = s.slice(at + 1);
    if (frac.length > 9 || intPart.includes(decimal)) return null;
  }
  // What is left of the integer part may only hold thousands separators, between groups of three digits.
  const thousands = intPart.match(/[.,]/g);
  if (thousands && (new Set(thousands).size > 1 || !/^\d{1,3}(?:[.,]\d{3})+$/.test(intPart))) return null;
  intPart = intPart.replace(/[.,]/g, "");
  if (!/^\d+$/.test(intPart) || (frac && !/^\d+$/.test(frac))) return null;
  const n = BigInt(intPart + frac) * (neg ? -1n : 1n);
  return { n, scale: frac.length };
}

/**
 * The decimal mark a set of printed figures agrees on, or undefined when they don't say. A figure with both marks,
 * or with one mark followed by other than three digits, is evidence; a repeated mark is evidence for the other one.
 */
export function decimalMarkOf(texts: readonly string[]): DecimalMark | undefined {
  const seen = new Set<DecimalMark>();
  for (const t of texts) {
    const s = t.replace(/[\u00a0\u202f\u2009 ']/g, "").match(/\d[\d.,]*\d/)?.[0];
    if (!s) continue;
    const dots = (s.match(/\./g) ?? []).length;
    const commas = (s.match(/,/g) ?? []).length;
    if (dots && commas) seen.add(s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",");
    else if (dots > 1) seen.add(",");
    else if (commas > 1) seen.add(".");
    else if (dots + commas === 1 && s.length - s.search(/[.,]/) - 1 !== 3) seen.add(dots ? "." : ",");
  }
  return seen.size === 1 ? [...seen][0] : undefined;
}

/** A decimal in the minor units of `currency`, rounded half up (a quote that prints more places than the currency has is rounded, not truncated). */
export function decimalToMinor(d: Decimal, currency: string): number {
  const e = exponentOf(currency);
  const v = d.scale <= e ? d.n * 10n ** BigInt(e - d.scale) : roundDiv(d.n, 10n ** BigInt(d.scale - e));
  return Number(v);
}

/** The figure's value as plain digits, for comparing a figure with the text it came from: "1 250.00", "1,250.00" and "1250" all give "1250". */
export function figureKey(text: string, mark?: DecimalMark): string | null {
  const d = parseDecimal(text, mark);
  if (!d) return null;
  const neg = d.n < 0n;
  const digits = (neg ? -d.n : d.n).toString().padStart(d.scale + 1, "0");
  const int = d.scale ? digits.slice(0, -d.scale) : digits;
  const frac = d.scale ? digits.slice(-d.scale).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${int}${frac ? "." + frac : ""}`;
}

/** A decimal with "," between thousands and "." before at least `places` decimals: 1250.5 at 2 places is "1,250.50". */
export function formatDecimal(d: Decimal, places = 0): string {
  const neg = d.n < 0n;
  const scale = Math.max(d.scale, places);
  const digits = ((neg ? -d.n : d.n) * 10n ** BigInt(scale - d.scale)).toString().padStart(scale + 1, "0");
  const int = scale ? digits.slice(0, -scale) : digits;
  const frac = scale ? digits.slice(-scale) : "";
  return `${neg ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""}`;
}

/**
 * An amount as a quote prints it ("805.876,92", "3,23", "37.61"), shown the same way for every quote: its ISO code,
 * then the number with "," for thousands and "." for decimals ("EUR 805,876.92"), never rounded (a quoted 0.125
 * stays 0.125). Null when the text isn't a number this code can read.
 */
export function formatQuoted(text: string, currency: string, mark?: DecimalMark): string | null {
  const d = parseDecimal(text, mark);
  return d ? `${currency} ${formatDecimal(d, exponentOf(currency))}` : null;
}

/** Basis points as a percentage: 2000 is "20%", 150 is "1.5%", 5 is "0.05%". */
export function percentText(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = String(Math.abs(bp % 100)).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${frac ? `.${frac}` : ""}%`;
}

/** An FX rate (naira per unit, times 10^6) in naira to two places, rounded half up: 1,960,000,000 is "₦1,960.00". */
export function rateText(rateMicro: number): string {
  return formatNaira(Number(roundDiv(BigInt(rateMicro), 10_000n)));
}

export function formatNaira(kobo: number): string {
  const neg = kobo < 0;
  const abs = Math.abs(kobo);
  const naira = Math.floor(abs / 100);
  const k = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}₦${naira.toLocaleString("en-NG")}.${k}`;
}
