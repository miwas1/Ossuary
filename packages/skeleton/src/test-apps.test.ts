// 03-skeleton-hardening Requirement 12: one test app per pattern, each run end to end on the fake
// provider and PGlite through the public entry (D-114).
import { beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "./db/client.ts";
import { createFakeProvider, fakeModelRegister, type FakeScript } from "./gateway/fake.ts";
import { createGateway } from "./gateway/gateway.ts";
import { retrievalIndex } from "./harness/retrieval.ts";
import { memDb } from "./harness/__tests__/helpers.ts";

interface TestApp {
  createApp(models: unknown): { id: string; runTask(o: Record<string, unknown>): Promise<{ status: string; output?: unknown; error?: unknown; refusal?: unknown }> };
  input: unknown;
  fake: FakeScript;
  expectOutput(out: unknown): boolean;
  documents?: { id: string; title: string; body: string }[];
}

const PATTERNS = ["generate-evaluate", "pipeline", "planner-executor", "retrieval-answer", "monitor"] as const;

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);

async function runApp(name: string, over: { input?: unknown } = {}) {
  const mod = (await import(`../test-apps/${name}/app.ts`)) as TestApp;
  const app = mod.createApp(fakeModelRegister());
  const fake = createFakeProvider(mod.fake);
  const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {} });
  for (const d of mod.documents ?? []) await retrievalIndex(db, app.id).add("local", d);
  const result = await app.runTask({ input: over.input ?? mod.input, db, gateway });
  return { mod, result, fake };
}

describe("test apps end to end on the fake provider (03 Requirement 12)", () => {
  for (const name of PATTERNS) {
    it(`${name} completes with the output its pattern promises`, async () => {
      const { mod, result } = await runApp(name);
      expect(result.status, JSON.stringify(result.error ?? result.refusal ?? null)).toBe("completed");
      expect(mod.expectOutput(result.output)).toBe(true);
    });
  }

  it("retrieval-answer says it doesn't know, and escalates, when no passage is relevant (UX-04)", async () => {
    const { result } = await runApp("retrieval-answer", { input: { question: "Do you cover volcanoes?" } });
    expect(result.status).toBe("completed");
    expect(result.output).toEqual({ answer: "I don't know.", citations: [], escalated: true });
  });

  it("retrieval finds words deep in a long document, and falls back to any word when not all match (D-131)", async () => {
    const index = retrievalIndex(db, "retrieval-deep");
    const filler = "The handbook covers opening hours, uniforms and the canteen menu in detail. ".repeat(30);
    await index.add("ws", { id: "handbook", title: "Staff handbook", body: `${filler}Overtime is paid at one and a half times the hourly rate after forty hours. ${filler}` });
    const [hit] = await index.search("ws", "overtime hourly rate");
    expect(hit?.id).toBe("handbook");
    expect(hit?.snippet).toContain("one and a half times");
    expect(hit?.snippet).not.toMatch(/<\/?b>/);
    // A whole question has words the document lacks; the search still finds it.
    expect((await index.search("ws", "how is overtime calculated for weekend volunteers"))[0]?.id).toBe("handbook");
    expect(await index.search("ws", "volcano insurance")).toEqual([]);
    expect(await index.search("other-workspace", "overtime")).toEqual([]);
  });

  it("planner-executor sent its tool calls through the loop and the check ran on a different model", async () => {
    const { fake } = await runApp("planner-executor");
    const check = fake.requests.find((r) => r.segments.some((s) => s.kind === "system" && s.parts.some((p) => p.type === "text" && p.text.startsWith("Check"))));
    const exec = fake.requests.filter((r) => r.segments.some((s) => s.parts.some((p) => p.type === "tool_result")));
    expect(exec.length).toBeGreaterThan(0);
    expect(check?.modelId).not.toBe(exec[0]?.modelId);
  });
});
