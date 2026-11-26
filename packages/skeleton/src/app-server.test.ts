// The app server and the dashboard query (02-skeleton-complete Requirements 20 and 21).
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createAppServer } from "./app-server.ts";
import { createFakeProvider } from "./gateway/fake.ts";
import { decideApproval } from "./guard/approval.ts";
import { mcpTestApp, shout } from "./mcp/__tests__/app.ts";
import { callTool } from "./mcp/__tests__/rpc.ts";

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
