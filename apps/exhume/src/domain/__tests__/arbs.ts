// Arbitraries for Exhume's property tests: valid quote extractions whose snippets hold their figures.
import fc from "fast-check";
import type { ChargeIn, Field, LineIn, QuoteExtraction } from "../schemas.ts";
import { DEMO_CATEGORIES } from "../seed-tables.ts";

export const field = (text: string, page = 1, label = "Item"): Field => ({ text, ref: { kind: "page", page, line: 1 }, snippet: `${label}: ${text}` });
export const withThousands = (minor: number, sep: "," | " " | ""): string => {
  const whole = Math.floor(minor / 100);
  const frac = String(minor % 100).padStart(2, "0");
  const w = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${w}.${frac}`;
};
const price = fc.tuple(fc.integer({ min: 1, max: 2_000_000 }), fc.constantFrom<"," | " " | "">(",", " ", "")).map(([m, s]) => withThousands(m, s));
const unitChoice = fc.constantFrom({ unit: "pcs", pack: false }, { unit: "ctn", pack: true }, { unit: "kg", pack: false }, { unit: "dozen", pack: false }, { unit: "box", pack: true });
const lineArb: fc.Arbitrary<LineIn> = fc
  .record({ cat: fc.constantFrom(...DEMO_CATEGORIES), qty: fc.integer({ min: 1, max: 5000 }), u: unitChoice, pack: fc.integer({ min: 2, max: 48 }), p: price, name: fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0) })
  .map(({ cat, qty, u, pack, p, name }) => ({
    description: field(name.trim() || "item", 1, "Description"),
    category: cat,
    quantity: field(String(qty), 1, "Qty"),
    unit: field(u.unit, 1, "Unit"),
    packSize: u.pack ? field(String(pack), 1, "Pack") : null,
    unitPrice: field(p, 1, "Unit price"),
  }));
const chargeArb = (label: string): fc.Arbitrary<ChargeIn> =>
  fc.oneof(
    fc.constant<ChargeIn>({ state: "not_quoted" }),
    fc.constant<ChargeIn>({ state: "included" }),
    price.map((p): ChargeIn => ({ state: "quoted", amount: field(p, 1, label) })),
  );
export const extractionArb: fc.Arbitrary<QuoteExtraction> = fc
  .record({
    supplier: fc.string({ minLength: 1, maxLength: 24 }).filter((s) => s.trim().length > 0),
    currency: fc.constantFrom("NGN", "USD", "EUR", "GBP", "CNY"),
    incoterm: fc.constantFrom(null, "EXW", "FOB", "CIF", "DAP", "DDP"),
    lines: fc.array(lineArb, { minLength: 1, maxLength: 4 }),
    freight: chargeArb("Freight"),
    insurance: chargeArb("Insurance"),
    other: fc.array(price.map((p) => ({ name: field("Handling", 1, "Charge"), amount: field(p, 1, "Handling") })), { maxLength: 2 }),
    valid: fc.constantFrom("2026-11-30", "2026-12-20", "2026-11-01"),
    terms: fc.string({ maxLength: 30 }),
  })
  .map((r) => ({
    supplier: field(r.supplier.trim() || "Supplier", 1, "Supplier"),
    currency: field(r.currency, 1, "Currency"),
    incoterm: r.incoterm ? field(r.incoterm, 1, "Incoterm") : null,
    lines: r.lines,
    freight: r.freight,
    insurance: r.insurance,
    other: r.other,
    leadTimeDays: field("21", 1, "Lead time (days)"),
    validUntil: field(r.valid, 1, "Valid until"),
    paymentTerms: r.terms.trim() ? field(r.terms.trim(), 1, "Payment") : null,
    injection_signals: [],
  }));
