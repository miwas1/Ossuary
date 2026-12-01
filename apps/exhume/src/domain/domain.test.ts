// Unit tests for Exhume's pure logic: money, units, dates, incoterms, landed cost, compare, shortlist, clarify.
import { describe, expect, it } from "vitest";
import { applyShortlist, autoOps, undoShortlist } from "./shortlist.ts";
import { bestPerItem, flagsFor, rank, numericOf, type CompareInput } from "./compare.ts";
import { draftClarification } from "./clarify.ts";
import { daysBetween, parseDate } from "./dates.ts";
import { includedBy, parseIncoterm } from "./incoterms.ts";
import { landedCost } from "./landed-cost.ts";
import { allocate, decimalToMinor, figureKey, formatDecimal, formatNaira, formatQuoted, minorToKobo, parseDecimal, percentText, rateText, roundDiv } from "./money.ts";
import { normalise } from "./normalise.ts";
import type { QuoteExtraction } from "./schemas.ts";
import { demoTables } from "./seed-tables.ts";
import { fromBase, normaliseUnit, rat, toBase } from "./units.ts";
import { field } from "./__tests__/arbs.ts";

const tables = demoTables();
function quote(over: Partial<QuoteExtraction> = {}): QuoteExtraction {
  return {
    supplier: field("Acme Ltd", 1, "Supplier"),
    currency: field("USD", 1, "Currency"),
    incoterm: field("FOB", 1, "Incoterm"),
    lines: [{ description: field("Router", 1, "Description"), category: "electronics", quantity: field("100", 1, "Qty"), unit: field("pcs", 1, "Unit"), packSize: null, unitPrice: field("12.50", 1, "Unit price") }],
    freight: { state: "quoted", amount: field("200.00", 1, "Freight") },
    insurance: { state: "quoted", amount: field("50.00", 1, "Insurance") },
    other: [],
    leadTimeDays: field("21", 1, "Lead time"),
    validUntil: field("2026-12-20", 1, "Valid until"),
    paymentTerms: null,
    injection_signals: [],
    ...over,
  };
}

describe("money", () => {
  it("parses printed decimals", () => {
    const cases: [string, string][] = [["1,250.00", "1250"], ["1.250,00", "1250"], ["12,50", "12.5"], ["USD 1 250.50", "1250.5"], ["0.125", "0.125"], ["1,250,000", "1250000"], ["₦12,500", "12500"], ["12.50 / ctn", "12.5"]];
    for (const [text, key] of cases) expect(figureKey(text), text).toBe(key);
    expect(parseDecimal("no number")).toBeNull();
  });
  it("rounds half up and converts minor units to kobo with BigInt", () => {
    expect(roundDiv(5n, 2n)).toBe(3n);
    expect(roundDiv(4n, 2n)).toBe(2n);
    // 12.50 USD at 1,550 NGN each: 1,250 cents x 1,550,000,000 x 100 / (100 x 10^6) = 1,937,500 kobo = N19,375.00
    expect(minorToKobo(1250, "USD", 1_550_000_000)).toBe(1_937_500);
    expect(minorToKobo(12345, "NGN", 1_000_000)).toBe(12345);
    expect(decimalToMinor(parseDecimal("12.5051")!, "USD")).toBe(1251);
    expect(formatNaira(1_937_500)).toBe("₦19,375.00");
  });
  it("shows quoted amounts with their currency in one style, and rates as percentages and naira", () => {
    expect(formatQuoted("805.876,92", "EUR", ",")).toBe("EUR 805,876.92");
    expect(formatQuoted("34,91", "EUR")).toBe("EUR 34.91");
    expect(formatQuoted("387.31", "GBP")).toBe("GBP 387.31");
    expect(formatQuoted("37,19", "CNY")).toBe("CNY 37.19");
    expect(formatQuoted("5", "USD")).toBe("USD 5.00");
    expect(formatQuoted("0.125", "USD")).toBe("USD 0.125");
    expect(formatQuoted("1 250 000", "JPY")).toBe("JPY 1,250,000");
    expect(formatQuoted("n/a", "USD")).toBeNull();
    expect(formatDecimal(parseDecimal("1.800", ",")!)).toBe("1,800");
    expect(formatDecimal(parseDecimal("-12.5")!, 2)).toBe("-12.50");
    expect(percentText(2000)).toBe("20%");
    expect(percentText(150)).toBe("1.5%");
    expect(percentText(5)).toBe("0.05%");
    expect(percentText(1225)).toBe("12.25%");
    expect(rateText(1_960_000_000)).toBe("₦1,960.00");
    expect(rateText(1_234_567)).toBe("₦1.23");
  });
  it("allocates exactly, with no kobo lost", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(7, [0, 0])).toEqual([7, 0]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
  });
});

describe("units and dates", () => {
  it("converts packs with their pack size and refuses a pack with none", () => {
    expect(normaliseUnit("Ctns")).toBe("carton");
    const q = rat(3n);
    expect(toBase(q, "carton", rat(24n))?.base).toEqual(rat(72n));
    expect(toBase(q, "carton", null)).toBeNull();
    expect(toBase(rat(2n), "kg", null)?.base).toEqual(rat(2000n));
    expect(fromBase(rat(72n), "carton", rat(24n))).toEqual(q);
  });
  it("reads dates as printed", () => {
    expect(parseDate("15/12/2026")).toBe("2026-12-15");
    expect(parseDate("15 Dec 2026")).toBe("2026-12-15");
    expect(parseDate("December 15, 2026")).toBe("2026-12-15");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(daysBetween("2026-11-26", "2026-12-10")).toBe(14);
  });
  it("knows what each incoterm includes", () => {
    expect(parseIncoterm("Incoterms 2020 CIF Lagos")).toBe("CIF");
    expect(includedBy("EXW")).toEqual({ freight: false, insurance: false, duty: false });
    expect(includedBy("CIF")).toEqual({ freight: true, insurance: true, duty: false });
    expect(includedBy("DDP").duty).toBe(true);
  });
});

describe("landed cost", () => {
  it("worked example: FOB, freight and insurance quoted, duty on goods plus both", () => {
    const l = landedCost(normalise(quote(), { supplierId: "a", tables }), tables);
    // 1 US cent is 1,550 kobo. Goods: 100 x 12.50 USD = 125,000 cents = 193,750,000 kobo.
    expect(l.goodsKobo).toBe(193_750_000);
    // Freight 200.00 USD = 31,000,000 kobo; insurance 50.00 USD = 7,750,000 kobo.
    expect(l.freight).toMatchObject({ state: "quoted", kobo: 31_000_000 });
    expect(l.insurance).toMatchObject({ state: "quoted", kobo: 7_750_000 });
    // Duty 10% of (193,750,000 + 31,000,000 + 7,750,000) = 23,250,000.
    expect(l.dutyKobo).toBe(23_250_000);
    // Local: 1.5% of goods = 2,906,250, and a fixed 25,000,000 kobo.
    expect(l.local.map((x) => x.kobo)).toEqual([2_906_250, 25_000_000]);
    expect(l.totalKobo).toBe(283_656_250);
    expect(l.complete).toBe(true);
  });
  it("shows a charge nobody quoted as not quoted, never zero, and an incoterm's inclusion as included", () => {
    const fob = landedCost(normalise(quote({ freight: { state: "not_quoted" } }), { supplierId: "a", tables }), tables);
    expect(fob.freight.state).toBe("not_quoted");
    expect(fob.complete).toBe(false);
    expect(fob.missing).toContain("freight");
    const cif = landedCost(normalise(quote({ incoterm: field("CIF"), freight: { state: "not_quoted" }, insurance: { state: "not_quoted" } }), { supplierId: "a", tables }), tables);
    expect(cif.freight).toMatchObject({ state: "included", by: "CIF" });
    expect(cif.complete).toBe(true);
    const zero = landedCost(normalise(quote({ freight: { state: "quoted", amount: field("0.00") } }), { supplierId: "a", tables }), tables);
    expect(zero.freight).toMatchObject({ state: "quoted", kobo: 0 });
    expect(zero.complete).toBe(true);
    expect(JSON.stringify(zero)).not.toBe(JSON.stringify(fob));
  });
  it("marks an unknown duty category as no rate, never zero duty", () => {
    const q = quote();
    q.lines[0]!.category = "gadgets";
    const l = landedCost(normalise(q, { supplierId: "a", tables }), tables);
    expect(l.lines[0]!.duty).toEqual({ state: "no_rate", category: "gadgets" });
    expect(l.complete).toBe(false);
  });
  it("is incomplete, and says why, when a currency has no FX rate", () => {
    const l = landedCost(normalise(quote({ currency: field("CHF") }), { supplierId: "a", tables }), tables);
    expect(l.complete).toBe(false);
    expect(l.missing.join(" ")).toMatch(/no FX rate for CHF/);
  });
});

describe("compare", () => {
  const input = (id: string, q: QuoteExtraction, extra: Partial<CompareInput> = {}): CompareInput => {
    const norm = normalise(q, { supplierId: id, tables });
    return { supplierId: id, norm, landed: landedCost(norm, tables), injectionSignals: 0, unverifiedFields: 0, ...extra };
  };
  it("ranks complete suppliers before cheaper incomplete ones, then by cost, then by ID", () => {
    expect(rank([{ supplierId: "c", totalKobo: 10, complete: false }, { supplierId: "b", totalKobo: 50, complete: true }, { supplierId: "a", totalKobo: 50, complete: true }])).toEqual(["a", "b", "c"]);
  });
  it("flags gaps, expiry, injection and unit mismatches", () => {
    const cheap = quote();
    const dear = quote({ validUntil: field("2026-11-30") });
    dear.lines[0]!.unit = field("ctn");
    dear.lines[0]!.packSize = field("12");
    dear.freight = { state: "not_quoted" };
    const a = input("a", cheap);
    const b = input("b", dear, { injectionSignals: 1 });
    const kinds = (id: string) => flagsFor([a, b], "2026-11-26").filter((f) => f.supplierId === id).map((f) => f.kind);
    expect(kinds("b")).toEqual(expect.arrayContaining(["gap", "expiring", "injection", "quantity_mismatch"]));
    expect(kinds("a")).not.toContain("gap");
    expect(numericOf(b).complete).toBe(false);
  });
  it("picks the best eligible supplier per item and skips signalled quotes", () => {
    const a = input("a", quote(), { injectionSignals: 1 });
    const q = quote();
    q.lines[0]!.unitPrice = field("13.00");
    const b = input("b", q);
    expect(bestPerItem([a, b], "2026-11-26")).toEqual({ electronics: "b" });
  });
});

describe("shortlist and clarify", () => {
  it("sets, clears and undoes to the exact earlier state", () => {
    const s0 = { pumps: "a" };
    const set = applyShortlist(s0, { type: "set", item: "routers", supplierId: "b" });
    const clr = applyShortlist(set.state, { type: "clear", item: "pumps" });
    expect(clr.state).toEqual({ routers: "b" });
    expect(undoShortlist(undoShortlist(clr.state, clr.undo), set.undo)).toEqual(s0);
    expect(Object.hasOwn(undoShortlist(set.state, set.undo), "routers")).toBe(false);
  });
  it("never overwrites a person's choice automatically", () => {
    expect(autoOps({ routers: "a" }, { routers: "b", pumps: "b" })).toEqual([{ type: "set", item: "pumps", supplierId: "b" }]);
  });
  it("drafts an email naming only the supplier's own gaps", () => {
    const d = draftClarification({ supplierName: "Acme", contactEmail: "s@acme.example", missing: ['duty rate for "gadgets"', "freight", "insurance"], fileName: "acme.pdf" });
    expect(d.asks).toHaveLength(2);
    expect(d.body).toMatch(/freight/);
    expect(d.body).not.toMatch(/duty/);
    expect(d.to).toBe("s@acme.example");
  });
});
