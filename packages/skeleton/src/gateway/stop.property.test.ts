import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OssuaryError, Refused, Truncated } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import type { Routing } from "../manifest/schemas.ts";
import { vendorOf } from "../manifest/schemas.ts";
import { createFakeProvider, fakeModelRegister, type FakeOutcome } from "./fake.ts";
import { createGateway } from "./gateway.ts";
import type { ProviderRequest } from "./types.ts";

const PRIMARY = "fake:small";

const outcome: fc.Arbitrary<FakeOutcome> = fc.oneof(
  fc.constant<FakeOutcome>({ kind: "ok", text: "COMPLETE" }),
  fc.constant<FakeOutcome>({ kind: "truncated", text: "HALF" }),
  fc.option(fc.constantFrom("cyber", "weapons"), { nil: undefined }).map<FakeOutcome>((category) => (category ? { kind: "refused", text: "NO", category } : { kind: "refused", text: "NO" })),
  fc.constant<FakeOutcome>({ kind: "tool_calls", calls: [{ id: "c1", name: "lookup", input: {} }] }),
  fc.constant<FakeOutcome>({ kind: "server" }),
  fc.constant<FakeOutcome>({ kind: "client" }),
  fc.constant<FakeOutcome>({ kind: "rate_limited", retryAfterMs: 10 }),
);

const scenario = fc.record({
  primary: fc.array(outcome, { minLength: 3, maxLength: 3 }),
  fallback: fc.array(outcome, { minLength: 3, maxLength: 3 }),
  tokens: fc.constantFrom(300, 5_000, 1_000_000),
  stream: fc.boolean(),
});

describe("stop-reason properties", () => {
  // Feature: 03-skeleton-hardening, Property P3-1: No truncated or refused response is returned as success
  it("P3-1: a call or stream that returns has stop end or tool_use, never the text of a truncated or refused response", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (sc) => {
        const counts: Record<string, number> = {};
        const fake = createFakeProvider((req: ProviderRequest) => {
          const n = (counts[req.modelId] = (counts[req.modelId] ?? -1) + 1);
          return (req.modelId === PRIMARY ? sc.primary : sc.fallback)[n] ?? { kind: "client" };
        });
        const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, sleep: async () => {} });
        const routing: Routing = { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 100 } } };
        const budget = new Budget({ steps: 10, tokens: sc.tokens, activeMs: 60_000, spendMicros: 1_000_000_000 });
        const scoped = gateway.scope({ appId: "p", workspaceId: "w", workspaceCapUsd: 100, routing, stepName: "gen", budget });
        const ask = { system: "s", turn: [{ role: "user" as const, content: "q" }] };
        let result: { stop: string; text: string } | undefined;
        let error: unknown;
        try {
          if (sc.stream) {
            for await (const item of scoped.stream(ask)) if (item.type === "done") result = item;
          } else {
            result = await scoped.call(ask);
          }
        } catch (e) {
          error = e;
        }
        if (result) {
          expect(["end", "tool_use"]).toContain(result.stop);
          expect(result.text).not.toBe("HALF");
          expect(result.text).not.toBe("NO");
        } else {
          expect(error).toBeInstanceOf(OssuaryError);
        }
        // The last request's outcome decides the error's type: a refusal ends Refused, a final cut-off Truncated.
        const used: Record<string, number> = {};
        const outcomes = fake.requests.map((r) => (r.modelId === PRIMARY ? sc.primary : sc.fallback)[(used[r.modelId] = (used[r.modelId] ?? -1) + 1)]);
        if (!result && outcomes.at(-1)?.kind === "refused") expect(error).toBeInstanceOf(Refused);
        if (!result && outcomes.at(-1)?.kind === "truncated" && !sc.stream) expect(error).toBeInstanceOf(Truncated);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: 03-skeleton-hardening, Property P3-2: A refusal never leads to an attempt on another vendor
  it("P3-2: after a refusal, no request goes to any other vendor and the call ends with Refused", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (sc) => {
        const counts: Record<string, number> = {};
        const fake = createFakeProvider((req: ProviderRequest) => {
          const n = (counts[req.modelId] = (counts[req.modelId] ?? -1) + 1);
          return (req.modelId === PRIMARY ? sc.primary : sc.fallback)[n] ?? { kind: "client" };
        });
        const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, sleep: async () => {} });
        const routing: Routing = { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 100 } } };
        const budget = new Budget({ steps: 10, tokens: sc.tokens, activeMs: 60_000, spendMicros: 1_000_000_000 });
        const scoped = gateway.scope({ appId: "p", workspaceId: "w", workspaceCapUsd: 100, routing, stepName: "gen", budget });
        const ask = { system: "s", turn: [{ role: "user" as const, content: "q" }] };
        const seen: string[] = [];
        let error: unknown;
        try {
          if (sc.stream) for await (const _ of scoped.stream(ask)) void _;
          else await scoped.call(ask);
        } catch (e) {
          error = e;
        }
        // Replay the request sequence against the scripts to find the first refusal.
        const used: Record<string, number> = {};
        let refusedAt = -1;
        fake.requests.forEach((r, i) => {
          const n = (used[r.modelId] = (used[r.modelId] ?? -1) + 1);
          seen.push(r.modelId);
          const o = (r.modelId === PRIMARY ? sc.primary : sc.fallback)[n];
          if (refusedAt < 0 && o?.kind === "refused") refusedAt = i;
        });
        if (refusedAt >= 0) {
          // The refusal is the last request, no other vendor follows it, and the call ends Refused.
          expect(refusedAt).toBe(seen.length - 1);
          expect(error).toBeInstanceOf(Refused);
          const vendor = vendorOf(seen[refusedAt]!);
          expect(seen.slice(refusedAt).every((m) => vendorOf(m) === vendor)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });
});
