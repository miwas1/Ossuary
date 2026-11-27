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

/**
 * Read a figure as it is printed: strips currency symbols, letters and spaces. The last "," or "." followed by
 * one or two digits (not three) is the decimal mark; a separator followed by exactly three digits is a thousands
 * separator. "1,250" is 1250, "1,25" is 1.25, "1.250,00" is 1250.00. Returns null when there is no number.
 */
export function parseDecimal(text: string): Decimal | null {
  const m = text.replace(/\u00a0/g, " ").match(/-?\d[\d.,' ]*/);
  if (!m) return null;
  let s = m[0].trim().replace(/[ ']/g, "");
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const lastSep = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  let intPart = s;
  let frac = "";
  if (lastSep >= 0) {
    const after = s.length - lastSep - 1;
    const seps = (s.match(/[.,]/g) ?? []).length;
    const sameKind = (s.match(new RegExp(`\\${s[lastSep]}`, "g")) ?? []).length;
    // One separator followed by three digits is thousands ("1,250"); repeated same separators are thousands.
    const thousands = s.slice(0, lastSep) !== "0" && ((after === 3 && seps === 1) || (sameKind > 1 && after === 3));
    if (!thousands && after >= 1 && after <= 9) {
      intPart = s.slice(0, lastSep);
      frac = s.slice(lastSep + 1);
    }
  }
  intPart = intPart.replace(/[.,]/g, "");
  if (!/^\d+$/.test(intPart) || (frac && !/^\d+$/.test(frac))) return null;
  const n = BigInt(intPart + frac) * (neg ? -1n : 1n);
  return { n, scale: frac.length };
}

/** A decimal in the minor units of `currency`, rounded half up (a quote that prints more places than the currency has is rounded, not truncated). */
export function decimalToMinor(d: Decimal, currency: string): number {
  const e = exponentOf(currency);
  const v = d.scale <= e ? d.n * 10n ** BigInt(e - d.scale) : roundDiv(d.n, 10n ** BigInt(d.scale - e));
  return Number(v);
}

/** The figure's digits only, for comparing a figure with the text it came from. "1,250.00" and "1250" differ; "1 250.00" and "1,250.00" match. */
export function figureKey(text: string): string | null {
  const d = parseDecimal(text);
  if (!d) return null;
  const neg = d.n < 0n;
  const digits = (neg ? -d.n : d.n).toString().padStart(d.scale + 1, "0");
  const int = d.scale ? digits.slice(0, -d.scale) : digits;
  const frac = d.scale ? digits.slice(-d.scale).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${int}${frac ? "." + frac : ""}`;
}

export function formatNaira(kobo: number): string {
  const neg = kobo < 0;
  const abs = Math.abs(kobo);
  const naira = Math.floor(abs / 100);
  const k = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}₦${naira.toLocaleString("en-NG")}.${k}`;
}
