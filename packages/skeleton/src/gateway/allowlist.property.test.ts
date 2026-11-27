// Feature: 04-exhume, Property P4-6: Exhume never calls a model outside its allowlist.
// Feature: 05-seance, Property P5-6: Séance never calls a model outside its allowlist.
// Both apps carry the same `models` block (D-140), so one property covers both: whatever the models
// answer (failures, refusals, truncation, tool calls, replies that need a repair), whichever model the
// vendor says answered, and whichever tier a step names, no request reaches a model whose vendor, or
// whose tier, the allowlist leaves out. Truncation retries and repairs included (D-146).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetExceeded } from "../errors.ts";
import type { Routing } from "../manifest/schemas.ts";
import { vendorOf } from "../manifest/schemas.ts";
import { createFakeProvider, fakeModelRegister, type FakeOutcome } from "./fake.ts";
import { createGateway, type ChargeBudget } from "./gateway.ts";
import type { ModelAllowance } from "./plan.ts";
import type { Provider, ProviderRequest, StreamEvent } from "./types.ts";

const outcome: fc.Arbitrary<FakeOutcome> = fc.oneof(
  fc.constant<FakeOutcome>({ kind: "ok", text: "OK" }),
  fc.constant<FakeOutcome>({ kind: "ok", text: '{"a":1}' }),
  fc.constant<FakeOutcome>({ kind: "truncated", text: "HALF" }),
  fc.constant<FakeOutcome>({ kind: "refused", text: "NO" }),
  fc.constant<FakeOutcome>({ kind: "server" }),
  fc.constant<FakeOutcome>({ kind: "client" }),
  fc.constant<FakeOutcome>({ kind: "timeout" }),
  fc.constant<FakeOutcome>({ kind: "rate_limited", retryAfterMs: 5 }),
);
const routing: Routing = {
  steps: {
    small: { tier: "small", effort: "low" },
    mid: { tier: "mid", effort: "low", role: "judge" },
    frontier: { tier: "frontier", effort: "low" },
  },
};
const budget: ChargeBudget = {
  reserve: (tokens, micros) => ({ tokens, micros, open: true }),
  settle: (r) => {
    r.open = false;
    return false;
  },
  release: (r) => void (r.open = false),
  remainingMs: () => 60_000,
  timeExceeded: () => new BudgetExceeded("seconds", 0, 0),
};
const immediateTimer = (_ms: number, fire: () => void) => {
  const t = setTimeout(fire, 0);
  return () => clearTimeout(t);
};
const allowArb: fc.Arbitrary<ModelAllowance> = fc.record({
  vendors: fc.constant(["fake"]),
  tiers: fc.constantFrom<("small" | "mid")[]>(["small", "mid"], ["mid", "small"], ["small"], ["mid"]),
  fallback: fc.constantFrom<"models-yaml" | "other-allowed-tier">("models-yaml", "other-allowed-tier"),
});

describe("allowlist property", () => {
  it("P4-6 and P5-6: every model that receives a request is from an allowed vendor and tier", { timeout: 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        allowArb,
        fc.constantFrom("small", "mid", "frontier"),
        fc.array(outcome, { minLength: 4, maxLength: 4 }),
        fc.array(outcome, { minLength: 4, maxLength: 4 }),
        fc.boolean(),
        // The model the vendor says answered: the one asked, or another tier's (D-79).
        fc.constantFrom<string | undefined>(undefined, "small", "mid", "frontier"),
        // A schema makes a reply that isn't valid JSON go to a repair call.
        fc.boolean(),
        async (allow, step, first, second, streamed, reported, structured) => {
          const seen = { primary: 0, other: 0 };
          const fake = createFakeProvider((req: ProviderRequest) => {
            const list = req.modelId === "fake:small" || req.modelId === "fake:mid" ? first : second;
            return list[(req.modelId.endsWith("small") ? seen.primary++ : seen.other++) % list.length]!;
          });
          const provider: Provider = {
            vendors: fake.vendors,
            send: async (r) => ({ ...(await fake.send(r)), ...(reported ? { model: reported } : {}) }),
            async *stream(r): AsyncIterable<StreamEvent> {
              for await (const e of fake.stream(r)) yield e.type === "done" && reported ? { type: "done", response: { ...e.response, model: reported } } : e;
            },
          };
          const gateway = createGateway({ models: fakeModelRegister(), providers: [provider], vendorAdapters: false, timer: immediateTimer, sleep: async () => {}, env: { DEMO_MODE: "true" } });
          const scoped = gateway.scope({ appId: "app", workspaceId: "w", workspaceCapUsd: 10, routing, stepName: step, budget, allow });
          const req = { system: "s", turn: [{ role: "user" as const, content: "hi" }] };
          try {
            if (streamed) for await (const _ of scoped.stream(req)) void _;
            else if (structured) await scoped.call({ ...req, schema: z.object({ a: z.number() }) });
            else await scoped.call(req);
          } catch {
            // Failures are fine; what matters is where the requests went.
          }
          const allowedModels = new Set(allow.tiers.map((t) => fakeModelRegister().tiers[t].primary));
          for (const r of fake.requests) {
            expect(allow.vendors, r.modelId).toContain(vendorOf(r.modelId));
            expect(allowedModels.has(r.modelId), r.modelId).toBe(true);
          }
          if (!allow.tiers.includes(step as "small" | "mid")) expect(fake.requests).toHaveLength(0);
        },
      ),
      { numRuns: 150 },
    );
  });
});
