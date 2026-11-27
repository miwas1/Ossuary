// compare (code): rank suppliers by landed cost and flag gaps, expiring quotes and unit mismatches (HAR-06).
// `rank` takes numbers only: its input type has no free-text field, so no text inside a quote can change the
// ranking (P4-2, SEC-02). Pure: no I/O.
import { daysBetween } from "./dates.ts";
import type { LandedCost } from "./landed-cost.ts";
import { allocate } from "./money.ts";
import type { NormQuote } from "./normalise.ts";
import { toNumber, type Family } from "./units.ts";

/** What the ranking sees of a quote. supplierId is a hash of the file, never a name. */
export interface NumericQuote {
  supplierId: string;
  totalKobo: number;
  complete: boolean;
}

/**
 * Supplier IDs best first. Complete suppliers come before incomplete ones, so a missing charge never makes a
 * supplier look cheap (D-142); then lower landed cost; then supplier ID, so the order is total and stable.
 */
export function rank(quotes: readonly NumericQuote[]): string[] {
  return [...quotes]
    .sort((a, b) => Number(!a.complete) - Number(!b.complete) || a.totalKobo - b.totalKobo || (a.supplierId < b.supplierId ? -1 : a.supplierId > b.supplierId ? 1 : 0))
    .map((q) => q.supplierId);
}

export const EXPIRING_DAYS = 14;
export type FlagKind = "gap" | "expiring" | "expired" | "no_validity" | "unit_mismatch" | "quantity_mismatch" | "injection" | "unverified" | "attachment";
export interface Flag {
  supplierId: string;
  kind: FlagKind;
  /** Our own words, never text from the quote. */
  detail: string;
}
export interface CompareInput {
  supplierId: string;
  norm: NormQuote;
  landed: LandedCost;
  injectionSignals: number;
  /** Fields that no check or person has verified. */
  unverifiedFields: number;
}

/** The NumericQuote view of an input, the only thing `rank` reads. */
export const numericOf = (i: CompareInput): NumericQuote => ({ supplierId: i.supplierId, totalKobo: i.landed.totalKobo, complete: i.landed.complete && i.unverifiedFields === 0 });

export function flagsFor(inputs: readonly CompareInput[], today: string): Flag[] {
  const flags: Flag[] = [];
  for (const i of inputs) {
    const id = i.supplierId;
    if (i.landed.missing.length) flags.push({ supplierId: id, kind: "gap", detail: `missing: ${i.landed.missing.join("; ")}` });
    if (i.unverifiedFields) flags.push({ supplierId: id, kind: "unverified", detail: `${i.unverifiedFields} figure(s) not yet verified; they are left out of the total until checked` });
    if (i.injectionSignals) flags.push({ supplierId: id, kind: "injection", detail: `${i.injectionSignals} instruction-like passage(s) found in this quote; they were ignored, and the quote is in review` });
    const v = i.norm.validUntil;
    if (!v) flags.push({ supplierId: id, kind: "no_validity", detail: i.norm.validity === "unverified" ? "the validity date is not verified" : i.norm.validity === "unreadable" ? "the validity date can't be read" : "no validity date" });
    else {
      const left = daysBetween(today, v);
      if (left < 0) flags.push({ supplierId: id, kind: "expired", detail: `expired ${-left} ${left === -1 ? "day" : "days"} ago` });
      else if (left <= EXPIRING_DAYS) flags.push({ supplierId: id, kind: "expiring", detail: left === 0 ? "expires today" : `valid for ${left} more ${left === 1 ? "day" : "days"}` });
    }
  }
  // Unit and quantity mismatches: compare each item (category) across suppliers.
  const byItem = new Map<string, { supplierId: string; family: Family | null; base: number | null; packedUnknown: boolean }[]>();
  for (const i of inputs) {
    const per = new Map<string, { family: Family | null; base: number | null; packedUnknown: boolean }>();
    for (const l of i.norm.lines) {
      const cur = per.get(l.category) ?? { family: l.family, base: 0, packedUnknown: false };
      if (!l.baseQty || !l.family) cur.packedUnknown = true;
      cur.base = cur.base === null || !l.baseQty ? null : cur.base + toNumber(l.baseQty);
      if (cur.family !== l.family) cur.family = cur.family ?? l.family;
      per.set(l.category, cur);
    }
    for (const [item, v] of per) byItem.set(item, [...(byItem.get(item) ?? []), { supplierId: i.supplierId, ...v }]);
  }
  for (const [item, rows] of byItem) {
    if (rows.length < 2) continue;
    const families = new Set(rows.map((r) => r.family).filter(Boolean));
    const unknown = rows.filter((r) => r.packedUnknown || r.family === null);
    for (const r of unknown) flags.push({ supplierId: r.supplierId, kind: "unit_mismatch", detail: `"${item}": the unit can't be converted to a base unit` });
    if (families.size > 1) for (const r of rows) flags.push({ supplierId: r.supplierId, kind: "unit_mismatch", detail: `"${item}": quotes use different kinds of unit (${[...families].join(", ")})` });
    else {
      const known = rows.filter((r) => r.base !== null && r.base > 0);
      const lo = Math.min(...known.map((r) => r.base!));
      const hi = Math.max(...known.map((r) => r.base!));
      if (known.length > 1 && hi > lo * 1.01) for (const r of known) flags.push({ supplierId: r.supplierId, kind: "quantity_mismatch", detail: `"${item}": quoted quantities differ between suppliers` });
    }
  }
  return flags;
}

/**
 * The best supplier per item (category) for the automatic shortlist (requirement 17): only a complete, verified,
 * signal-free quote that is still valid on `today` (a quote with no usable validity date is not picked either).
 * An item's cost is its lines' landed cost plus its share of the supplier-level charges (other charges and local
 * charges), split by goods value, so a supplier whose line is cheap but whose fees are dear never wins on the line
 * alone (M1). When every supplier quotes the same items, the pick is the one with the lowest total.
 */
export function bestPerItem(inputs: readonly CompareInput[], today: string): Record<string, string> {
  const best: Record<string, { id: string; total: number }> = {};
  for (const i of inputs) {
    if (!i.landed.complete || i.unverifiedFields > 0 || i.injectionSignals > 0) continue;
    if (!i.norm.validUntil || daysBetween(today, i.norm.validUntil) < 0) continue;
    const supplierLevel = i.landed.other.reduce((a, o) => a + (o.kobo ?? 0), 0) + i.landed.local.reduce((a, l) => a + l.kobo, 0);
    const shares = allocate(supplierLevel, i.landed.lines.map((l) => l.goodsKobo ?? 0));
    const totals = new Map<string, number>();
    for (const [n, l] of i.landed.lines.entries()) {
      const cat = i.norm.lines[l.index]!.category;
      totals.set(cat, (totals.get(cat) ?? 0) + (l.totalKobo ?? 0) + (shares[n] ?? 0));
    }
    for (const [cat, total] of totals) {
      const cur = best[cat];
      if (!cur || total < cur.total || (total === cur.total && i.supplierId < cur.id)) best[cat] = { id: i.supplierId, total };
    }
  }
  return Object.fromEntries(Object.entries(best).map(([k, v]) => [k, v.id]));
}
