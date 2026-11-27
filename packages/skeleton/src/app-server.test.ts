// The app server and the dashboard query (02-skeleton-complete Requirements 20 and 21).
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { appProviderMode, createAppServer } from "./app-server.ts";
import { createFakeProvider, fakeModelRegister } from "./gateway/fake.ts";
import { decideApproval } from "./guard/approval.ts";
import { defineApp } from "./harness/define-app.ts";
import { generateEvaluate } from "./harness/generate-evaluate.ts";
import { tempApp } from "./harness/__tests__/helpers.ts";
import type { Step, Verdict } from "./harness/types.ts";
import { mcpTestApp, shout } from "./mcp/__tests__/app.ts";
import { callTool, rpc } from "./mcp/__tests__/rpc.ts";
import { servingProblem } from "./runtime/readiness.ts";

const echo = () => createFakeProvider((req) => ({ kind: "ok", text: `echo ${(req.segments.at(-1)!.parts[0] as { text: string }).text}` }));

describe("createAppServer (Requirement 21)", () => {
  it("serves health, MCP and the dashboard on one in-memory database", { timeout: 60_000 }, async () => {
    const base = mcpTestApp();
    const server = createAppServer({ app: () => base, fakeProvider: echo, tools: { shout }, env: { OSSUARY_MCP_KEY: "test-key-123456" } });
    expect(server.mode).toBe("fake");
    const health = await server.health();
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", app: "testapp", code: "GEN-A1-R1", provider: "fake", db: "pglite" });

    expect((await callTool(server.mcp, "run", { input: { topic: "owl" } }, null)).status).toBe(401);
    const run = await callTool(server.mcp, "run", { input: { topic: "owl" } });
    expect(run.body.result!.structuredContent).toMatchObject({ status: "completed" });

    const db = await server.db();
    await db.execute(sql`
      insert into bones.eval_runs (id, app_id, set_name, summary, provider, k)
      values ('r1', 'testapp', 'core', ${JSON.stringify({ passAt1: 0.9, passK: 0.8, failures: 1, k: 3 })}::jsonb, 'fake', 3),
             ('r2', 'testapp', 'safety', ${JSON.stringify({ passAt1: 1, passK: 1, failures: 0, k: 1 })}::jsonb, 'fake', 1)`);
    await db.execute(sql`insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input) values ('w1', 'testapp', 'local', 'GEN-A1-R1', 't', 'waiting', '{}'::jsonb)`);
    await db.execute(sql`insert into bones.approvals (id, task_id, action, status) values ('ap1', 'w1', 'export', 'pending'), ('ap2', 'w1', 'post', 'pending')`);
    await decideApproval(db, { id: "ap2", decision: "approved", decidedBy: "ada" });

    const { data, calibration, mode } = await server.dashboard();
    expect(mode).toBe("fake");
    expect(data.quality.map((q) => [q.set, q.passAt1, q.k, q.provider])).toEqual([
      ["core", 0.9, 3, "fake"],
      ["safety", 1, 1, "fake"],
    ]);
    expect(data.cost.completed).toBe(1);
    expect(data.cost.costPerSuccessMicros).toBeGreaterThan(0);
    expect(data.latency.samples).toBe(1);
    expect(data.safety).toEqual({ safetyFailures: 0, taintedTasks: 0, pendingApprovals: 1, refusals: 0 });
    expect(calibration.calibrated).toBe(false);
  });

  it("answers 503 when the database can't be reached", async () => {
    const server = createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env: { DATABASE_URL: "mysql://nope" } });
    const res = await server.health();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toMatch(/mysql/);
  });

  it("refuses fake mode without a fake provider", () => {
    expect(() => createAppServer({ app: () => mcpTestApp(), env: {} })).toThrow(/needs a fakeProvider/);
  });
});

describe("serving checks (D-120, D-121)", () => {
  it("names the first missing setting, and nothing when the server can serve", () => {
    const live = { WORKSPACE_SECRET: "s", DAILY_SPEND_CAP_USD: "5" };
    expect(servingProblem({}, "fake")).toBeUndefined();
    expect(servingProblem(live, "live")).toBeUndefined();
    expect(servingProblem({ DAILY_SPEND_CAP_USD: "5" }, "live")).toMatch(/WORKSPACE_SECRET/);
    expect(servingProblem({ WORKSPACE_SECRET: "s" }, "live")).toMatch(/DAILY_SPEND_CAP_USD is not set/);
    expect(servingProblem({ ...live, DAILY_SPEND_CAP_USD: "-1" }, "live")).toMatch(/positive number/);
    // In production a missing DATABASE_URL would mean in-memory PGlite, unless that is asked for; the build is not serving.
    expect(servingProblem({ NODE_ENV: "production" }, "fake")).toMatch(/DATABASE_URL is not set.*OSSUARY_ALLOW_MEMORY_DB=true/);
    expect(servingProblem({ NODE_ENV: "production", OSSUARY_ALLOW_MEMORY_DB: "true" }, "fake")).toBeUndefined();
    expect(servingProblem({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }, "fake")).toBeUndefined();
    expect(servingProblem({ NODE_ENV: "production", DATABASE_URL: "postgres://x" }, "fake")).toBeUndefined();
  });

  it("fails health, the routes and MCP when a production server has no DATABASE_URL", { timeout: 60_000 }, async () => {
    const server = createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env: { NODE_ENV: "production", OSSUARY_MCP_KEY: "test-key-123456" }, autoStart: false });
    const health = await server.health();
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ status: "error", problem: expect.stringMatching(/DATABASE_URL is not set/) });
    expect((await server.handle(new Request("http://localhost/api/approvals"))).status).toBe(503);
    expect((await rpc(server.mcp, "tools/list", {})).status).toBe(503);
    expect(server.unavailable()).toMatch(/DATABASE_URL/);
    const allowed = createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env: { NODE_ENV: "production", OSSUARY_ALLOW_MEMORY_DB: "1" }, autoStart: false });
    expect((await allowed.health()).status).toBe(200);
  });

  it("fails health in live mode without WORKSPACE_SECRET or DAILY_SPEND_CAP_USD", async () => {
    for (const env of [{ OSSUARY_PROVIDER: "live", DAILY_SPEND_CAP_USD: "5" }, { OSSUARY_PROVIDER: "live", WORKSPACE_SECRET: "a-long-test-secret" }]) {
      const res = await createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env, autoStart: false }).health();
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ status: "error", provider: "live" });
    }
  });
});

describe("provider mode (D-88, D-140)", () => {
  it("goes live only on a key for a vendor the app's allowlist permits", () => {
    expect(appProviderMode({})).toBe("fake");
    expect(appProviderMode({ OPENAI_API_KEY: "k" })).toBe("live");
    expect(appProviderMode({ OPENAI_API_KEY: "k" }, ["anthropic"])).toBe("fake");
    expect(appProviderMode({ ANTHROPIC_API_KEY: "k" }, ["anthropic"])).toBe("live");
    expect(appProviderMode({ OPENAI_API_KEY: "k", OSSUARY_PROVIDER: "live" }, ["anthropic"])).toBe("live");
    expect(appProviderMode({ ANTHROPIC_API_KEY: "k", OSSUARY_PROVIDER: "fake" })).toBe("fake");
  });

  it("keeps an Anthropic-only app on the fake provider when only an OpenAI key is in its environment", { timeout: 60_000 }, () => {
    const generate: Step<{ input: { topic: string } }, string> = { name: "generate", kind: "model", run: async () => "x" };
    const evaluate: Step<unknown, Verdict> = { name: "evaluate", kind: "model", run: async () => ({ pass: true, score: 1, feedback: "" }) };
    const dir = tempApp({ code: "GEN-A1-R1", routing: { generate: { tier: "small", effort: "low" }, evaluate: { tier: "mid", effort: "low", role: "judge" } }, extra: { models: { vendors: ["anthropic"], tiers: ["small", "mid"] } } });
    const made: unknown[] = [];
    const server = createAppServer({
      app: (o) => {
        made.push(o.models);
        return defineApp({ dir, pattern: generateEvaluate({ generate, evaluate: evaluate as never, maxRounds: 1 }), models: o.models ?? fakeModelRegister() });
      },
      fakeProvider: echo,
      // A placeholder key, never used: the app stays on the fake provider, which is the point.
      env: { OPENAI_API_KEY: "placeholder-not-a-key" },
      autoStart: false,
    });
    expect(server.mode).toBe("fake");
    expect(made).toHaveLength(1);
  });
});
