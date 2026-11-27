// Units to a base unit, exactly (HAR-06). Quantities are rationals of BigInts, so converting to the base
// unit and back returns the original quantity with no rounding (P4-1b). Pure: no I/O.
import type { Decimal } from "./money.ts";

export interface Rational {
  n: bigint;
  d: bigint;
}
export type Family = "count" | "mass" | "volume" | "length";
/** The base unit of each family: piece, gram, millilitre, millimetre. */
export const BASE_UNIT: Readonly<Record<Family, string>> = { count: "piece", mass: "g", volume: "ml", length: "mm" };

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x;
};
export function rat(n: bigint, d = 1n): Rational {
  if (d === 0n) throw new RangeError("rat: zero denominator");
  const g = gcd(n, d) || 1n;
  const s = d < 0n ? -1n : 1n;
  return { n: (s * n) / g, d: (s * d) / g };
}
export const fromDecimal = (x: Decimal): Rational => rat(x.n, 10n ** BigInt(x.scale));
export const mul = (a: Rational, b: Rational): Rational => rat(a.n * b.n, a.d * b.d);
export const div = (a: Rational, b: Rational): Rational => rat(a.n * b.d, a.d * b.n);
export const eq = (a: Rational, b: Rational): boolean => a.n * b.d === b.n * a.d;
export const toNumber = (a: Rational): number => Number(a.n) / Number(a.d);

interface UnitDef {
  family: Family;
  /** Base units per one of this unit (a rational). Packed units multiply by pack size too. */
  factor: Rational;
  packed?: true;
}
const R = (n: number, d = 1): Rational => rat(BigInt(n), BigInt(d));
const UNITS: Record<string, UnitDef> = {
  piece: { family: "count", factor: R(1) },
  dozen: { family: "count", factor: R(12) },
  gross: { family: "count", factor: R(144) },
  pair: { family: "count", factor: R(2) },
  carton: { family: "count", factor: R(1), packed: true },
  case: { family: "count", factor: R(1), packed: true },
  box: { family: "count", factor: R(1), packed: true },
  pack: { family: "count", factor: R(1), packed: true },
  bag: { family: "count", factor: R(1), packed: true },
  roll: { family: "count", factor: R(1), packed: true },
  pallet: { family: "count", factor: R(1), packed: true },
  set: { family: "count", factor: R(1), packed: true },
  g: { family: "mass", factor: R(1) },
  kg: { family: "mass", factor: R(1000) },
  tonne: { family: "mass", factor: R(1_000_000) },
  lb: { family: "mass", factor: rat(45359237n, 100000n) },
  ml: { family: "volume", factor: R(1) },
  l: { family: "volume", factor: R(1000) },
  mm: { family: "length", factor: R(1) },
  cm: { family: "length", factor: R(10) },
  m: { family: "length", factor: R(1000) },
};
const ALIASES: Record<string, string> = {
  pcs: "piece", pc: "piece", pce: "piece", unit: "piece", units: "piece", each: "piece", ea: "piece", nos: "piece", no: "piece", piece: "piece", pieces: "piece",
  doz: "dozen", dozens: "dozen", grs: "gross",
  ctn: "carton", ctns: "carton", cartons: "carton", cs: "case", cases: "case", boxes: "box", bx: "box", pk: "pack", pkt: "pack", packs: "pack", bags: "bag", rolls: "roll", plt: "pallet", pallets: "pallet", sets: "set",
  kgs: "kg", kilo: "kg", kilogram: "kg", kilograms: "kg", gram: "g", grams: "g", gm: "g", mt: "tonne", ton: "tonne", tons: "tonne", tonnes: "tonne", lbs: "lb", pound: "lb", pounds: "lb",
  litre: "l", liter: "l", litres: "l", liters: "l", ltr: "l", lt: "l", millilitre: "ml", milliliter: "ml",
  metre: "m", meter: "m", metres: "m", meters: "m", mtr: "m", centimetre: "cm", millimetre: "mm",
};
/** A unit as printed ("Ctns", "KGS.") to its canonical key, or null if unknown. */
export function normaliseUnit(text: string): string | null {
  const k = text.trim().toLowerCase().replace(/[.\s]/g, "");
  if (UNITS[k]) return k;
  return ALIASES[k] ?? null;
}
export const isPacked = (unit: string): boolean => UNITS[unit]?.packed === true;
export const familyOf = (unit: string): Family | null => UNITS[unit]?.family ?? null;

/** The quantity in the family's base unit, or null when the unit is unknown, or packed with no pack size. */
export function toBase(qty: Rational, unit: string, packSize: Rational | null): { family: Family; base: Rational } | null {
  const def = UNITS[unit];
  if (!def) return null;
  if (def.packed) {
    if (!packSize || packSize.n <= 0n) return null;
    return { family: def.family, base: mul(mul(qty, def.factor), packSize) };
  }
  return { family: def.family, base: mul(qty, def.factor) };
}
/** The inverse of toBase: a base quantity back in `unit`. */
export function fromBase(base: Rational, unit: string, packSize: Rational | null): Rational | null {
  const def = UNITS[unit];
  if (!def) return null;
  if (def.packed) {
    if (!packSize || packSize.n <= 0n) return null;
    return div(div(base, def.factor), packSize);
  }
  return div(base, def.factor);
}
