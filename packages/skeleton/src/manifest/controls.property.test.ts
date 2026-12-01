// Feature: 01-skeleton-core, Property P1-6: A stricter risk tier never requires fewer controls or reports fewer missing ones
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { requiredControls, type TaskFacts } from "./controls.ts";
import { resolvePolicy } from "./policy.ts";

const taskArb: fc.Arbitrary<TaskFacts> = fc.record({
  set: fc.constantFrom("core", "safety", "fairness", "regression"),
  id: fc.string({ minLength: 1, maxLength: 6 }),
  tags: fc.subarray(["critical", "core", "safety"]),
  labelled: fc.boolean(),
});

describe("required controls by risk tier", () => {
  it("R3 requires every R2 control, R2 every R1 control, and a stricter tier never has fewer missing", () => {
    fc.assert(
      fc.property(fc.constantFrom("GEN-A1", "EXT-A2", "CNV-A1", "AGT-A3"), fc.boolean(), fc.option(fc.array(taskArb, { maxLength: 8 }), { nil: null }), (prefix, threatModel, tasks) => {
        const [r1, r2, r3] = (["R1", "R2", "R3"] as const).map((r) => requiredControls(resolvePolicy(`${prefix}-${r}`), { threatModel, tasks, coreSet: "core" }));
        const ids = (r: typeof r1) => new Set(r!.controls.map((c) => c.id));
        for (const id of ids(r1)) expect(ids(r2).has(id)).toBe(true);
        for (const id of ids(r2)) expect(ids(r3).has(id)).toBe(true);
        expect(r2!.missing).toBeGreaterThanOrEqual(r1!.missing);
        expect(r3!.missing).toBeGreaterThanOrEqual(r2!.missing);
        expect(r3!.missing).toBe(r3!.controls.filter((c) => c.status === "missing").length);
      }),
    );
  });
});
