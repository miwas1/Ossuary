import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BudgetExceeded } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import { createFakeProvider, fakeModelRegister } from "./fake.ts";
import { createGateway } from "./gateway.ts";
import { memorySpendStore, utcDay, type SpendStore } from "./spend.ts";

describe("spend cap properties", () => {
  // Feature: 03-skeleton-hardening, Property P3-9: Workspace and global spend never exceed their caps
  it("P3-9: for any caps and any concurrent calls, neither the workspace's nor the app's daily spend exceeds its cap", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 400 }), // the workspace cap, in micro-dollars
        fc.integer({ min: 1, max: 600 }), // the global cap, in micro-dollars
        fc.array(fc.record({ workspace: fc.constantFrom("a", "b", "c"), fails: fc.boolean() }), { minLength: 1, maxLength: 12 }),
        async (workspaceCap, globalCap, calls) => {
          const day = utcDay(Date.now());
          const totals = memorySpendStore();
          // Track the highest total each key ever held, reservations included.
          const peak = new Map<string, number>();
          const spend: SpendStore = {
            ...totals,
            async reserve(key, micros, cap) {
              const ok = await totals.reserve(key, micros, cap);
              peak.set(key.workspaceId, Math.max(peak.get(key.workspaceId) ?? 0, await totals.spent(key)));
              return ok;
            },
          };
          const fake = createFakeProvider((_req, n) => (calls[n % calls.length]!.fails ? { kind: "server" } : { kind: "ok", text: "ok" }));
          const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, spend, sleep: async () => {}, env: { DAILY_SPEND_CAP_USD: String(globalCap / 1e6) } });
          const outcomes = await Promise.allSettled(
            calls.map((c) =>
              gateway
                .scope({ appId: "app", workspaceId: c.workspace, workspaceCapUsd: workspaceCap / 1e6, routing: { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 8 } } }, stepName: "gen", budget: new Budget({ steps: 5, tokens: 1e6, activeMs: 60_000, spendMicros: 1e9 }) })
                .call({ system: "s", turn: [{ role: "user", content: "q" }] }),
            ),
          );
          for (const ws of ["a", "b", "c"]) {
            expect(peak.get(ws) ?? 0).toBeLessThanOrEqual(workspaceCap);
            expect(await totals.spent({ appId: "app", workspaceId: ws, day })).toBeLessThanOrEqual(workspaceCap);
          }
          expect(peak.get("*") ?? 0).toBeLessThanOrEqual(globalCap);
          expect(await totals.spent({ appId: "app", workspaceId: "*", day })).toBeLessThanOrEqual(globalCap);
          // A refused call says which cap stopped it, and nothing else fails for a budget reason.
          for (const o of outcomes) {
            if (o.status === "rejected" && o.reason instanceof BudgetExceeded) expect(["workspace", "global"]).toContain(o.reason.scope);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
