// The shortlist store on PGlite: operations at once keep the log and the state together (P4-3), a manual choice
// must name a supplier and an item of the comparison, and the automatic step's undo only undoes its picks that a
// person hasn't since changed (M2).
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { deps } from "../deps.ts";
import { demoTables } from "../seed-tables.ts";
import { applyShortlist, type Shortlist } from "../shortlist.ts";
import type { QuoteExtraction } from "../schemas.ts";
import { field } from "../__tests__/arbs.ts";
import { getShortlist, saveComparison, shortlistOp, undoActor, undoLatestShortlist } from "./index.ts";

const quoteOf = (categories: string[]): QuoteExtraction => ({
  supplier: field("Acme"),
  currency: field("USD"),
  incoterm: null,
  lines: categories.map((c) => ({ description: field(c), category: c, quantity: field("1"), unit: field("pcs"), packSize: null, unitPrice: field("1.00") })),
  freight: { state: "not_quoted" },
  insurance: { state: "not_quoted" },
  other: [],
  leadTimeDays: null,
  validUntil: null,
  paymentTerms: null,
  injection_signals: [],
});
const ITEMS = ["electronics", "textiles", "food", "machinery", "furniture", "packaging", "chemicals"];
async function comparison(id: string) {
  const db = await (await deps()).db();
  const doc = (supplierId: string, cats: string[]) => ({ supplierId, sha256: `${id}-${supplierId}`.padEnd(64, "0"), blobKey: `quotes/${id}-${supplierId}`, filename: `${supplierId}.csv`, mime: null, kind: "csv", signals: [], extraction: quoteOf(cats), checks: {} });
  await saveComparison(db, { id, workspaceId: "ws", taskId: id, today: "2026-11-26", tables: demoTables(), status: "ready", result: {}, docs: [doc("A", ITEMS), doc("B", ITEMS), doc("C", ["food"])] });
  return db;
}
const log = async (id: string) => (await (await (await deps()).db()).execute((await import("@ossuary/skeleton")).sql`select seq, item, before_supplier, after_supplier, undone from exhume.shortlist_log where comparison_id = ${id} order by seq`));

describe("shortlist store", () => {
  it("keeps the log and the state together when operations run at once (P4-3)", { timeout: 60_000 }, async () => {
    const db = await comparison("st-race");
    const ops = ITEMS.flatMap((item, i) => [{ type: "set" as const, item, supplierId: i % 2 ? "A" : "B" }, { type: "set" as const, item, supplierId: "A" }]);
    const results = await Promise.allSettled(ops.map((op) => shortlistOp(db, "st-race", op, "person")));
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const entries = await log("st-race");
    expect(entries.map((e) => Number(e.seq))).toEqual(ops.map((_, i) => i + 1));
    // Replaying the log from nothing gives the stored state exactly.
    let replay: Shortlist = {};
    for (const e of entries) replay = applyShortlist(replay, e.after_supplier === null ? { type: "clear", item: String(e.item) } : { type: "set", item: String(e.item), supplierId: String(e.after_supplier) }).state;
    expect(await getShortlist(db, "st-race")).toEqual(replay);
    // And undoing every entry, newest first, restores the empty shortlist.
    while (await undoLatestShortlist(db, "st-race"));
    expect(await getShortlist(db, "st-race")).toEqual({});
  });
  it("refuses a manual choice that names an unknown supplier or item, or a supplier that didn't quote the item", { timeout: 60_000 }, async () => {
    const db = await comparison("st-check");
    await expect(shortlistOp(db, "st-check", { type: "set", item: "electronics", supplierId: "Z" }, "person")).rejects.toThrow(ZodError);
    await expect(shortlistOp(db, "st-check", { type: "set", item: "zz-made-up", supplierId: "A" }, "person")).rejects.toThrow(/no supplier in this comparison quotes that item/);
    await expect(shortlistOp(db, "st-check", { type: "set", item: "electronics", supplierId: "C" }, "person")).rejects.toThrow(/didn't quote this item/);
    await expect(shortlistOp(db, "st-check", { type: "clear", item: "zz-made-up" }, "person")).rejects.toThrow(ZodError);
    expect(await log("st-check")).toEqual([]);
    expect((await shortlistOp(db, "st-check", { type: "set", item: "food", supplierId: "C" }, "person")).state).toEqual({ food: "C" });
  });
  it("undoes only the automatic picks still in effect, and never a person's later choice", { timeout: 60_000 }, async () => {
    const db = await comparison("st-undo");
    await shortlistOp(db, "st-undo", { type: "set", item: "electronics", supplierId: "A" }, "exhume");
    await shortlistOp(db, "st-undo", { type: "set", item: "food", supplierId: "A" }, "exhume");
    await shortlistOp(db, "st-undo", { type: "set", item: "food", supplierId: "B" }, "person");
    await shortlistOp(db, "st-undo", { type: "set", item: "textiles", supplierId: "B" }, "person");
    expect(await undoActor(db, "st-undo", "exhume")).toBe(1);
    expect(await getShortlist(db, "st-undo")).toEqual({ food: "B", textiles: "B" });
    // A second undo finds nothing of its own left in effect.
    expect(await undoActor(db, "st-undo", "exhume")).toBe(0);
    expect(await getShortlist(db, "st-undo")).toEqual({ food: "B", textiles: "B" });
  });
});
