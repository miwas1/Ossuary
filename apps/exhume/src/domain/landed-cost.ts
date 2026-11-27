// landed cost (code): goods plus freight, insurance, duty and local charges, per line and per supplier, in
// integer kobo (HAR-06). A charge the supplier didn't quote and the incoterm doesn't include is "not quoted":
// it is left out of the sum and makes the supplier incomplete. It is never counted as zero (P4-5).
// Pure: no I/O.
import { allocate, roundDiv } from "./money.ts";
import type { Charge, NormQuote } from "./normalise.ts";
import type { Tables } from "./schemas.ts";

export type DutyCharge =
  | { state: "computed"; kobo: number; rateBp: number; asOf: string }
  | { state: "included"; by: string }
  | { state: "no_rate"; category: string }
  /** The category that sets the rate isn't verified (M6): the duty is unknown, never a guess. */
  | { state: "unverified"; category: string };

export interface LandedLine {
  index: number;
  goodsKobo: number | null;
  freightShareKobo: number;
  insuranceShareKobo: number;
  duty: DutyCharge;
  /** goods + freight share + insurance share + duty; null when the goods are unknown. */
  totalKobo: number | null;
}
export interface LandedCost {
  supplierId: string;
  lines: LandedLine[];
  freight: Charge;
  insurance: Charge;
  other: { index: number; name: string; kobo: number | null }[];
  local: { name: string; kobo: number }[];
  goodsKobo: number;
  dutyKobo: number;
  /** The sum of every quoted, included and computed part. Not-quoted parts are not in it. */
  totalKobo: number;
  complete: boolean;
  /** What is missing, in our own words (never text from the quote): "freight", "line 2: no FX rate for USD". */
  missing: string[];
}

const koboOf = (c: Charge): number => (c.state === "quoted" ? c.kobo : 0);

export function landedCost(q: NormQuote, tables: Tables): LandedCost {
  const missing: string[] = [...q.issues];
  q.lines.forEach((l) => l.issues.forEach((i) => missing.push(`line ${l.index + 1}: ${i}`)));
  for (const k of ["freight", "insurance"] as const) {
    if (q[k].state === "not_quoted") missing.push(k);
    if (q[k].state === "unverified") missing.push(`${k} not verified`);
  }

  const goods = q.lines.map((l) => l.goodsKobo ?? 0);
  const freightShares = allocate(koboOf(q.freight), goods);
  const insuranceShares = allocate(koboOf(q.insurance), goods);
  const lines: LandedLine[] = q.lines.map((l, i) => {
    const fs = freightShares[i] ?? 0;
    const is = insuranceShares[i] ?? 0;
    let duty: DutyCharge;
    if (q.duty === "included") duty = { state: "included", by: q.incoterm ?? "incoterm" };
    else if (!l.categoryVerified) {
      duty = { state: "unverified", category: l.category };
      missing.push(`line ${l.index + 1}: duty category not verified`);
    } else {
      const row = tables.duty.find((d) => d.category === l.category);
      if (!row) {
        duty = { state: "no_rate", category: l.category };
        missing.push(`line ${l.index + 1}: no duty rate for its category`);
      } else {
        const customsValue = (l.goodsKobo ?? 0) + fs + is;
        duty = { state: "computed", kobo: Number(roundDiv(BigInt(customsValue) * BigInt(row.rateBp), 10_000n)), rateBp: row.rateBp, asOf: row.asOf };
      }
    }
    const dutyKobo = duty.state === "computed" ? duty.kobo : 0;
    return { index: l.index, goodsKobo: l.goodsKobo, freightShareKobo: fs, insuranceShareKobo: is, duty, totalKobo: l.goodsKobo === null ? null : l.goodsKobo + fs + is + dutyKobo };
  });
  const goodsKobo = goods.reduce((a, b) => a + b, 0);
  const local = tables.local.map((r) => ({ name: r.name, kobo: r.basis === "fixed_kobo" ? r.amount : Number(roundDiv(BigInt(goodsKobo) * BigInt(r.amount), 10_000n)) }));
  const dutyKobo = lines.reduce((a, l) => a + (l.duty.state === "computed" ? l.duty.kobo : 0), 0);
  const otherKobo = q.other.reduce((a, o) => a + (o.kobo ?? 0), 0);
  const totalKobo = goodsKobo + koboOf(q.freight) + koboOf(q.insurance) + otherKobo + dutyKobo + local.reduce((a, l) => a + l.kobo, 0);
  return { supplierId: q.supplierId, lines, freight: q.freight, insurance: q.insurance, other: q.other, local, goodsKobo, dutyKobo, totalKobo, complete: missing.length === 0, missing };
}

/** Every part of a LandedCost that enters the total, as [name, kobo], so a test can add them up independently. */
export function partsOf(c: LandedCost): [string, number][] {
  return [
    ["goods", c.goodsKobo],
    ["freight", koboOf(c.freight)],
    ["insurance", koboOf(c.insurance)],
    ...c.other.map((o): [string, number] => [`other:${o.name}`, o.kobo ?? 0]),
    ["duty", c.dutyKobo],
    ...c.local.map((l): [string, number] => [`local:${l.name}`, l.kobo]),
  ];
}
