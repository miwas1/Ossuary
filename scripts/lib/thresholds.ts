// thresholds.yaml comparison (Requirement 11, D-17, D-29). The format parser lives in the skeleton's
// evals module, so the release check and this pull-request check read the file the same way.
import type { Doc, Entry } from "../../packages/skeleton/src/evals/thresholds.ts";
export { parseThresholds, type Doc, type Entry, type FormatError } from "../../packages/skeleton/src/evals/thresholds.ts";
export type Kind = "min-lowered" | "max-raised" | "removed" | "direction-changed";
export type Loosening = { file: string; key: string; kind: Kind; before: Entry; after?: Entry };

/** Every key in `base` that `head` loosens. Added, unchanged and tightened keys are never reported. */
export function compareThresholds(file: string, base: Doc, head: Doc): Loosening[] {
  const out: Loosening[] = [];
  for (const [key, before] of [...base.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const after = head.get(key);
    if (after === undefined) out.push({ file, key, kind: "removed", before });
    else if (after.dir !== before.dir) out.push({ file, key, kind: "direction-changed", before, after });
    else if (before.dir === "min" && after.value < before.value) out.push({ file, key, kind: "min-lowered", before, after });
    else if (before.dir === "max" && after.value > before.value) out.push({ file, key, kind: "max-raised", before, after });
  }
  return out;
}

export const showEntry = (e?: Entry): string => (e ? `{ ${e.dir}: ${e.value} }` : "(removed)");
