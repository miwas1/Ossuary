// Feature: 02-skeleton-complete, Property 3: A tainted context never offers a privileged tool to a model
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { fakeModelRegister } from "../gateway/fake.ts";
import type { ToolSpec } from "../gateway/types.ts";
import { defineApp } from "../harness/define-app.ts";
import { pipeline } from "../harness/pipeline.ts";
import type { RunContext, Step } from "../harness/types.ts";
import { fakeGateway, memDb, tempApp } from "../harness/__tests__/helpers.ts";
import { quarantine } from "./quarantine.ts";
import type { ToolDef } from "./tools.ts";

// One move a step can make: quarantine some content, or call the model offering a set of tools.
type Move = { kind: "quarantine" } | { kind: "call"; offer: "registry" | "all" | "privileged-only" } | { kind: "taint" };

const moveArb: fc.Arbitrary<Move> = fc.oneof(
  fc.constant<Move>({ kind: "quarantine" }),
  fc.constant<Move>({ kind: "taint" }),
  fc.constantFrom<"registry" | "all" | "privileged-only">("registry", "all", "privileged-only").map((offer): Move => ({ kind: "call", offer })),
);

const toolsArb = fc.uniqueArray(fc.record({ name: fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/), privileged: fc.boolean() }), { minLength: 1, maxLength: 6, selector: (t) => t.name });

describe("Property 3: privileged tools and taint", () => {
  let db: DbHandle;
  beforeAll(async () => {
    db = await memDb();
  }, 60_000);
  afterAll(() => db.close());

  it("never sends a privileged tool schema to a model while tainted, and never lists one", { timeout: 300_000 }, async () => {
    const dir = tempApp({ code: "EXT-A2-R1", routing: { a: { tier: "small", effort: "low" }, b: { tier: "small", effort: "low" } } });
    await fc.assert(
      fc.asyncProperty(toolsArb, fc.array(fc.array(moveArb, { maxLength: 4 }), { minLength: 1, maxLength: 2 }), async (toolShapes, stepsMoves) => {
        const tools: ToolDef<unknown, unknown>[] = toolShapes.map((t) => ({ ...t, description: t.name, input: z.object({}), run: async () => null }));
        const privileged = new Set(toolShapes.filter((t) => t.privileged).map((t) => t.name));
        const all: ToolSpec[] = toolShapes.map((t) => ({ name: t.name, inputSchema: {} }));
        // Each request records whether the task was tainted when it was sent.
        const sent: { tainted: boolean; tools: string[] }[] = [];
        let current: RunContext | undefined;
        const { gateway } = fakeGateway((req) => {
          sent.push({ tainted: current?.tainted ?? false, tools: req.segments.filter((s) => s.kind === "tool").map((s) => s.tool!.name) });
          return { kind: "ok", text: JSON.stringify({ data: "ok", injection_signals: [] }) };
        });
        const listed: { tainted: boolean; names: string[] }[] = [];
        const steps: Step<unknown, unknown>[] = stepsMoves.map((moves, i) => ({
          name: i === 0 ? "a" : "b",
          kind: "model",
          async run(_input, ctx) {
            current = ctx;
            for (const m of moves) {
              listed.push({ tainted: ctx.tainted, names: ctx.tools.list().map((t) => t.name) });
              if (m.kind === "taint") ctx.taint("test");
              else if (m.kind === "quarantine") await quarantine(ctx, { input: "untrusted", schema: z.string() });
              else {
                const offer = m.offer === "registry" ? ctx.tools.list() : m.offer === "all" ? all : all.filter((t) => privileged.has(t.name));
                await ctx.gateway.call({ system: "s", tools: offer, turn: [{ role: "user", content: "go" }] }).catch(() => undefined);
              }
            }
            return null;
          },
        }));
        const app = defineApp({ dir, pattern: pipeline(steps), models: fakeModelRegister(), tools });
        await app.runTask({ db, gateway });
        for (const s of sent) if (s.tainted) expect(s.tools.filter((n) => privileged.has(n))).toEqual([]);
        for (const l of listed) if (l.tainted) expect(l.names.filter((n) => privileged.has(n))).toEqual([]);
        // The quarantine call itself never carries tools.
        expect(sent.filter((s) => s.tainted).every((s) => s.tools.every((n) => !privileged.has(n)))).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
