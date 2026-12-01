// normalise and analyse: printed amounts in the document's own convention (M4), currency text (M3), negative
// quantities (L4), a price per another unit (the unit trap), and only verified figures in totals and citations (M7).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyse } from "./analysis.ts";
import { categoryPath } from "./categories.ts";
import { codeChecks } from "./citations.ts";
import { landedCost } from "./landed-cost.ts";
import { decimalMarkOf, figureKey, parseDecimal } from "./money.ts";
import { currencyOf, currencyInAmount, normalise } from "./normalise.ts";
import { parseDocument } from "./parse/index.ts";
import { QuoteExtraction, fieldsOf, type Checks } from "./schemas.ts";
import { demoTables } from "./seed-tables.ts";
import { extractionArb, field } from "./__tests__/arbs.ts";

const tables = demoTables();
const RUNS = { numRuns: 150 };
const valueOf = (text: string, mark?: "." | ",") => {
  const d = parseDecimal(text, mark);
  return d ? `${d.n}e-${d.scale}` : null;
};
function quote(over: Partial<QuoteExtraction> = {}): QuoteExtraction {
  return {
    supplier: field("Acme Ltd", 1, "Supplier"),
    currency: field("USD", 1, "Currency"),
    incoterm: field("FOB", 1, "Incoterm"),
    lines: [{ description: field("Wi-Fi router", 1, "Description"), category: "electronics", quantity: field("100", 1, "Qty"), unit: field("pcs", 1, "Unit"), packSize: null, unitPrice: field("12.50", 1, "Unit price") }],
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
const run = (q: QuoteExtraction, verified?: (p: string) => boolean) => landedCost(normalise(q, { supplierId: "a", tables, ...(verified ? { verified } : {}) }), tables);

describe("amounts as printed (M4)", () => {
  it("reads thousands separators and decimal marks in either convention, and three decimals after a lone '.' as decimals", () => {
    // Feature: 04-exhume, Property P4-1: amounts are read as the document prints them, so no figure is a thousand times off.
    fc.assert(
      fc.property(fc.integer({ min: 1000, max: 999_999_999 }), fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 999 }), fc.integer({ min: 0, max: 999 }), (whole, cents, small, milli) => {
        const us = whole.toLocaleString("en-US");
        const eu = us.replace(/,/g, ".");
        const c = String(cents).padStart(2, "0");
        const m = String(milli).padStart(3, "0");
        expect(valueOf(us)).toBe(`${whole}e-0`); // "1,250" is 1250
        expect(valueOf(`${us}.${c}`)).toBe(`${whole}${c}e-2`); // "1,250.00"
        expect(valueOf(`${eu},${c}`)).toBe(`${whole}${c}e-2`); // "1.250,00"
        expect(valueOf(eu, ",")).toBe(`${whole}e-0`); // "1.250" in a decimal-comma document
        expect(valueOf(`${small}.${m}`)).toBe(`${small}${m}e-3`); // "2.375" is 2.375, never 2375
        expect(valueOf(`${small}.${m}`, ",")).toBe(`${small}${m}e-0`); // unless the document's decimal mark is ","
        expect(valueOf(`${small},${m}`, ",")).toBe(`${small}${m}e-3`);
        expect(valueOf(`${us}.${m}`)).toBe(`${whole}${m}e-3`); // mixed: the last mark is the decimal
      }),
      RUNS,
    );
  });
  it("finds a document's decimal mark from its unambiguous figures", () => {
    expect(decimalMarkOf(["2.400", "3,18", "1.234,56"])).toBe(",");
    expect(decimalMarkOf(["2,400", "3.18"])).toBe(".");
    expect(decimalMarkOf(["2.400", "1,250"])).toBeUndefined();
    expect(figureKey("2.375")).toBe("2.375");
  });
  it("reads a decimal-comma quote's '2.400 kg' as 2,400 kg, and a decimal-point quote's '2.375' price as 2.375", () => {
    const eu = quote({ currency: field("EUR"), lines: [{ ...quote().lines[0]!, quantity: field("2.400"), unit: field("kg"), unitPrice: field("3,18") }], freight: { state: "quoted", amount: field("100,00") }, insurance: { state: "quoted", amount: field("12,50") } });
    expect(normalise(eu, { supplierId: "a", tables }).lines[0]!.qty).toEqual({ n: 2400n, d: 1n });
    const us = quote({ lines: [{ ...quote().lines[0]!, unitPrice: field("2.375") }] });
    // 100 x 2.375 USD = 237.50 USD = 36,812,500 kobo at 1,550.
    expect(normalise(us, { supplierId: "a", tables }).lines[0]!.goodsKobo).toBe(36_812_500);
  });
});

describe("currency text (M3)", () => {
  it("maps common signs and prefixes to ISO codes, and an ambiguous sign only to the quote's own currency", () => {
    const cases: [string, string | null, string | null][] = [
      ["HK$", null, "HKD"], ["US$", null, "USD"], ["A$", null, "AUD"], ["C$", null, "CAD"], ["S$", null, "SGD"], ["NZ$", null, "NZD"],
      ["€", null, "EUR"], ["£", null, "GBP"], ["₦", null, "NGN"], ["RMB", null, "CNY"], ["rmb", null, "CNY"], ["CN¥", null, "CNY"], ["JP¥", null, "JPY"],
      ["usd", null, "USD"], ["Hong Kong dollars", null, "HKD"], ["naira", null, "NGN"],
      ["$", "USD", "USD"], ["$", "EUR", null], ["¥", "JPY", "JPY"], ["¥", "CNY", "CNY"], ["¥", "USD", null], ["XYZ", null, null], ["zorkmids", "USD", null],
    ];
    for (const [text, hint, want] of cases) expect(currencyOf(text, hint), `${text} (${hint})`).toBe(want);
    expect(currencyInAmount("HK$ 50.00", "USD")).toEqual({ code: "HKD" });
    expect(currencyInAmount("50.00", "USD")).toBeNull();
    expect(currencyInAmount("$50.00", "EUR")).toEqual({ code: null });
  });
  it("never counts a charge in text it can't read as the quote's currency", () => {
    const hk = run(quote({ freight: { state: "quoted", amount: field("50.00"), currency: field("HK$") } }));
    expect(hk.freight.state).toBe("uncounted");
    expect(hk.missing).not.toContain("freight"); // quoted, so never asked for again: the missing rate is ours
    expect(hk.missing).toContain("freight: no FX rate for HKD");
    const inline = run(quote({ freight: { state: "quoted", amount: field("HK$ 50.00") } }));
    expect(inline.missing).toContain("freight: no FX rate for HKD");
    const unknown = run(quote({ freight: { state: "quoted", amount: field("50.00"), currency: field("zorkmids") } }));
    expect(unknown.complete).toBe(false);
    expect(unknown.missing).toContain("freight: the currency isn't recognised");
    const rmb = run(quote({ currency: field("RMB") }));
    expect(rmb.complete).toBe(true);
    expect(normalise(quote({ currency: field("RMB") }), { supplierId: "a", tables }).currency).toBe("CNY");
  });
});

describe("quantities and units", () => {
  it("treats a negative or zero quantity as a gap, never as zero goods counted complete (L4)", () => {
    for (const q of ["-10", "0"]) {
      const l = run(quote({ lines: [{ ...quote().lines[0]!, quantity: field(q) }] }));
      expect(l.lines[0]!.goodsKobo).toBeNull();
      expect(l.complete).toBe(false);
      expect(l.missing).toContain("line 1: the quantity isn't a positive number");
    }
  });
  it("prices a quantity in pieces at a per-carton price through the pack size (the unit trap)", () => {
    const line = { ...quote().lines[0]!, quantity: field("600"), unit: field("pcs"), packSize: field("24"), unitPrice: field("300.00"), priceUnit: field("ctn") };
    const l = run(quote({ lines: [line] }));
    // 600 pcs = 25 cartons of 24; 25 x 300.00 USD = 7,500.00 USD = 1,162,500,000 kobo at 1,550.
    expect(l.lines[0]!.goodsKobo).toBe(1_162_500_000);
    expect(l.complete).toBe(true);
    const wrong = run(quote({ lines: [{ ...line, priceUnit: field("kg") }] }));
    expect(wrong.lines[0]!.goodsKobo).toBeNull();
    expect(wrong.missing).toContain("line 1: the price unit can't be converted to the quantity's unit");
  });
});

describe("pack sizes", () => {
  it("keeps a fully costed line complete without a pack size, and needs one only when the price is for another unit", () => {
    // "12 | ctn | 4 | 757,35" read without its pack size: 12 cartons at 757.35 a carton is still the whole cost.
    const ctn = { ...quote().lines[0]!, quantity: field("12"), unit: field("ctn"), packSize: null, unitPrice: field("300.00") };
    const l = run(quote({ lines: [ctn] }));
    expect(l.lines[0]!.goodsKobo).toBe(558_000_000);
    expect(l.complete).toBe(true);
    const per = run(quote({ lines: [{ ...ctn, unit: field("ctn"), priceUnit: field("pcs") }] }));
    expect(per.lines[0]!.goodsKobo).toBeNull();
    expect(per.missing).toContain("line 1: the unit needs a pack size to convert to a base unit");
  });
  it("counts no goods against a unit that isn't verified", () => {
    const line = { ...quote().lines[0]!, quantity: field("500"), unit: field("pcs") };
    const l = run(quote({ lines: [line] }), (p) => p !== "lines.0.unit");
    expect(l.lines[0]!.goodsKobo).toBeNull();
    expect(l.complete).toBe(false);
    expect(l.missing).toContain("line 1: unit not verified");
  });
});

describe("only verified figures count (M7, M6)", () => {
  it("leaves an unverified figure out of the totals, out of the citations, and marks its supplier incomplete", () => {
    // Feature: 04-exhume, Property P4-4: no figure the view cites, and no kobo in a total, comes from an unverified field.
    fc.assert(
      fc.property(fc.array(extractionArb, { minLength: 1, maxLength: 3 }), fc.array(fc.nat(), { maxLength: 5 }), (qs, picks) => {
        const docs = qs.map((q, i) => {
          const paths = [...fieldsOf(q).map(([p]) => p), ...q.lines.map((_, j) => categoryPath(j))];
          const off = new Set(picks.map((k) => paths[k % paths.length]!));
          const checks: Checks = Object.fromEntries(paths.map((p) => [p, off.has(p) ? "unverified" : "code"]));
          return { supplierId: `s${i}`, filename: `f${i}.csv`, extraction: q, checks, signals: [], off };
        });
        const a = analyse(docs, tables, "2026-11-26");
        for (const d of docs) {
          const s = a.suppliers.find((x) => x.supplierId === d.supplierId)!;
          if (d.off.size > 0) expect(s.complete).toBe(false);
          const landed = run(d.extraction, (p) => !d.off.has(p));
          d.extraction.lines.forEach((_, j) => {
            // Any figure that says what is priced (quantity, unit, price, pack size, price unit, currency) keeps the goods out.
            if (["quantity", "unit", "unitPrice", "packSize", "priceUnit", "currency"].some((k) => d.off.has(`lines.${j}.${k}`))) expect(landed.lines[j]!.goodsKobo).toBeNull();
            if (d.off.has(categoryPath(j)) && landed.lines[j]!.duty.state !== "included") expect(landed.lines[j]!.duty.state).toBe("unverified");
          });
          for (const k of ["freight", "insurance"] as const) if (d.off.has(`${k}.amount`)) expect(landed[k].state).toBe("unverified");
          d.extraction.other.forEach((_, j) => d.off.has(`other.${j}.amount`) && expect(landed.other[j]!.kobo).toBeNull());
          expect(s.totalKobo).toBe(landed.totalKobo);
          const verified = fieldsOf(d.extraction).filter(([p]) => !d.off.has(p)).map(([, f]) => f);
          const col = a.view.suppliers.find((c) => c.supplierId === d.supplierId)!;
          for (const cell of col.cells) for (const c of cell.cites) if (c.docId !== "assumptions") expect(verified.some((f) => f.text === c.figure && f.snippet === c.snippet), `${cell.id} cites an unverified figure`).toBe(true);
        }
      }),
      RUNS,
    );
  });
});

describe("the automatic shortlist (M1)", () => {
  const load = async (set: string, id: string) => {
    const dir = path.resolve(import.meta.dirname, "../../fixtures", set, id);
    const docs = [];
    for (const f of fs.readdirSync(dir).filter((x) => !x.endsWith(".json")).sort()) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(dir, f)));
      const q = QuoteExtraction.parse(JSON.parse(fs.readFileSync(path.join(dir, `${f}.extract.json`), "utf8")));
      docs.push({ supplierId: createHash("sha256").update(bytes).digest("hex").slice(0, 12), filename: f, extraction: q, checks: codeChecks(q, (await parseDocument(f, bytes)).textFor), signals: [] });
    }
    return docs;
  };
  it("picks the cheapest supplier once its own fees are counted: on core-014, Lantern Goods over Oakridge Exports", { timeout: 60_000 }, async () => {
    const a = analyse(await load("core", "core-014"), tables, "2026-11-26");
    expect(a.ranking[0]!.supplier).toBe("Lantern Goods");
    const picked = new Set(Object.values(a.best));
    expect([...picked].map((id) => a.suppliers.find((s) => s.supplierId === id)!.supplier)).toEqual(["Lantern Goods"]);
  });
  it("never picks an expired quote, however cheap", { timeout: 60_000 }, async () => {
    const docs = [
      { supplierId: "cheap", filename: "a.csv", extraction: quote({ validUntil: field("2026-11-20") }), checks: {}, signals: [] },
      { supplierId: "dear", filename: "b.csv", extraction: quote({ lines: [{ ...quote().lines[0]!, unitPrice: field("13.00") }] }), checks: {}, signals: [] },
    ].map((d) => ({ ...d, checks: Object.fromEntries([...fieldsOf(d.extraction).map(([p]) => [p, "code"]), [categoryPath(0), "code"]]) as Checks }));
    const a = analyse(docs, tables, "2026-11-26");
    expect(a.ranking[0]!.supplierId).toBe("cheap");
    expect(a.best).toEqual({ electronics: "dear" });
  });
});

describe("what the Comparison screen prints", () => {
  const allChecked = (q: QuoteExtraction): Checks => Object.fromEntries([...fieldsOf(q).map(([p]) => p), ...q.lines.map((_, j) => categoryPath(j))].map((p) => [p, "code" as const]));
  const viewOf = (q: QuoteExtraction) => {
    const a = analyse([{ supplierId: "s", filename: "q.pdf", extraction: q, checks: allChecked(q), signals: [] }], tables, "2026-11-26");
    return a.view.suppliers[0]!.cells;
  };
  it("shows a quoted unit price with its currency, in one number style, and cites the quote's own text", () => {
    const eu = quote({ currency: field("EUR"), lines: [{ ...quote().lines[0]!, quantity: field("2.400"), unit: field("kg"), unitPrice: field("805.876,92") }], freight: { state: "quoted", amount: field("100,00") }, insurance: { state: "quoted", amount: field("12,50") } });
    const cells = viewOf(eu);
    const price = cells.find((c) => c.id === "line.0.unitPrice")!;
    expect(price.display).toBe("EUR 805,876.92 per kg");
    expect(price.cites[0]!.figure).toBe("805.876,92");
    expect(cells.find((c) => c.id === "line.0.quantity")!.display).toBe("2,400 kg");
    const us = viewOf(quote({ lines: [{ ...quote().lines[0]!, unitPrice: field("0.125") }] }));
    // Never rounded to the currency's cents: the figure is shown as quoted.
    expect(us.find((c) => c.id === "line.0.unitPrice")!.display).toBe("USD 0.125 per pcs");
    const gbp = viewOf(quote({ currency: field("GBP"), lines: [{ ...quote().lines[0]!, unitPrice: field("387.31"), priceUnit: field("ctn"), packSize: field("24") }] }));
    expect(gbp.find((c) => c.id === "line.0.unitPrice")!.display).toBe("GBP 387.31 per ctn");
  });
  it("cites workspace rates in words: a percentage and naira, never basis points or kobo", () => {
    const cells = viewOf(quote());
    const snippets = cells.flatMap((c) => c.cites.filter((x) => x.docId === "assumptions").map((x) => x.snippet));
    expect(snippets).toContain("Duty on electronics: 10% of customs value (demo rates, not live, as of 2026-11-20)");
    expect(snippets).toContain("Port handling: 1.5% of goods (demo rates, not live, as of 2026-11-20)");
    expect(snippets).toContain("Clearing agent: ₦250,000.00 fixed (demo rates, not live, as of 2026-11-20)");
    expect(snippets).toContain("1 USD = ₦1,550.00 (demo rates, not live, as of 2026-11-20)");
    for (const s of snippets) expect(s).not.toMatch(/\bbp\b|kobo/);
  });
});
