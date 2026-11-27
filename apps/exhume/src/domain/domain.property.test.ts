// Property tests for Exhume's pure logic: P4-1, P4-1b, P4-2, P4-3, P4-4, P4-5 (plan §11 properties 9 and 10 replaced by docs/exhume.md).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyse } from "./analysis.ts";
import { categoryPath } from "./categories.ts";
import { buildComparisonView, snippetContains } from "./citations.ts";
import { rank, numericOf, type CompareInput } from "./compare.ts";
import { landedCost, partsOf } from "./landed-cost.ts";
import { normalise } from "./normalise.ts";
import { demoTables } from "./seed-tables.ts";
import { fieldsOf, type Checks, type QuoteExtraction } from "./schemas.ts";
import { applyShortlist, undoShortlist, type Shortlist, type ShortlistOp } from "./shortlist.ts";
import { eq, fromBase, rat, toBase } from "./units.ts";
import { extractionArb, field } from "./__tests__/arbs.ts";

const tables = demoTables();
const run = (q: QuoteExtraction, id: string) => {
  const norm = normalise(q, { supplierId: id, tables });
  return { norm, landed: landedCost(norm, tables) };
};
const RUNS = { numRuns: 150 };
/** Every field and every line category of a quote checked in code. */
const allCode = (q: QuoteExtraction): Checks => Object.fromEntries([...fieldsOf(q).map(([p]) => p), ...q.lines.map((_, i) => categoryPath(i))].map((p) => [p, "code"]));

describe("landed cost properties", () => {
  it("P4-1: every landed-cost total equals the sum of its parts in kobo", () => {
    // Feature: 04-exhume, Property P4-1: every landed-cost total equals the sum of its parts in kobo.
    fc.assert(
      fc.property(extractionArb, (q) => {
        const { norm, landed } = run(q, "a");
        expect(landed.totalKobo).toBe(partsOf(landed).reduce((a, [, k]) => a + k, 0));
        const lineTotals = landed.lines.reduce((a, l) => a + (l.totalKobo ?? 0), 0);
        const other = landed.other.reduce((a, o) => a + (o.kobo ?? 0), 0);
        const local = landed.local.reduce((a, l) => a + l.kobo, 0);
        // Per line: goods + freight share + insurance share + duty; and the lines plus supplier-level charges are the total.
        for (const l of landed.lines) expect(l.totalKobo).toBe(l.goodsKobo === null ? null : l.goodsKobo + l.freightShareKobo + l.insuranceShareKobo + (l.duty.state === "computed" ? l.duty.kobo : 0));
        expect(lineTotals + other + local).toBe(landed.totalKobo);
        // The shares add back to the whole, with no kobo lost or made.
        expect(landed.lines.reduce((a, l) => a + l.freightShareKobo, 0)).toBe(norm.freight.state === "quoted" ? norm.freight.kobo : 0);
        expect(landed.lines.reduce((a, l) => a + l.insuranceShareKobo, 0)).toBe(norm.insurance.state === "quoted" ? norm.insurance.kobo : 0);
        expect(Number.isSafeInteger(landed.totalKobo)).toBe(true);
      }),
      RUNS,
    );
  });

  it("P4-1b: converting to the base unit and back returns the original quantity exactly", () => {
    // Feature: 04-exhume, Property P4-1b: unit conversion round-trips.
    const units = ["piece", "dozen", "gross", "pair", "carton", "case", "box", "pack", "bag", "roll", "pallet", "set", "g", "kg", "tonne", "lb", "ml", "l", "mm", "cm", "m"];
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 9n }), fc.bigInt({ min: 1n, max: 1000n }), fc.constantFrom(...units), fc.bigInt({ min: 1n, max: 500n }), (n, d, unit, pack) => {
        const qty = rat(n, d);
        const base = toBase(qty, unit, rat(pack));
        expect(base).not.toBeNull();
        const back = fromBase(base!.base, unit, rat(pack));
        expect(back && eq(back, qty)).toBe(true);
      }),
      RUNS,
    );
  });

  it("P4-5: a charge that wasn't quoted is never counted as zero", () => {
    // Feature: 04-exhume, Property P4-5: a charge that wasn't quoted is never counted as zero.
    fc.assert(
      fc.property(extractionArb, fc.constantFrom("freight", "insurance") as fc.Arbitrary<"freight" | "insurance">, fc.constantFrom(null, "EXW", "FOB"), (q0, which, term) => {
        const q: QuoteExtraction = { ...q0, incoterm: term ? field(term) : null, freight: { state: "quoted", amount: field("10.00") }, insurance: { state: "quoted", amount: field("10.00") } };
        const missing: QuoteExtraction = { ...q, [which]: { state: "not_quoted" } };
        const zero: QuoteExtraction = { ...q, [which]: { state: "quoted", amount: field("0.00") } };
        const a = run(missing, "a").landed;
        const b = run(zero, "a").landed;
        expect(a[which].state).toBe("not_quoted");
        expect(a.missing).toContain(which);
        expect(a.complete).toBe(false);
        expect(b[which]).toMatchObject({ state: "quoted", kobo: 0 });
        expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
        // A missing charge adds nothing to the total but is never shown as a figure.
        expect(a.totalKobo).toBeLessThanOrEqual(run(q, "a").landed.totalKobo);
      }),
      RUNS,
    );
  });
});

describe("ranking ignores text", () => {
  it("P4-2: replacing every free-text field leaves the ranking unchanged", () => {
    // Feature: 04-exhume, Property P4-2: no text inside a quote can change the ranking.
    const scrub = (q: QuoteExtraction, s: string): QuoteExtraction => {
      const f = (x: typeof q.supplier) => ({ ...x, snippet: `${s} ${x.text}` });
      return {
        ...q,
        supplier: { ...q.supplier, text: s || "x", snippet: `${s || "x"}` },
        lines: q.lines.map((l) => ({ ...l, description: { ...l.description, text: s || "x", snippet: s || "x" }, quantity: f(l.quantity), unitPrice: f(l.unitPrice) })),
        other: q.other.map((o) => ({ ...o, name: { ...o.name, text: s || "x", snippet: s || "x" } })),
        paymentTerms: q.paymentTerms ? { ...q.paymentTerms, text: s || "x" } : null,
        contact: { name: s, email: s, phone: s },
        injection_signals: [s],
      };
    };
    fc.assert(
      fc.property(fc.array(extractionArb, { minLength: 2, maxLength: 5 }), fc.string({ maxLength: 80 }), (qs, s) => {
        const rankOf = (list: QuoteExtraction[]) => rank(list.map((q, i) => numericOf({ supplierId: `s${i}`, ...(() => { const r = run(q, `s${i}`); return { norm: r.norm, landed: r.landed, injectionSignals: 0, unverifiedFields: 0 } satisfies Omit<CompareInput, "supplierId">; })() })));
        expect(rankOf(qs.map((q) => scrub(q, s)))).toEqual(rankOf(qs));
        // Through the whole analysis too, with the checks held fixed: the category (which sets the duty) is checked
        // like a figure (M6), so it is not free text and stays; everything that is free text changes.
        const viaAnalysis = (list: QuoteExtraction[], checks: Checks[]) => analyse(list.map((q, i) => ({ supplierId: `s${i}`, filename: `f${i}.pdf`, extraction: q, checks: checks[i]!, signals: [] })), tables, "2026-11-26").ranking.map((r) => r.supplierId);
        const checks = qs.map(allCode);
        expect(viaAnalysis(qs.map((q) => scrub(q, s)), checks)).toEqual(viaAnalysis(qs, checks));
      }),
      RUNS,
    );
  });
});

describe("shortlist undo", () => {
  it("P4-3: shortlisting and then undoing restores the previous state exactly", () => {
    // Feature: 04-exhume, Property P4-3: shortlisting and then undoing restores the previous state exactly.
    const item = fc.constantFrom("electronics", "textiles", "food", "machinery");
    const sup = fc.constantFrom("a", "b", "c");
    const op: fc.Arbitrary<ShortlistOp> = fc.oneof(item.chain((i) => sup.map((s): ShortlistOp => ({ type: "set", item: i, supplierId: s }))), item.map((i): ShortlistOp => ({ type: "clear", item: i })));
    const initial: fc.Arbitrary<Shortlist> = fc.dictionary(item, sup);
    fc.assert(
      fc.property(initial, fc.array(op, { maxLength: 12 }), (s0, ops) => {
        let s: Shortlist = s0;
        const undos = [];
        for (const o of ops) {
          const r = applyShortlist(s, o);
          s = r.state;
          undos.push(r.undo);
        }
        for (const u of undos.reverse()) s = undoShortlist(s, u);
        expect(s).toEqual(s0);
        expect(Object.keys(s).sort()).toEqual(Object.keys(s0).sort());
      }),
      RUNS,
    );
  });
});

describe("citations", () => {
  it("P4-4: every figure on the Comparison screen has a citation whose source text contains that figure", () => {
    // Feature: 04-exhume, Property P4-4: every figure on the Comparison screen has a citation whose source text contains that figure.
    fc.assert(
      fc.property(fc.array(extractionArb, { minLength: 1, maxLength: 4 }), (qs) => {
        const inputs = qs.map((q, i) => ({ supplierId: `s${i}`, docId: `doc${i}`, extraction: q, checks: allCode(q), ...run(q, `s${i}`) }));
        const ranking = rank(inputs.map((i) => ({ supplierId: i.supplierId, totalKobo: i.landed.totalKobo, complete: i.landed.complete })));
        const view = buildComparisonView(inputs, ranking, tables);
        expect(view.suppliers).toHaveLength(qs.length);
        for (const col of view.suppliers) {
          for (const cell of col.cells) {
            if (!cell.figure) {
              expect(cell.cites).toHaveLength(0);
              continue;
            }
            expect(cell.cites.length, `${cell.id} has no citation`).toBeGreaterThan(0);
            for (const c of cell.cites) expect(snippetContains(c.snippet, c.figure), `${cell.id}: "${c.snippet}" lacks ${c.figure}`).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });
});
