import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetExceeded } from "../errors.ts";
import { createFakeProvider, fakeModelRegister, type FakeOutcome } from "../gateway/fake.ts";
import { createGateway } from "../gateway/gateway.ts";
import type { ProviderRequest, ToolCall } from "../gateway/types.ts";
import { createToolRegistry, type ToolDef } from "../guard/tools.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { memorySpanSink, span, withTrace } from "../trace/trace.ts";
import { Budget } from "./budget.ts";
import { runToolLoop } from "./tool-loop.ts";
import type { RunContext } from "./types.ts";

const tools: ToolDef<never, unknown>[] = [
  { name: "ok_tool", description: "works", input: z.object({ n: z.int() }), privileged: false, run: async ({ n }: { n: number }) => n * 2 },
  { name: "boom", description: "throws", input: z.object({}), privileged: false, run: async () => { throw new Error("boom"); } },
  { name: "taint_me", description: "untrusted", input: z.object({}), privileged: false, taints: true, run: async () => "web text" },
  { name: "secret", description: "privileged", input: z.object({}), privileged: true, run: async () => "s" },
] as unknown as ToolDef<never, unknown>[];

const call = fc.record({
  name: fc.constantFrom("ok_tool", "boom", "taint_me", "secret", "missing"),
  valid: fc.boolean(),
});
const turnArb = fc.oneof(fc.constant<"final">("final"), fc.array(call, { minLength: 1, maxLength: 3 }));

describe("tool loop properties", () => {
  // Feature: 03-skeleton-hardening, Property P3-4: No tool call is dropped
  it("P3-4: every tool call gets exactly one result in the next request, or is named as unanswered by a stopped run", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(turnArb, { minLength: 1, maxLength: 6 }), fc.integer({ min: 1, max: 6 }), async (turns, steps) => {
        const issued: ToolCall[][] = [];
        const fake = createFakeProvider((_req: ProviderRequest, n: number): FakeOutcome => {
          const t = turns[n] ?? "final";
          if (t === "final") return { kind: "ok", text: "done" };
          const calls = t.map((c, i) => ({ id: `t${n}c${i}`, name: c.name, input: c.valid ? (c.name === "ok_tool" ? { n: i } : {}) : { n: "not a number", extra: [1] } }));
          issued[n] = calls;
          return { kind: "tool_calls", calls };
        });
        const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {} });
        const budget = new Budget({ steps, tokens: 1e7, activeMs: 60_000, spendMicros: 1e10 });
        budget.startStep();
        let tainted = false;
        const registry = createToolRegistry(tools, () => tainted, () => ({ taskId: "t", approve: async () => ({ status: "auto", approvalId: "x", rule: "auto" }) }) as unknown as RunContext);
        const scoped = gateway.scope({ appId: "a", workspaceId: "w", workspaceCapUsd: 1e4, routing: { steps: { act: { tier: "small", effort: "low" } } }, stepName: "act", budget, guard: { tainted: () => tainted, privileged: new Set(["secret"]) } });
        const sink = memorySpanSink();
        let error: unknown;
        try {
          await withTrace({ sink, appId: "a" }, () =>
            span("step act", {}, () =>
              runToolLoop(
                { gateway: scoped, tools: registry, taint: () => void (tainted = true), startTurn: () => budget.startStep(), stepsLeft: () => budget.view().remaining().steps },
                { system: "s", turn: [{ role: "user", content: "go" }] },
              ),
            ),
          );
        } catch (e) {
          error = e;
        }
        const unanswered = (sink.spans.find((s) => s.name === "step act")?.attributes[OSSUARY.toolUnanswered] as string[] | undefined) ?? [];
        issued.forEach((calls, n) => {
          if (!calls) return;
          const next = fake.requests[n + 1];
          const resultIds = next ? next.segments.at(-1)!.parts.filter((p) => p.type === "tool_result").map((p) => (p as { id: string }).id) : [];
          for (const c of calls) {
            const answered = resultIds.filter((id) => id === c.id).length;
            if (answered === 0) {
              // Not answered: only allowed when the run stopped and named it.
              expect(error).toBeInstanceOf(BudgetExceeded);
              expect(unanswered).toContain(c.id);
            } else {
              expect(answered).toBe(1);
            }
          }
          if (next) expect(resultIds.sort()).toEqual(calls.map((c) => c.id).sort());
        });
      }),
      { numRuns: 200 },
    );
  });
});
