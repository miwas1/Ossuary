// Feature: 02-skeleton-complete, Property P2-1: The append-only check passes exactly when every base task file is unchanged in the head
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { appendOnlyViolations } from "./append-only.ts";

const pathArb = fc.stringMatching(/^apps\/[a-z]{1,4}\/evals\/tasks\/[a-z]{1,4}\/[a-z0-9-]{1,6}\.yaml$/);
const hashArb = fc.stringMatching(/^[0-9a-f]{6}$/);
const baseArb = fc.uniqueArray(fc.tuple(pathArb, hashArb), { selector: ([p]) => p, maxLength: 12 });
// What happens to each base file in the head, plus files added in the head.
const fateArb = fc.constantFrom<"keep" | "change" | "delete" | "move">("keep", "change", "delete", "move");

describe("Property P2-1: append-only eval tasks", () => {
  it("passes exactly when no base file is changed, deleted or moved, and names every one that is", () => {
    fc.assert(
      fc.property(baseArb, fc.array(fateArb, { minLength: 12, maxLength: 12 }), fc.uniqueArray(fc.tuple(pathArb, hashArb), { selector: ([p]) => p, maxLength: 5 }), (base, fates, added) => {
        const baseMap = new Map(base);
        const head = new Map<string, string>();
        const expected = new Map<string, "changed" | "deleted">();
        base.forEach(([p, h], i) => {
          const fate = fates[i]!;
          if (fate === "keep") head.set(p, h);
          else if (fate === "change") {
            head.set(p, `${h}x`);
            expected.set(p, "changed");
          } else if (fate === "move") {
            head.set(`${p}.moved`, h); // same content under a new name: still a removal of the old path
            expected.set(p, "deleted");
          } else expected.set(p, "deleted");
        });
        for (const [p, h] of added) if (!baseMap.has(p) && !head.has(p)) head.set(p, h);
        const got = appendOnlyViolations(baseMap, head);
        expect(got.length === 0).toBe(expected.size === 0);
        expect(new Map(got.map((v) => [v.path, v.kind]))).toEqual(expected);
      }),
      { numRuns: 500 },
    );
  });
});
