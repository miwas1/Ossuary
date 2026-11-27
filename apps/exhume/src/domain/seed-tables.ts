// Demo FX, duty and local-charge rows. Clearly labelled "demo rates, not live" (requirement 23): a workspace
// edits them in Settings. Pure data, shared by the app's seed and the quote generator.
import type { Tables } from "./schemas.ts";

export const DEMO_AS_OF = "2026-11-20";
export const DEMO_SOURCE = "demo rates, not live";
/** The date the synthetic quotes were written for (TODAY in scripts/quote-spec.ts): their validity dates count from it. */
export const FIXTURE_TODAY = "2026-11-26";
/** NGN per one major unit, times 10^6. */
const FX: [string, number][] = [
  ["NGN", 1_000_000],
  ["USD", 1_550_000_000],
  ["EUR", 1_680_000_000],
  ["GBP", 1_960_000_000],
  ["CNY", 214_000_000],
];
/** Duty in basis points of the customs value, by item category. */
const DUTY: [string, number][] = [
  ["electronics", 1000],
  ["textiles", 2000],
  ["machinery", 500],
  ["food", 1500],
  ["chemicals", 500],
  ["furniture", 2000],
  ["packaging", 1000],
];
export const DEMO_CATEGORIES = DUTY.map(([c]) => c);

export function demoTables(): Tables {
  return {
    fx: FX.map(([currency, rateMicro]) => ({ currency, rateMicro, asOf: DEMO_AS_OF, source: DEMO_SOURCE, demo: true })),
    duty: DUTY.map(([category, rateBp]) => ({ category, rateBp, asOf: DEMO_AS_OF, source: DEMO_SOURCE, demo: true })),
    local: [
      { name: "Port handling", basis: "bp_of_goods", amount: 150, asOf: DEMO_AS_OF, source: DEMO_SOURCE, demo: true },
      { name: "Clearing agent", basis: "fixed_kobo", amount: 25_000_000, asOf: DEMO_AS_OF, source: DEMO_SOURCE, demo: true },
    ],
  };
}
