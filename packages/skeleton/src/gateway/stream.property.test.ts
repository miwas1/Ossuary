import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OssuaryError } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import type { Routing } from "../manifest/schemas.ts";
import { createFakeProvider, fakeModelRegister, type FakeOutcome } from "./fake.ts";
import { createGateway } from "./gateway.ts";
import type { ProviderRequest } from "./types.ts";

const PRIMARY = "fake:small";

const outcome: fc.Arbitrary<FakeOutcome> = fc.oneof(
  fc.constant<FakeOutcome>({ kind: "ok", text: "COMPLETE ANSWER" }),
  fc.constant<FakeOutcome>({ kind: "ok", text: "" }),
  fc.constant<FakeOutcome>({ kind: "server" }),
  fc.constant<FakeOutcome>({ kind: "client" }),
  fc.constant<FakeOutcome>({ kind: "rate_limited", retryAfterMs: 5 }),
  fc.constant<FakeOutcome>({ kind: "rate_limited" }),
  fc.constant<FakeOutcome>({ kind: "timeout" }),
  // `quiet` is an SDK that ends a cut-off stream without an error, as Anthropic's does on abort.
  fc.constantFrom<"server" | "timeout" | "quiet">("server", "timeout", "quiet").map<FakeOutcome>((then) => ({ kind: "partial", text: "PARTIAL TEXT", then })),
  fc.constant<FakeOutcome>({ kind: "truncated", text: "CUT" }),
  fc.constant<FakeOutcome>({ kind: "refused" }),
);

describe("streaming properties", () => {
  // Feature: 03-skeleton-hardening, Property P3-3: Fallback happens only before the first streamed delta
  it("P3-3: every attempt after the first starts only while no delta has been streamed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(outcome, { minLength: 3, maxLength: 3 }), fc.array(outcome, { minLength: 3, maxLength: 3 }), fc.integer({ min: 1, max: 6 }), async (primary, fallback, chunk) => {
        let streamed = 0;
        const deltasBefore: number[] = [];
        const counts: Record<string, number> = {};
        const fake = createFakeProvider(
          (req: ProviderRequest) => {
            deltasBefore.push(streamed);
            const n = (counts[req.modelId] = (counts[req.modelId] ?? -1) + 1);
            return (req.modelId === PRIMARY ? primary : fallback)[n] ?? { kind: "client" };
          },
          { chunk },
        );
        const gateway = createGateway({
          models: fakeModelRegister(),
          providers: [fake],
          vendorAdapters: false,
          env: {},
          sleep: async () => {},
          timer: (_ms, fire) => {
            const t = setTimeout(fire, 0);
            return () => clearTimeout(t);
          },
        });
        const routing: Routing = { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 100 } } };
        const budget = new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });
        const scoped = gateway.scope({ appId: "p", workspaceId: "w", workspaceCapUsd: 100, routing, stepName: "gen", budget, onDelta: () => void (streamed += 1) });
        let consumed = "";
        let done = false;
        try {
          for await (const item of scoped.stream({ system: "s", turn: [{ role: "user", content: "q" }] })) {
            if (item.type === "delta") consumed += item.text;
            else done = true;
          }
        } catch (e) {
          expect(e).toBeInstanceOf(OssuaryError);
        }
        // Every request after the first was made before any delta reached the caller.
        deltasBefore.slice(1).forEach((n) => expect(n).toBe(0));
        // What the caller saw came from one attempt only.
        if (done) expect(["COMPLETE ANSWER", ""]).toContain(consumed);
        else expect(["", "PARTIAL TEXT", "CUT", "COMPLETE ANSWER"]).toContain(consumed);
      }),
      { numRuns: 150 },
    );
  });
});
