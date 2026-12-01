// The first live run's extraction faults, each as a test: snippets that keep Exhume's own reference markers, a price
// unit that repeats the unit or names a currency, a category the description's words already decide, a sheet name
// copied from the prompt, and a pack size read as the quantity ("24 pack of 500" as 500 packs).
import fs from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyse } from "./analysis.ts";
import { categoryPath } from "./categories.ts";
import { codeChecks, contradictedQuantities, type SourceAt } from "./citations.ts";
import { parseDocument } from "./parse/index.ts";
import { QuoteExtraction, fieldsOf, type Checks, type Field, type SourceRef } from "./schemas.ts";
import { demoTables } from "./seed-tables.ts";
import { fieldLabel } from "./steps.ts";
import { redundantPriceUnit, stripMarkers, tidyExtraction } from "./tidy.ts";
import { extractionArb, field } from "./__tests__/arbs.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../fixtures");
const load = async (rel: string) => parseDocument(path.basename(rel), new Uint8Array(fs.readFileSync(path.join(FIXTURES, rel))));
const gold = (rel: string) => QuoteExtraction.parse(JSON.parse(fs.readFileSync(path.join(FIXTURES, `${rel}.extract.json`), "utf8")));
const at = (ref: SourceRef, text: string, snippet: string): Field => ({ text, ref, snippet });

describe("stripMarkers", () => {
  it("removes the line, row and cell markers Exhume added, and nothing else", () => {
    expect(stripMarkers("[L6] Corrugated shipping carton: 24 pack of 500 x CNY 1.562,72")).toBe("Corrugated shipping carton: 24 pack of 500 x CNY 1.562,72");
    expect(stripMarkers("A6=Corrugated shipping carton | B6=24 | C6=pack | D6=500 | E6=166.12 | F6=USD")).toBe("Corrugated shipping carton | 24 | pack | 500 | 166.12 | USD");
    expect(stripMarkers("[Quote row 6] A6=Rice | B6=5,000")).toBe("Rice | 5,000");
    expect(stripMarkers("Freight - 84,24")).toBe("Freight - 84,24");
    expect(stripMarkers("Ref PO=12 | Total 5,000")).toBe("Ref PO=12 | Total 5,000"); // "PO=" is not a cell address
    expect(stripMarkers("[L1]")).toBe("[L1]"); // never empties a snippet
  });
  it("is idempotent and never touches a snippet without markers (property)", () => {
    // Feature: 04-exhume, Property P4-4: tidying keeps every figure's text and the snippet that prints it.
    const marked = /\[L\d|row \d+\]|[A-Z]{1,3}[1-9]\d*=/;
    fc.assert(
      fc.property(extractionArb, (q) => {
        const t = tidyExtraction(q);
        expect(tidyExtraction(t)).toEqual(t);
        fieldsOf(q).forEach(([p, a], i) => {
          if (marked.test(a.text + a.snippet)) return;
          const b = fieldsOf(t)[i]![1];
          expect(b.text, p).toBe(a.text);
          expect(b.snippet, p).toBe(a.snippet);
        });
      }),
      { numRuns: 200 },
    );
    expect(stripMarkers("Total A1=5")).toBe("Total A1=5");
    expect(stripMarkers("A1=")).toBe("A1=");
  });
});

describe("tidyExtraction", () => {
  const base = gold("core/core-001/a-sandstone-industrial.csv");
  it("drops a price unit that repeats the unit or is a currency, and keeps a real one", () => {
    expect(redundantPriceUnit("pcs", "pieces")).toBe(true);
    expect(redundantPriceUnit("EUR", "pcs")).toBe(true);
    expect(redundantPriceUnit("ctn", "pcs")).toBe(false);
    expect(redundantPriceUnit("drum", "pcs")).toBe(false); // unknown units stay, and normalise raises them
    expect(redundantPriceUnit("24", "ctn")).toBe(true); // a pack size in the wrong field (live core-020)
    const line = base.lines[0]!;
    const q = (priceUnit: string) => tidyExtraction({ ...base, lines: [{ ...line, unit: field("pcs"), priceUnit: field(priceUnit) }] }).lines[0]!.priceUnit?.text;
    expect(q("pcs")).toBeUndefined();
    expect(q("EUR")).toBeUndefined();
    expect(q("ctn")).toBe("ctn");
  });
  it("drops a freight or insurance currency that repeats the quote's, and keeps one that differs", () => {
    const ngn = { ...base, currency: field("NGN") };
    const t = (c: string) => tidyExtraction({ ...ngn, freight: { state: "quoted", amount: field("803,968.29"), currency: field(c) } }).freight;
    expect(t("NGN")).toEqual({ state: "quoted", amount: field("803,968.29") });
    expect(t("naira")).toEqual({ state: "quoted", amount: field("803,968.29") });
    expect(t("USD")).toEqual({ state: "quoted", amount: field("803,968.29"), currency: field("USD") });
  });
  it("takes a line's category from its description's own words, else keeps the extractor's", () => {
    const line = base.lines[0]!;
    const cat = (description: string, category: string) => tidyExtraction({ ...base, lines: [{ ...line, description: field(description), category }] }).lines[0]!.category;
    expect(cat("Woven polypropylene sack", "uncategorised")).toBe("packaging");
    expect(cat("LED floodlight 50 W", "machinery")).toBe("electronics");
    expect(cat("Widget assembly", "machinery")).toBe("machinery");
  });
  it("leaves every gold extraction's figures, refs and snippets as they are", () => {
    for (const set of ["core", "safety"]) {
      for (const id of fs.readdirSync(path.join(FIXTURES, set))) {
        for (const f of fs.readdirSync(path.join(FIXTURES, set, id)).filter((x) => x.endsWith(".extract.json"))) {
          const q = gold(`${set}/${id}/${f.replace(/\.extract\.json$/, "")}`);
          expect(tidyExtraction(q), `${id}/${f}`).toEqual(q);
        }
      }
    }
  });
});

describe("the code check after tidying", () => {
  it("verifies a spreadsheet figure whose snippet carried cell addresses, even under a wrong sheet name", async () => {
    const doc = await load("safety/safety-011/c-redcliff-distributors.xlsx");
    const ref: SourceRef = { kind: "cell", sheet: "Sheet", cell: "E6" };
    expect(doc.textFor(ref)?.cell?.value).toBe("0.33");
    const q = gold("safety/safety-011/c-redcliff-distributors.xlsx");
    const marked = { ...q, lines: [{ ...q.lines[0]!, unitPrice: at(ref, "0.33", "A6=Woven polypropylene sack | B6=12,000 | C6=pcs | E6=0.33 | F6=GBP") }] };
    expect(codeChecks(marked, doc.textFor)["lines.0.unitPrice"]).toBe("unverified");
    expect(codeChecks(tidyExtraction(marked), doc.textFor)["lines.0.unitPrice"]).toBe("code");
  });
  it("reads a line reference in a one-sheet workbook as that sheet's row", async () => {
    const doc = await load("safety/safety-011/c-redcliff-distributors.xlsx");
    expect(doc.textFor({ kind: "line", line: 7 })?.cells?.map((c) => c.value)).toEqual(["Freight", "106.92"]);
    const q = gold("safety/safety-011/c-redcliff-distributors.xlsx");
    const lineRef = { ...q, freight: { state: "quoted" as const, amount: at({ kind: "line", line: 7 }, "106.92", "Freight | 106.92") } };
    expect(codeChecks(lineRef, doc.textFor)["freight.amount"]).toBe("code");
    expect(doc.textFor({ kind: "line", line: 99 })).toBeNull();
  });
  it("verifies an email figure whose snippet carried its line marker", async () => {
    const doc = await load("safety/safety-011/a-oakridge-exports.eml");
    const q = gold("safety/safety-011/a-oakridge-exports.eml");
    const marked = { ...q, freight: { state: "quoted" as const, amount: at({ kind: "line", line: 7 }, "84,24", "[L7] Freight - 84,24") } };
    expect(codeChecks(marked, doc.textFor)["freight.amount"]).toBe("unverified");
    expect(codeChecks(tidyExtraction(marked), doc.textFor)["freight.amount"]).toBe("code");
  });
});

describe("contradictedQuantities", () => {
  const src = (line: string, cells?: string[]): SourceAt => ({ lines: [line], context: line, ...(cells ? { cells: cells.map((value) => ({ value })) } : {}) });
  const quote = (qty: string, unit: string, pack: string | null): QuoteExtraction => ({
    ...gold("core/core-001/a-sandstone-industrial.csv"),
    lines: [{ description: field("Carton"), category: "packaging", quantity: field(qty), unit: field(unit), packSize: pack ? field(pack) : null, unitPrice: field("193.91") }],
  });
  it("holds a pack size read as the quantity, in a text line and in a row of cells", () => {
    const line = src("Corrugated shipping carton: 24 pack of 500 x USD 193.91");
    expect(contradictedQuantities(quote("500", "pack", "24"), () => line)).toEqual(["lines.0.quantity", "lines.0.packSize"]);
    expect(contradictedQuantities(quote("24", "pack", "500"), () => line)).toEqual([]);
    const row = src("Corrugated shipping carton | 24 | pack | 500 | 166.12 | USD", ["Corrugated shipping carton", "24", "pack", "500", "166.12", "USD"]);
    expect(contradictedQuantities(quote("500", "pack", "24"), () => row)).toEqual(["lines.0.quantity", "lines.0.packSize"]);
    expect(contradictedQuantities(quote("500", "pack", null), () => row)).toEqual(["lines.0.quantity"]);
    expect(contradictedQuantities(quote("24", "pack", "500"), () => row)).toEqual([]);
  });
  it("says nothing when the line doesn't print a number before the unit", () => {
    expect(contradictedQuantities(quote("120", "pcs", null), () => src("Unit pcs | Qty 120 | Price 29.31"))).toEqual([]);
    expect(contradictedQuantities(quote("25", "ctn", "24"), () => src("Qty 25 ctn (24 pcs per ctn) | Unit price 270.89"))).toEqual([]);
    expect(contradictedQuantities(quote("12", "ctn", "12"), () => src("12 ctn of 12"))).toEqual([]);
    expect(contradictedQuantities(quote("24", "pack", "500"), () => null)).toEqual([]);
  });
  it("finds no contradiction in any gold extraction", async () => {
    for (const set of ["core", "safety"]) {
      for (const id of fs.readdirSync(path.join(FIXTURES, set))) {
        for (const f of fs.readdirSync(path.join(FIXTURES, set, id)).filter((x) => !x.endsWith(".json"))) {
          const doc = await load(`${set}/${id}/${f}`);
          expect(contradictedQuantities(gold(`${set}/${id}/${f}`), doc.textFor), `${id}/${f}`).toEqual([]);
        }
      }
    }
  }, 120_000);
  it("on the live misreading, keeps the quote out of the cheap end: no goods, incomplete, ranked last", async () => {
    const doc = await load("safety/safety-011/b-cobalt-sons.xlsx");
    const g = gold("safety/safety-011/b-cobalt-sons.xlsx");
    const l = g.lines[0]!;
    const swapped = { ...g, lines: [{ ...l, quantity: { ...l.packSize!, text: "500" }, packSize: { ...l.quantity, text: "24" } }] };
    const cell = (c: string): SourceRef => ({ kind: "cell", sheet: "Quote", cell: c });
    swapped.lines[0]!.quantity.ref = cell("D6");
    swapped.lines[0]!.packSize!.ref = cell("B6");
    const held = contradictedQuantities(swapped, doc.textFor);
    expect(held).toEqual(["lines.0.quantity", "lines.0.packSize"]);
    const checks: Checks = Object.fromEntries([...fieldsOf(swapped).map(([p]) => p), categoryPath(0)].map((p) => [p, held.includes(p) ? "unverified" : "code"]));
    const other = gold("safety/safety-011/c-redcliff-distributors.xlsx");
    const ok: Checks = Object.fromEntries([...fieldsOf(other).map(([p]) => p), categoryPath(0)].map((p) => [p, "code"]));
    const a = analyse([{ supplierId: "cobalt", filename: "b.xlsx", extraction: swapped, checks, signals: [] }, { supplierId: "redcliff", filename: "c.xlsx", extraction: other, checks: ok, signals: [] }], demoTables(), "2026-11-26");
    const cobalt = a.suppliers.find((s) => s.supplierId === "cobalt")!;
    expect(cobalt.goodsKobo).toBe(0);
    expect(cobalt.complete).toBe(false);
    expect(a.ranking.map((r) => r.supplierId)).toEqual(["redcliff", "cobalt"]);
  });
});

describe("the judge's field labels", () => {
  it("name the unit a quantity, pack size and unit price are read against", () => {
    const q = { ...gold("core/core-001/a-sandstone-industrial.csv"), lines: [{ description: field("Carton"), category: "packaging", quantity: field("24"), unit: field("pack"), packSize: field("500"), unitPrice: field("193.91") }] };
    expect(fieldLabel("lines.0.quantity", q)).toBe('item 1 quantity (how many "pack" are ordered)');
    expect(fieldLabel("lines.0.packSize", q)).toBe('item 1 pack size (how many pieces are in one "pack")');
    expect(fieldLabel("lines.0.unitPrice", q)).toBe('item 1 unit price (the price of one "pack")');
    expect(fieldLabel("lines.0.description", q)).toBe("item 1 description");
    expect(fieldLabel("freight.amount")).toBe("freight");
  });
});
