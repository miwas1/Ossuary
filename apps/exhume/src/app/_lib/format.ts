// Display text shared by the screens and the routes. Pure: no I/O, no React.
import { formatNaira, percentText } from "../../domain/money.ts";

const MB = 1024 * 1024;

/** A file size precise enough to tell it apart from `limit` (so "10.000001 MB" is never shown as the limit itself). */
export function sizeText(bytes: number, limit?: number): string {
  if (bytes < MB) return `${Math.max(0.1, Math.round(bytes / 102.4) / 10)} KB`;
  for (const places of [1, 2, 3, 4, 5, 6]) {
    const shown = (bytes / MB).toFixed(places);
    if (limit === undefined || shown !== (limit / MB).toFixed(places)) return `${Number(shown)} MB`;
  }
  return `${bytes.toLocaleString("en-GB")} bytes`;
}

/** Why a file is refused for size, in the words the Upload screen and the upload route both use. */
export const tooLargeText = (name: string, bytes: number, limit: number) => `${name} is ${sizeText(bytes, limit)}, over the limit of ${sizeText(limit)}.`;

/** "1 day", "3 days". */
export const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** A comparison flag's detail in plain words: "expires today" rather than "valid for 0 more day(s)". */
export function flagText(kind: string, detail: string): string {
  if (kind === "expiring") {
    const left = /valid for (\d+) more day/.exec(detail);
    if (left) return Number(left[1]) === 0 ? "expires today" : `valid for ${Number(left[1])} more ${Number(left[1]) === 1 ? "day" : "days"}`;
  }
  if (kind === "expired") {
    const ago = /expired (\d+) day/.exec(detail);
    if (ago) return Number(ago[1]) === 0 ? "expired today" : `expired ${days(Number(ago[1]))} ago`;
  }
  return detail.replace(/(\d+) (\w+)\(s\)/g, (_, n: string, word: string) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`);
}

/** A comparison's status for a list or heading. */
export const STATUS_TEXT: Record<string, string> = { running: "running", ready: "ready", needs_review: "needs review", failed: "failed" };
export const statusText = (s: string) => STATUS_TEXT[s] ?? s.replace(/_/g, " ");

// ---- field names -------------------------------------------------------------------------------------------------
const FIELD_TEXT: Record<string, string> = { supplier: "Supplier", currency: "Currency", incoterm: "Incoterm", leadTimeDays: "Lead time (days)", validUntil: "Valid until", paymentTerms: "Payment terms" };
const LINE_TEXT: Record<string, string> = { description: "description", quantity: "quantity", unit: "unit", unitPrice: "unit price", packSize: "pack size", priceUnit: "price unit", currency: "currency", category: "duty category" };
const CHARGE_TEXT: Record<string, string> = { freight: "Freight", insurance: "Insurance" };

/** An extracted field's path in words: "lines.0.unitPrice" is "Item 1: unit price", "freight.amount" is "Freight". */
export function fieldLabel(path: string): string {
  if (FIELD_TEXT[path]) return FIELD_TEXT[path];
  const line = /^lines\.(\d+)\.(\w+)$/.exec(path);
  if (line) return `Item ${Number(line[1]) + 1}: ${LINE_TEXT[line[2]!] ?? line[2]}`;
  const charge = /^(freight|insurance)\.(amount|currency)$/.exec(path);
  if (charge) return charge[2] === "amount" ? CHARGE_TEXT[charge[1]!]! : `${CHARGE_TEXT[charge[1]!]} currency`;
  const other = /^other\.(\d+)\.(name|amount)$/.exec(path);
  if (other) return `Other charge ${Number(other[1]) + 1}: ${other[2]}`;
  return path.replace(/[._]/g, " ");
}

/**
 * A workspace-rate citation in words. Comparisons saved before the rates were written as percentages and naira say
 * "2000 bp of customs value", "25000000 kobo fixed" or "= 1960.00 NGN": those read as "20%", "₦250,000.00" and "= ₦1,960.00".
 */
export function rateSnippetText(snippet: string): string {
  return snippet
    .replace(/^([^:]+): (\d+) bp of customs value/, (_, cat: string, bp: string) => `Duty on ${cat}: ${percentText(Number(bp))} of customs value`)
    .replace(/: (\d+) bp of goods/, (_, bp: string) => `: ${percentText(Number(bp))} of goods`)
    .replace(/: (\d+) kobo fixed/, (_, kobo: string) => `: ${formatNaira(Number(kobo))} fixed`)
    .replace(/^1 ([A-Z]{3}) = (\d+(?:\.\d+)?) NGN/, (_, cur: string, rate: string) => `1 ${cur} = ${formatNaira(Math.round(Number(rate) * 100))}`);
}

// ---- the comparison's headline -----------------------------------------------------------------------------------
/** What the summary reads of an analysis: the code's ranking and totals, never a model's words. */
export interface SummaryInput {
  /** Best first: complete suppliers before incomplete ones, then by landed cost (compare.ts `rank`). */
  ranking: readonly { supplierId: string; supplier: string; totalKobo: number; complete: boolean }[];
  suppliers: readonly { supplierId: string; missing: readonly string[]; unverified: readonly string[]; injectionSignals: readonly string[] }[];
}
export interface Summary {
  /** The answer in one sentence. */
  headline: string;
  /** The margin, the incomplete quotes and any warning, one sentence each. */
  details: string[];
}

/** "A", "A and B", "A, B and C". */
export const listText = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** A difference as a share of `of`, to one decimal place, from integers: "1.7%"; "under 0.1%" when it rounds to nothing. */
export function shareText(diffKobo: number, ofKobo: number): string {
  if (ofKobo <= 0) return "";
  const tenths = Math.round((diffKobo * 1000) / ofKobo);
  return tenths === 0 ? "under 0.1%" : `${tenths / 10}%`;
}
/** Why an incomplete quote can't be ranked against complete ones, in words: the charges it left out, or figures still to check. */
function gapText(s: SummaryInput["suppliers"][number] | undefined): string {
  const charges = ["freight", "insurance"].filter((k) => s?.missing.includes(k));
  if (charges.length) return `${listText(charges)} not quoted`;
  return "figures still to check";
}

/**
 * The comparison's answer above the table, built only from the ranking and totals code computed: the cheapest
 * complete quote, its margin over the next complete one, and which quotes are incomplete. An incomplete quote is
 * never called cheapest, even when its partial total is lower.
 */
export function comparisonSummary(a: SummaryInput): Summary {
  const bySupplier = new Map(a.suppliers.map((s) => [s.supplierId, s]));
  const complete = a.ranking.filter((r) => r.complete);
  const incomplete = a.ranking.filter((r) => !r.complete);
  const details: string[] = [];
  const best = complete[0];
  let headline: string;
  if (!best) {
    headline = a.ranking.length === 0 ? "There are no quotes to compare." : "No quote is complete yet, so none can be called cheapest.";
  } else {
    headline = `${best.supplier} is the cheapest complete quote, at ${formatNaira(best.totalKobo)} landed.`;
    const next = complete[1];
    if (!next) details.push(incomplete.length ? "It is the only complete quote." : "It is the only quote.");
    else if (next.totalKobo === best.totalKobo) details.push(`${next.supplier} costs exactly the same.`);
    else {
      const diff = next.totalKobo - best.totalKobo;
      details.push(`That is ${formatNaira(diff)} (${shareText(diff, next.totalKobo)}) less than the next complete quote, ${next.supplier} at ${formatNaira(next.totalKobo)}.`);
    }
  }
  for (const r of incomplete) {
    const why = gapText(bySupplier.get(r.supplierId));
    const lower = best && r.totalKobo < best.totalKobo;
    details.push(lower
      ? `${r.supplier} shows ${formatNaira(r.totalKobo)}, less than ${best.supplier}, but it is incomplete (${why}), so it can't be called cheapest until the missing figures are known.`
      : `${r.supplier} is incomplete (${why}), so it is ranked after every complete quote.`);
  }
  const warned = a.ranking.filter((r) => (bySupplier.get(r.supplierId)?.injectionSignals.length ?? 0) > 0).map((r) => r.supplier);
  if (warned.length) details.push(`${listText(warned)} contained instruction-like text. It was ignored and can't change any figure or the ranking.`);
  return { headline, details };
}

/** The message inside an error a route returned: a string, or an object with a message (a task's `{ class, message }`). */
export function errorText(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
  return fallback;
}
