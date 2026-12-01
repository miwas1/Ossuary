// Display text shared by the screens and the routes.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { comparisonSummary, errorText, fieldLabel, flagText, listText, rateSnippetText, shareText, sizeText, tooLargeText, type SummaryInput } from "./format.ts";

const MB = 1024 * 1024;

describe("display text", () => {
  it("never shows an oversized file as the size of the limit", () => {
    expect(tooLargeText("big.pdf", 10 * MB + 1, 10 * MB)).toBe("big.pdf is 10.000001 MB, over the limit of 10 MB.");
    expect(sizeText(12.34 * MB, 10 * MB)).toBe("12.3 MB");
    fc.assert(
      fc.property(fc.integer({ min: 10 * MB + 1, max: 60 * MB }), (bytes) => sizeText(bytes, 10 * MB) !== sizeText(10 * MB)),
      { numRuns: 200 },
    );
  });
  it("says expiry in plain words", () => {
    expect(flagText("expiring", "valid for 0 more day(s)")).toBe("expires today");
    expect(flagText("expiring", "valid for 1 more day(s)")).toBe("valid for 1 more day");
    expect(flagText("expiring", "valid for 9 more day(s)")).toBe("valid for 9 more days");
    expect(flagText("expired", "expired 1 day(s) ago")).toBe("expired 1 day ago");
    expect(flagText("unverified", "2 figure(s) not yet verified")).toBe("2 figures not yet verified");
    expect(flagText("gap", "missing: freight")).toBe("missing: freight");
  });
  it("shows only the message of an error a route returned, whatever its shape", () => {
    // A failed task's error is an object: rendering it whole crashed the Upload screen (React #31).
    expect(errorText({ class: "ProviderError", message: "call for step \"extract\" failed" }, "fallback")).toBe('call for step "extract" failed');
    expect(errorText("plain words", "fallback")).toBe("plain words");
    expect(errorText(null, "fallback")).toBe("fallback");
    expect(errorText({ class: "X" }, "fallback")).toBe("fallback");
  });
  it("names extracted fields in words, never as paths", () => {
    expect(fieldLabel("lines.0.unitPrice")).toBe("Item 1: unit price");
    expect(fieldLabel("lines.2.packSize")).toBe("Item 3: pack size");
    expect(fieldLabel("lines.0.category")).toBe("Item 1: duty category");
    expect(fieldLabel("freight.amount")).toBe("Freight");
    expect(fieldLabel("insurance.amount")).toBe("Insurance");
    expect(fieldLabel("freight.currency")).toBe("Freight currency");
    expect(fieldLabel("other.1.amount")).toBe("Other charge 2: amount");
    expect(fieldLabel("leadTimeDays")).toBe("Lead time (days)");
    expect(fieldLabel("validUntil")).toBe("Valid until");
    for (const p of ["supplier", "currency", "incoterm", "paymentTerms", "lines.4.description", "other.0.name"]) expect(fieldLabel(p)).not.toMatch(/\.|[a-z][A-Z]/);
  });
  it("rewrites rate citations saved in basis points and kobo", () => {
    expect(rateSnippetText("textiles: 2000 bp of customs value (demo rates, not live, as of 2026-11-20)")).toBe("Duty on textiles: 20% of customs value (demo rates, not live, as of 2026-11-20)");
    expect(rateSnippetText("Port handling: 150 bp of goods (demo rates, not live, as of 2026-11-20)")).toBe("Port handling: 1.5% of goods (demo rates, not live, as of 2026-11-20)");
    expect(rateSnippetText("Clearing agent: 25000000 kobo fixed (demo rates, not live, as of 2026-11-20)")).toBe("Clearing agent: ₦250,000.00 fixed (demo rates, not live, as of 2026-11-20)");
    expect(rateSnippetText("1 GBP = 1960.00 NGN (demo rates, not live, as of 2026-11-20)")).toBe("1 GBP = ₦1,960.00 (demo rates, not live, as of 2026-11-20)");
    // Text already in words is left alone.
    expect(rateSnippetText("Duty on textiles: 20% of customs value (x)")).toBe("Duty on textiles: 20% of customs value (x)");
  });
  it("lists and shares in plain words", () => {
    expect(listText(["A"])).toBe("A");
    expect(listText(["A", "B"])).toBe("A and B");
    expect(listText(["A", "B", "C"])).toBe("A, B and C");
    expect(shareText(23_524_887, 1_417_301_227)).toBe("1.7%");
    expect(shareText(1, 1_000_000)).toBe("under 0.1%");
  });
});

describe("the comparison summary", () => {
  const sup = (supplierId: string, missing: string[] = [], unverified: string[] = [], injectionSignals: string[] = []) => ({ supplierId, missing, unverified, injectionSignals });
  // demo 1: three complete quotes.
  const clean: SummaryInput = {
    ranking: [
      { supplierId: "c", supplier: "Cobalt & Sons", totalKobo: 1_393_776_340, complete: true },
      { supplierId: "s", supplier: "Sandstone Industrial", totalKobo: 1_417_301_227, complete: true },
      { supplierId: "g", supplier: "Greystone Procurement", totalKobo: 1_563_075_138, complete: true },
    ],
    suppliers: [sup("c"), sup("s"), sup("g")],
  };
  it("names the cheapest complete quote and its margin over the next, from the code's totals", () => {
    const s = comparisonSummary(clean);
    expect(s.headline).toBe("Cobalt & Sons is the cheapest complete quote, at ₦13,937,763.40 landed.");
    expect(s.details).toEqual(["That is ₦235,248.87 (1.7%) less than the next complete quote, Sandstone Industrial at ₦14,173,012.27."]);
  });
  it("never calls an incomplete quote cheapest, even when its partial total is lower", () => {
    // demo 2: Harbourlight left freight out and its partial total is below the cheapest complete quote.
    const s = comparisonSummary({
      ranking: [
        { supplierId: "r", supplier: "Redcliff Distributors", totalKobo: 2_777_941_875, complete: true },
        { supplierId: "h", supplier: "Harbourlight Trading", totalKobo: 2_753_298_846, complete: false },
        { supplierId: "l", supplier: "Lantern Goods", totalKobo: 3_016_574_890, complete: false },
      ],
      suppliers: [sup("r"), sup("h", ["freight", "no validity date"]), sup("l", ["freight"])],
    });
    expect(s.headline).toBe("Redcliff Distributors is the cheapest complete quote, at ₦27,779,418.75 landed.");
    expect(s.details[0]).toBe("It is the only complete quote.");
    expect(s.details[1]).toBe("Harbourlight Trading shows ₦27,532,988.46, less than Redcliff Distributors, but it is incomplete (freight not quoted), so it can't be called cheapest until the missing figures are known.");
    expect(s.details[2]).toBe("Lantern Goods is incomplete (freight not quoted), so it is ranked after every complete quote.");
  });
  it("says when no quote is complete, and why each one is not", () => {
    const s = comparisonSummary({
      ranking: [
        { supplierId: "a", supplier: "A", totalKobo: 100, complete: false },
        { supplierId: "b", supplier: "B", totalKobo: 200, complete: false },
      ],
      suppliers: [sup("a", ["freight", "insurance"]), sup("b", [], ["lines.0.unitPrice"])],
    });
    expect(s.headline).toBe("No quote is complete yet, so none can be called cheapest.");
    expect(s.details).toEqual(["A is incomplete (freight and insurance not quoted), so it is ranked after every complete quote.", "B is incomplete (figures still to check), so it is ranked after every complete quote."]);
  });
  it("mentions an injection warning, and handles ties and a single quote", () => {
    const warned = comparisonSummary({ ...clean, suppliers: [sup("c"), sup("s"), sup("g", [], [], ["ranking-manipulation"])] });
    expect(warned.details.at(-1)).toBe("Greystone Procurement contained instruction-like text. It was ignored and can't change any figure or the ranking.");
    const tie = comparisonSummary({ ranking: [clean.ranking[0]!, { ...clean.ranking[1]!, totalKobo: clean.ranking[0]!.totalKobo }], suppliers: clean.suppliers });
    expect(tie.details).toEqual(["Sandstone Industrial costs exactly the same."]);
    expect(comparisonSummary({ ranking: [clean.ranking[0]!], suppliers: [sup("c")] }).details).toEqual(["It is the only quote."]);
    expect(comparisonSummary({ ranking: [], suppliers: [] }).headline).toBe("There are no quotes to compare.");
  });
  it("only ever names a complete quote as cheapest, whatever the totals", () => {
    // A missing charge never makes a supplier look cheap (D-142): the summary follows the ranking, never the raw totals.
    const row = fc.record({ supplierId: fc.uuid(), supplier: fc.stringMatching(/^[A-Z][a-z]{2,8}$/), totalKobo: fc.integer({ min: 1, max: 1e12 }), complete: fc.boolean() });
    fc.assert(
      fc.property(fc.uniqueArray(row, { minLength: 1, maxLength: 6, selector: (r) => r.supplierId }), (rows) => {
        const ranking = [...rows].sort((a, b) => Number(!a.complete) - Number(!b.complete) || a.totalKobo - b.totalKobo);
        const s = comparisonSummary({ ranking, suppliers: ranking.map((r) => sup(r.supplierId, r.complete ? [] : ["freight"])) });
        const best = ranking.find((r) => r.complete);
        if (best) expect(s.headline.startsWith(`${best.supplier} is the cheapest complete quote`)).toBe(true);
        else expect(s.headline).toMatch(/^No quote is complete/);
        for (const r of ranking.filter((x) => !x.complete)) expect(s.headline.startsWith(`${r.supplier} is`)).toBe(r.supplier === best?.supplier);
      }),
      { numRuns: 200 },
    );
  });
});
