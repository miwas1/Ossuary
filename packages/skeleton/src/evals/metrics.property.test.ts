// Feature: 02-skeleton-complete, Property 7: pass^k never exceeds pass@1, and equals the share of tasks that succeed in all k trials
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { summarizeTrials, type Trial } from "./metrics.ts";

// Any number of tasks, each with the same k trials of any outcome, cost and latency.
const runArb = fc.integer({ min: 1, max: 6 }).chain((k) =>
  fc.tuple(
    fc.constant(k),
    fc.array(fc.array(fc.record({ pass: fc.boolean(), costMicros: fc.nat(10_000), latencyMs: fc.nat(60_000) }), { minLength: k, maxLength: k }), { minLength: 1, maxLength: 30 }),
  ),
);

describe("Property 7: pass^k and pass@1", () => {
  it("pass^k ≤ pass@1, and pass^k is the share of tasks passing every trial", () => {
    fc.assert(
      fc.property(runArb, ([k, tasks]) => {
        const trials: Trial[] = tasks.flatMap((ts, i) => ts.map((t, j) => ({ taskId: `t${i}`, trial: j + 1, ...t })));
        const s = summarizeTrials(trials);
        const allPass = tasks.filter((ts) => ts.every((t) => t.pass)).length;
        expect(s.k).toBe(k);
        expect(s.passK).toBeLessThanOrEqual(s.passAt1 + 1e-12);
        expect(s.passK).toBeCloseTo(allPass / tasks.length, 12);
        expect(s.failures).toBe(tasks.length - allPass);
        // pass@1 is the mean per-task success share.
        const mean = tasks.reduce((sum, ts) => sum + ts.filter((t) => t.pass).length / k, 0) / tasks.length;
        expect(s.passAt1).toBeCloseTo(mean, 12);
        const passes = trials.filter((t) => t.pass).length;
        expect(s.costPerSuccessMicros).toBe(passes === 0 ? null : Math.ceil(trials.reduce((a, t) => a + t.costMicros, 0) / passes));
        expect(s.latencyP50Ms).toBeLessThanOrEqual(s.latencyP95Ms);
      }),
      { numRuns: 500 },
    );
  });
});
