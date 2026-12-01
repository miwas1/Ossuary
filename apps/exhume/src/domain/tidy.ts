// tidy (code): what the extractor returned, made consistent before any check runs. Pure: no I/O.
// - Snippets lose the reference markers the extractor was shown ("[L6] ", "[Quote row 6] ", "B6="): they are our
//   own annotations, not the document's text, and a snippet that keeps them can never pass the code citation check,
//   which sends every figure of the quote to the judge and, when that one call fails, leaves the whole quote out.
// - A price unit that is the line's own unit, a currency or a bare number says nothing and is dropped, and so is a
//   freight or insurance currency that repeats the quote's own.
// - A line's duty category follows its description's own words where they name exactly one category (M6); the
//   category is still verified only once that description is (categories.ts).
// Nothing here reads a number, so no figure can change; it never adds a field the extractor didn't return.
import { categoryFromText } from "./categories.ts";
import { currencyOf } from "./normalise.ts";
import type { Field, QuoteExtraction } from "./schemas.ts";
import { normaliseUnit } from "./units.ts";

const LINE_MARK = /\[L\d{1,6}\][ \t]*/g;
const ROW_MARK = /\[[^\]\n]{1,40} row \d{1,7}\][ \t]*/g;
/** "B6=" before a cell's value, as the spreadsheet text shows the extractor ("A6=Rice | B6=5,000"). */
const CELL = /^[A-Z]{1,3}[1-9]\d{0,6}=/;

/** A snippet or printed value without the reference markers Exhume added to the text it showed the extractor. */
export function stripMarkers(text: string): string {
  let out = text.replace(LINE_MARK, "").replace(ROW_MARK, "");
  // Cell addresses only in the row form, where every " | " part starts with one: "Total A1=5" is left alone.
  const parts = out.split(" | ");
  if (parts.every((p) => CELL.test(p.trimStart()))) out = parts.map((p) => p.trimStart().replace(CELL, "")).join(" | ");
  return out === text ? text : out.trim() || text;
}
const clean = (f: Field): Field => ({ ...f, text: stripMarkers(f.text), snippet: stripMarkers(f.snippet) });
const cleanOpt = <T extends Field | null | undefined>(f: T): T => (f ? (clean(f) as T) : f);

/**
 * True when a price unit adds nothing: it is the quantity's own unit, a currency printed where a unit belongs, or a
 * bare number (a pack size put in the wrong field). Any other text is kept, and normalise raises it if unknown.
 */
export function redundantPriceUnit(priceUnit: string, unit: string): boolean {
  const p = normaliseUnit(priceUnit);
  if (p) return p === normaliseUnit(unit);
  return !/\p{L}/u.test(priceUnit) || currencyOf(priceUnit) !== null;
}
/** True when a charge's own currency field only repeats the quote's currency, which an amount defaults to anyway. */
const sameCurrency = (field: Field | undefined, quote: Field): boolean => !!field && currencyOf(stripMarkers(field.text)) !== null && currencyOf(stripMarkers(field.text)) === currencyOf(stripMarkers(quote.text));

export function tidyExtraction(q: QuoteExtraction): QuoteExtraction {
  // A freight or insurance currency that repeats the quote's is dropped: the amount is in the quote's currency either
  // way, and the extractor often cites it from a row that doesn't print it, which only ever left the charge unverified.
  const charge = (c: QuoteExtraction["freight"]): QuoteExtraction["freight"] => {
    if (c.state !== "quoted") return c;
    const { currency, ...rest } = c;
    return { ...rest, amount: clean(c.amount), ...(currency && !sameCurrency(currency, q.currency) ? { currency: clean(currency) } : {}) };
  };
  return {
    ...q,
    supplier: clean(q.supplier),
    currency: clean(q.currency),
    incoterm: cleanOpt(q.incoterm),
    lines: q.lines.map((l) => {
      const { priceUnit, currency, ...rest } = l;
      const description = clean(l.description);
      const keep = priceUnit && !redundantPriceUnit(stripMarkers(priceUnit.text), stripMarkers(l.unit.text));
      return {
        ...rest,
        description,
        category: categoryFromText(description.text) ?? l.category,
        quantity: clean(l.quantity),
        unit: clean(l.unit),
        packSize: cleanOpt(l.packSize),
        unitPrice: clean(l.unitPrice),
        ...(keep ? { priceUnit: clean(priceUnit) } : {}),
        ...(currency ? { currency: clean(currency) } : {}),
      };
    }),
    freight: charge(q.freight),
    insurance: charge(q.insurance),
    other: q.other.map((o) => ({ name: clean(o.name), amount: clean(o.amount) })),
    leadTimeDays: cleanOpt(q.leadTimeDays),
    validUntil: cleanOpt(q.validUntil),
    paymentTerms: cleanOpt(q.paymentTerms),
  };
}
