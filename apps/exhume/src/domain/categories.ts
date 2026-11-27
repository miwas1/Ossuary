// The duty category of an item (M6). The category sets the duty rate, so it is never taken on the extractor's
// word alone: code derives it from the cited item description where a keyword says so, and otherwise the judge
// checks it against the source text (requirement 10). An unverified category means the duty is unknown. Pure: no I/O.
import type { Check } from "./schemas.ts";

/** Words that put an item in one of the demo duty categories. A description that names two categories decides nothing. */
const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  electronics: ["router", "modem", "floodlight", "led", "lamp", "bulb", "charge controller", "inverter", "battery", "batteries", "cable", "laptop", "phone", "television", "monitor", "printer", "transformer", "electronic", "electronics", "solar panel"],
  textiles: ["fabric", "cloth", "cotton", "polyester", "poplin", "textile", "textiles", "yarn", "linen", "denim", "wool", "silk"],
  food: ["rice", "sugar", "flour", "wheat", "maize", "beans", "pasta", "noodles", "milk", "tomato paste", "vegetable oil", "salt"],
  machinery: ["pump", "mill", "machine", "engine", "generator", "compressor", "motor", "drill", "lathe", "tractor", "excavator"],
  furniture: ["chair", "cabinet", "desk", "table", "sofa", "shelf", "shelving", "wardrobe", "stool", "bench", "furniture"],
  packaging: ["carton", "sack", "packaging", "crate", "pallet wrap", "stretch film", "jar", "bottle"],
  chemicals: ["concentrate", "chemical", "chemicals", "detergent", "solvent", "acid", "resin", "fertiliser", "fertilizer", "chlorine", "water treatment"],
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MATCHERS = Object.entries(KEYWORDS).map(([category, words]) => [category, new RegExp(`\\b(?:${words.map((w) => escape(w).replace(/ /g, "\\s+")).join("|")})(?:e?s)?\\b`, "i")] as const);

/** The one category a description's own words name, or null when they name none or more than one. */
export function categoryFromText(description: string): string | null {
  const hits = MATCHERS.filter(([, re]) => re.test(description)).map(([c]) => c);
  return hits.length === 1 ? hits[0]! : null;
}

/** A category as a key: lower case, and "uncategorised" for anything that isn't a short plain name (it can't be a duty table row). */
export function categoryKey(raw: string): string {
  const k = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return /^[a-z][a-z &/-]{0,39}$/.test(k) ? k : "uncategorised";
}

/** The path a line's category is checked under, beside the line's Field paths. */
export const categoryPath = (line: number): string => `lines.${line}.category`;

/**
 * The code check of a line's category: "code" when the line's description is itself verified and its words name
 * exactly the category the extractor chose; otherwise "unverified", and the judge decides.
 */
export function categoryCodeCheck(category: string, description: string, descriptionCheck: Check | undefined): Check {
  const verified = descriptionCheck === "code" || descriptionCheck === "judge" || descriptionCheck === "person";
  return verified && categoryFromText(description) === categoryKey(category) ? "code" : "unverified";
}
