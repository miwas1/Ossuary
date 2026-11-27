// Property tests for the code citation check (requirement 10, H1): a figure is verified only when the text at the
// cited place prints it whole. They try the mismatches P4-4 can't see, because P4-4 checks the model's snippet
// against the model's figure: a number inside a longer number, a quantity inside a longer quantity, another date,
// a line total offered as the unit price, and a figure from the wrong cell.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkField, snippetContains, type SourceAt } from "./citations.ts";
import type { Field } from "./schemas.ts";

const RUNS = { numRuns: 200 };
const lineRef = { kind: "line", line: 1 } as const;
const onLine = (text: string, snippet: string, line: string): [Field, SourceAt] => [{ text, ref: lineRef, snippet }, { lines: [line], context: line }];
const row = (cells: string[]): SourceAt => ({ lines: [cells.join(" | ")], cells: cells.map((value) => ({ value })), context: cells.join(" | ") });
const money = (cents: number) => `${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;

const digits = fc.stringMatching(/^[1-9][0-9]{0,2}$/);
const longer = fc.tuple(fc.integer({ min: 1, max: 99_999 }), fc.stringMatching(/^[0-9]{0,3}$/), fc.stringMatching(/^[0-9]{0,3}$/)).filter(([, a, b]) => a.length + b.length > 0);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fmtDate = (d: Date, style: number) => {
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  return [d.toISOString().slice(0, 10), `${String(day).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`, `${day} ${MONTHS[m - 1]!.slice(0, 3)} ${y}`, `${MONTHS[m - 1]} ${day}, ${y}`][style]!;
};
const dateArb = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 11, 31) }).map((t) => new Date(Math.floor(t / 86_400_000) * 86_400_000));

describe("the code citation check", () => {
  it("never finds a number inside a longer number", () => {
    // Feature: 04-exhume, Property P4-4: the code check matches a figure as a whole number, never as digits of a longer one.
    fc.assert(
      fc.property(longer, ([n, pre, post]) => {
        const figure = String(n);
        const printed = `${pre}${figure}${post}`;
        const line = `Steel rods | ${printed} | pcs | 12.50`;
        expect(checkField(...onLine(figure, figure, line))).toBe("unverified");
        expect(checkField(...onLine(figure, line, line))).toBe("unverified");
        expect(checkField(...onLine(printed, line, line))).toBe("code");
      }),
      RUNS,
    );
  });
  it("never finds a quantity with its unit inside a longer quantity", () => {
    // Feature: 04-exhume, Property P4-4: "5 kg" is not in "25 kg".
    fc.assert(
      fc.property(digits, digits, fc.constantFrom("kg", "pcs", "ctn", "tonne", "m"), (n, pre, unit) => {
        const line = `Rice | ${pre}${n} ${unit} | 0.85`;
        expect(snippetContains(line, `${n} ${unit}`)).toBe(false);
        expect(checkField(...onLine(`${n} ${unit}`, line, line))).toBe("unverified");
        expect(checkField(...onLine(`${pre}${n} ${unit}`, line, line))).toBe("code");
      }),
      RUNS,
    );
  });
  it("compares dates whole: day, month and year, in any printed style", () => {
    // Feature: 04-exhume, Property P4-4: a cited date matches only the same date, never one that shares its first number.
    fc.assert(
      fc.property(dateArb, dateArb, fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 3 }), (a, b, sa, sb) => {
        const line = `Valid until: ${fmtDate(b, sb)}`;
        const same = a.getTime() === b.getTime();
        expect(checkField(...onLine(fmtDate(a, sa), line, line))).toBe(same ? "code" : "unverified");
      }),
      RUNS,
    );
  });
  it("never takes a line total for the unit price, in a row or in a line of text", () => {
    // Feature: 04-exhume, Property P4-4: where a line prints both, a unit price is not satisfied by the line total.
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5000 }), fc.integer({ min: 1, max: 1_000_000 }), (qty, cents) => {
        fc.pre(cents !== 100 * qty * qty);
        const price = money(cents);
        const total = money(cents * qty);
        const opts = { role: "unitPrice" as const, quantity: String(qty) };
        const cells = ["Steel rods", String(qty), "pcs", price, total];
        const r = row(cells);
        const snippet = cells.join(" | ");
        expect(checkField({ text: total, ref: lineRef, snippet }, r, opts)).toBe("unverified");
        expect(checkField({ text: price, ref: lineRef, snippet }, r, opts)).toBe("code");
        const text = `Steel rods ${qty} pcs @ ${price} each, line total ${total}`;
        expect(checkField(...onLine(total, text, text), opts)).toBe("unverified");
        expect(checkField(...onLine(price, text, text), opts)).toBe("code");
      }),
      RUNS,
    );
  });
  it("uses the cell a reference names, not the rest of its row", () => {
    // Feature: 04-exhume, Property P4-4: a cell reference is verified only by what that cell holds.
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 3, maxLength: 6 }), fc.nat(), fc.nat(), (values, i, j) => {
        const cells = values.map(money);
        const at = i % cells.length;
        const other = j % cells.length;
        fc.pre(cells[at] !== cells[other]);
        const base = row(cells);
        const src: SourceAt = { ...base, cell: { value: cells[at]! } };
        const ref = { kind: "cell", sheet: "Quote", cell: "B2" } as const;
        expect(checkField({ text: cells[other]!, ref, snippet: cells.join(" | ") }, src)).toBe("unverified");
        expect(checkField({ text: cells[at]!, ref, snippet: cells.join(" | ") }, src)).toBe("code");
      }),
      RUNS,
    );
  });
});
