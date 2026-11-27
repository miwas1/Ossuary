// MCP handler tests on PGlite (02-skeleton-complete Requirements 15 to 17).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { McpToolError } from "../errors.ts";
import { fakeModelRegister } from "../gateway/fake.ts";
import { defineApp } from "../harness/define-app.ts";
import { generateEvaluate } from "../harness/generate-evaluate.ts";
import { fakeGateway, memDb, tempApp } from "../harness/__tests__/helpers.ts";
import type { Step, Verdict } from "../harness/types.ts";
import { createMcpHandler, idempotentTaskId, isUniqueViolation, STANDARD_TOOLS } from "./handler.ts";
import { callerFor, parseKeys } from "./keys.ts";
import { hitRateLimit } from "./rate-limit.ts";
import { loadSkills, parseSkill } from "./skills.ts";
import { mcpTestApp, shout } from "./__tests__/app.ts";
import { callTool, MODERN, rpc } from "./__tests__/rpc.ts";

const KEY = "test-key-123456";
const env = { OSSUARY_MCP_KEY: KEY, OSSUARY_MCP_KEYS: "bob:bob-key-123456,carol:carol-key-123456,dave:dave-key-123456" };

describe("keys (Requirement 16.1)", () => {
  it("maps keys to callers and rejects anything else", () => {
    const keys = parseKeys(env);
    expect(callerFor(`Bearer ${KEY}`, keys)).toBe("default");
    expect(callerFor("Bearer bob-key-123456", keys)).toBe("bob");
    expect(callerFor("Bearer nope", keys)).toBeUndefined();
    expect(callerFor(null, keys)).toBeUndefined();
    expect(parseKeys({})).toEqual([]);
  });
});

describe("skills (Requirement 17)", () => {
  it("parses front matter and rejects bad Skills", () => {
    expect(parseSkill("a", "---\nname: a\ndescription: Use for a.\n---\nbody", "app")).toMatchObject({ name: "a", uri: "skill://app/a", body: "body" });
    expect(() => parseSkill("a", "no front matter", "app")).toThrow(/front matter/);
    expect(() => parseSkill("a", "---\nname: b\ndescription: x\n---\n", "app")).toThrow(/folder name/);
    expect(() => parseSkill("a", "---\nname: a\ndescription: ''\n---\n", "app")).toThrow(/when to use/);
    expect(() => parseSkill("a", `---\nname: a\ndescription: x\n---\n${"word ".repeat(3000)}`, "app")).toThrow(/under 5000/);
  });

  it("checks product.yaml's declared Skills exist", () => {
    const app = mcpTestApp();
    expect(loadSkills(app.dir, { appId: "t", declared: ["demo"] })).toHaveLength(1);
    expect(() => loadSkills(app.dir, { appId: "t", declared: ["missing"] })).toThrow(/doesn't exist/);
  });
});

describe("MCP handler on PGlite", () => {
  let db: DbHandle;
  beforeAll(async () => {
    db = await memDb();
  }, 60_000);
  afterAll(() => db.close());

  const handlerFor = (app = mcpTestApp(), extraEnv: Record<string, string> = {}) => {
    const { gateway } = fakeGateway((req) => ({ kind: "ok", text: `echo ${String((req.segments.at(-1)!.parts[0] as { text: string }).text)}` }));
    return createMcpHandler(app, { db: async () => db, gateway: () => gateway, env: { ...env, ...extraEnv }, tools: { shout }, input: z.object({ topic: z.string() }) });
  };

  it("needs an app tool implementation for every declared tool, and the reverse (Requirement 15.8)", () => {
    const { gateway } = fakeGateway([]);
    expect(() => createMcpHandler(mcpTestApp(), { db: async () => db, gateway: () => gateway, env })).toThrow(/no implementation/);
    expect(() => createMcpHandler(mcpTestApp({ tools: [] }), { db: async () => db, gateway: () => gateway, env, tools: { shout } })).toThrow(/not declared/);
  });

  it("answers 401 without a valid key, and when no key is configured (Requirement 16.2)", async () => {
    const h = handlerFor();
    expect((await rpc(h, "tools/list", {}, null)).status).toBe(401);
    expect((await rpc(h, "tools/list", {}, "wrong")).status).toBe(401);
    const { gateway } = fakeGateway([]);
    const none = createMcpHandler(mcpTestApp(), { db: async () => db, gateway: () => gateway, env: {}, tools: { shout } });
    const r = await rpc(none, "tools/list", {});
    expect(r.status).toBe(401);
    expect(r.text).toMatch(/no MCP key is configured/);
  });

  it("lists the four standard tools, the app tool and the Skill (Requirements 15.2, 17.4)", async () => {
    const h = handlerFor();
    const tools = await rpc(h, "tools/list", {});
    expect(tools.status).toBe(200);
    expect(tools.body.result!.tools!.map((t) => t.name).sort()).toEqual([...STANDARD_TOOLS, "shout"].sort());
    const resources = await rpc(h, "resources/list", {});
    expect(resources.body.result!.resources!.map((r) => r.uri)).toEqual([expect.stringMatching(/^skill:\/\/testapp\/demo$/)]);
    const read = await rpc(h, "resources/read", { uri: resources.body.result!.resources![0]!.uri });
    expect(read.body.result!.contents![0]!.text).toMatch(/name: demo/);
    expect((await callTool(h, "shout", { word: "boo" })).body.result!.structuredContent).toEqual({ word: "BOO" });
  });

  it("runs a task, reports status and result, takes feedback, and audits every call (Requirements 15.3 to 15.7, 16.5)", async () => {
    const h = handlerFor();
    const run = await callTool(h, "run", { input: { topic: "owl" } });
    const { task_id, status } = run.body.result!.structuredContent as { task_id: string; status: string };
    expect(status).toBe("completed");
    const st = await callTool(h, "status", { task_id });
    expect(st.body.result!.structuredContent).toMatchObject({ task_id, status: "completed", approvals_waiting: [] });
    const res = await callTool(h, "result", { task_id });
    expect(res.body.result!.structuredContent).toMatchObject({ status: "completed", output: { candidate: "echo owl", accepted: true }, refusal: null, summary: expect.stringMatching(/^Completed in 2 steps/) });
    const fb = await callTool(h, "feedback", { task_id, rating: 1, note: "nice" });
    const { feedback_id } = fb.body.result!.structuredContent as { feedback_id: string };
    const rows = await db.execute(sql`select rating, caller from bones.feedback where id = ${feedback_id}`);
    expect(rows[0]).toMatchObject({ rating: 1, caller: "default" });
    const events = await db.execute(sql`select event, actor, on_behalf_of from bones.audit_events where event like 'mcp.%' and task_id = ${task_id}`);
    expect(events.map((e) => e.event).sort()).toEqual(["mcp.feedback", "mcp.result", "mcp.run", "mcp.status"]);
    expect(events.every((e) => e.actor === "mcp:default" && e.on_behalf_of === "mcp:default")).toBe(true);
    const tasks = await db.execute(sql`select workspace_id from bones.tasks where id = ${task_id}`);
    expect(tasks[0]?.workspace_id).toBe("mcp:default");
  });

  it("validates run input against the app's schema", async () => {
    const r = await callTool(handlerFor(), "run", { input: { wrong: 1 } });
    expect(r.body.result?.isError ?? r.body.error !== undefined).toBe(true);
  });

  it("reuses the task for a repeated idempotency key (Requirement 15.4)", async () => {
    const h = handlerFor();
    const a = await callTool(h, "run", { input: { topic: "fox" }, idempotency_key: "k1" });
    const b = await callTool(h, "run", { input: { topic: "fox" }, idempotency_key: "k1" });
    expect(a.body.result!.structuredContent).toEqual(b.body.result!.structuredContent);
    expect((a.body.result!.structuredContent as { task_id: string }).task_id).toBe(idempotentTaskId("testapp", "default", "k1"));
    const n = await db.execute(sql`select count(*)::int as n from bones.tasks where id = ${idempotentTaskId("testapp", "default", "k1")}`);
    expect(n[0]?.n).toBe(1);
  });

  it("hides one caller's tasks from another (Requirement 15.9)", async () => {
    const h = handlerFor();
    const run = await callTool(h, "run", { input: { topic: "bat" } });
    const { task_id } = run.body.result!.structuredContent as { task_id: string };
    const other = await callTool(h, "result", { task_id }, "bob-key-123456");
    expect(other.body.result!.isError).toBe(true);
    expect(other.body.result!.content![0]!.text).toMatch(/no task/);
  });

  it("rate limits each caller across handlers that share a database (Requirements 16.3, 16.4)", async () => {
    const app = mcpTestApp({ limit: 3 });
    const one = handlerFor(app);
    const two = handlerFor(app);
    const statuses: number[] = [];
    for (const h of [one, two, one, two]) statuses.push((await rpc(h, "tools/list", {}, "carol-key-123456")).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    const last = await rpc(one, "tools/list", {}, "carol-key-123456");
    expect(last.headers.get("retry-after")).toMatch(/^\d+$/);
    // Another caller has its own count.
    expect((await rpc(one, "tools/list", {}, "dave-key-123456")).status).toBe(200);
  });

  it("gives each app its own task for the same caller and idempotency key (HAR-07)", async () => {
    const generate: Step<{ input: { topic: string } }, string> = { name: "generate", kind: "model", run: async ({ input }, ctx) => (await ctx.gateway.call({ system: "w", turn: [{ role: "user", content: input.topic }] })).value };
    const evaluate: Step<unknown, Verdict> = { name: "evaluate", kind: "model", run: async () => ({ pass: true, score: 1, feedback: "" }) };
    const dir = tempApp({ id: "otherapp", code: "GEN-A1-R1", routing: { generate: { tier: "small", effort: "low" }, evaluate: { tier: "mid", effort: "low", role: "judge" } }, extra: { interfaces: { mcp: { path: "/api/mcp", tools: [] } } } });
    const other = defineApp({ dir, pattern: generateEvaluate({ generate, evaluate: evaluate as never, maxRounds: 1 }), models: fakeModelRegister() });
    const { gateway } = fakeGateway(() => ({ kind: "ok", text: "fine" }));
    const b = createMcpHandler(other, { db: async () => db, gateway: () => gateway, env, input: z.object({ topic: z.string() }) });
    const ra = await callTool(handlerFor(), "run", { input: { topic: "a" }, idempotency_key: "shared" });
    const rb = await callTool(b, "run", { input: { topic: "b" }, idempotency_key: "shared" });
    const idA = (ra.body.result!.structuredContent as { task_id: string }).task_id;
    const idB = (rb.body.result!.structuredContent as { task_id: string }).task_id;
    expect(idA).toBe(idempotentTaskId("testapp", "default", "shared"));
    expect(idB).toBe(idempotentTaskId("otherapp", "default", "shared"));
    expect(idA).not.toBe(idB);
    expect((await callTool(b, "result", { task_id: idB })).body.result!.structuredContent).toMatchObject({ status: "completed" });
  });

  it("gives concurrent runs with one idempotency key one task, and no error (HAR-07)", async () => {
    const h = handlerFor();
    const runs = await Promise.all(Array.from({ length: 5 }, () => callTool(h, "run", { input: { topic: "race" }, idempotency_key: "race-1", wait_ms: 5_000 })));
    for (const r of runs) {
      expect(r.body.result!.isError, r.body.result!.content?.[0]?.text).toBeFalsy();
      expect((r.body.result!.structuredContent as { task_id: string }).task_id).toBe(idempotentTaskId("testapp", "default", "race-1"));
    }
    const n = await db.execute(sql`select count(*)::int as n from bones.tasks where id = ${idempotentTaskId("testapp", "default", "race-1")}`);
    expect(n[0]?.n).toBe(1);
    expect(isUniqueViolation({ cause: { cause: { code: "23505" } } })).toBe(true);
    expect(isUniqueViolation(new Error("23505"))).toBe(false);
  });

  it("tells a caller an exception's class, never its text, unless the tool meant it for them (SEC-03)", async () => {
    const leaky = { description: "Fails", input: z.object({ x: z.string() }), output: z.object({ x: z.string() }), run: async (): Promise<never> => Promise.reject(new TypeError('Failed query: insert into bones.tasks values ($1) params: secret-topic')) };
    const polite = { description: "Fails politely", input: z.object({ x: z.string() }), output: z.object({ x: z.string() }), run: async (): Promise<never> => Promise.reject(new McpToolError("no such comparison in this workspace")) };
    const { gateway } = fakeGateway([]);
    const h = createMcpHandler(mcpTestApp({ tools: ["leaky", "polite"] }), { db: async () => db, gateway: () => gateway, env, tools: { leaky, polite } });
    const bad = await callTool(h, "leaky", { x: "1" });
    expect(bad.body.result!.isError).toBe(true);
    expect(bad.body.result!.content![0]!.text).toBe("the tool failed (TypeError)");
    expect(bad.text).not.toMatch(/insert|secret-topic|Failed query/);
    expect((await callTool(h, "polite", { x: "1" })).body.result!.content![0]!.text).toBe("no such comparison in this workspace");
  });

  it("redacts a feedback note and audits an unkeyed run against its task (OPS-09, Requirement 16.5)", async () => {
    const h = handlerFor();
    const run = await callTool(h, "run", { input: { topic: "kite" } });
    const { task_id } = run.body.result!.structuredContent as { task_id: string };
    const audited = await db.execute(sql`select task_id from bones.audit_events where event = 'mcp.run' and task_id = ${task_id}`);
    expect(audited).toHaveLength(1);
    const fb = await callTool(h, "feedback", { task_id, rating: -1, note: "call ada on 0803 123 4567 or ada@example.com" });
    const { feedback_id } = fb.body.result!.structuredContent as { feedback_id: string };
    const row = (await db.execute(sql`select note from bones.feedback where id = ${feedback_id}`))[0]!;
    expect(row.note).toBe("call ada on [phone] or [email]");
  });

  it("answers GET and DELETE with 405 before authenticating or counting them (INT-01)", async () => {
    const h = handlerFor(mcpTestApp({ limit: 1 }), { OSSUARY_MCP_KEYS: `${env.OSSUARY_MCP_KEYS},erin:erin-key-123456` });
    for (const method of ["GET", "DELETE", "GET"]) {
      const res = await h(new Request("http://localhost/api/mcp", { method, headers: { authorization: "Bearer erin-key-123456", accept: "text/event-stream" } }));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    // Erin's one request a minute is still there for a POST.
    expect((await rpc(h, "tools/list", {}, "erin-key-123456")).status).toBe(200);
  });

  it("serves protocol revision 2026-07-28 per request, with no session (INT-01)", async () => {
    const h = handlerFor();
    const tools = await rpc(h, "tools/list", {}, undefined, MODERN);
    expect(tools.status, tools.text).toBe(200);
    expect(tools.headers.get("mcp-session-id")).toBeNull();
    expect(tools.body.result!.tools!.map((t) => t.name).sort()).toEqual([...STANDARD_TOOLS, "shout"].sort());
    expect((await callTool(h, "shout", { word: "boo" }, undefined, MODERN)).body.result!.structuredContent).toEqual({ word: "BOO" });
    const run = await callTool(h, "run", { input: { topic: "wren" } }, undefined, MODERN);
    const { task_id } = run.body.result!.structuredContent as { task_id: string };
    expect((await callTool(h, "result", { task_id }, undefined, MODERN)).body.result!.structuredContent).toMatchObject({ status: "completed", output: { candidate: "echo wren" } });
    const skill = await rpc(h, "resources/read", { uri: "skill://testapp/demo" }, undefined, MODERN);
    expect(skill.body.result!.contents![0]!.text).toMatch(/name: demo/);
    // The key is checked before the SDK sees the request, whichever revision it speaks.
    expect((await rpc(h, "tools/list", {}, "wrong", MODERN)).status).toBe(401);
  });

  it("still serves a 2025-11-25 client, stateless (INT-01)", async () => {
    const h = handlerFor();
    const tools = await rpc(h, "tools/list", {}, undefined, "2025-11-25");
    expect(tools.status).toBe(200);
    expect(tools.headers.get("mcp-session-id")).toBeNull();
    expect(tools.body.result!.tools!.map((t) => t.name)).toContain("run");
    expect((await callTool(h, "shout", { word: "boo" }, undefined, "2025-11-25")).body.result!.structuredContent).toEqual({ word: "BOO" });
  });

  it("answers a version it doesn't speak with -32022 and the versions it does (INT-01)", async () => {
    const h = handlerFor();
    const future = await rpc(h, "tools/list", {}, undefined, "2027-01-01");
    expect(future.status).toBe(400);
    expect(future.body.error!.code).toBe(-32022);
    expect(future.body.error!.message).toMatch(/^unsupported MCP protocol version "2027-01-01": this server speaks 2026-07-28, 2025-11-25, /);
    expect(future.body.error!.data).toEqual({ supported: expect.arrayContaining(["2026-07-28", "2025-11-25", "2025-06-18"]), requested: "2027-01-01" });
    // A header that isn't a version string is never echoed.
    const odd = await rpc(h, "tools/list", {}, undefined, "<b>9999</b>");
    expect(odd.status).toBe(400);
    expect(odd.text).not.toContain("<b>");
    expect(odd.body.error!.data).toEqual({ supported: expect.arrayContaining(["2026-07-28"]) });
    // A 2026-era envelope naming an unknown revision, with no header, gets the same code from the SDK.
    const bare = await h(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2027-01-01", "io.modelcontextprotocol/clientCapabilities": {} } } }),
      }),
    );
    expect(bare.status).toBe(400);
    expect(((await bare.json()) as { error: { code: number; data: { supported: string[] } } }).error).toMatchObject({ code: -32022, data: { supported: ["2026-07-28"] } });
  });

  it("acknowledges a subscriptions/listen with nothing to send and closes it (INT-01)", async () => {
    const res = await rpc(handlerFor(), "subscriptions/listen", { notifications: { toolsListChanged: true, resourcesListChanged: true } }, undefined, MODERN);
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/"method":"notifications\/subscriptions\/acknowledged","params":\{"notifications":\{\}/);
  });

  it("counts atomically: parallel hits never exceed the limit", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => hitRateLimit(db, "parallel", 5, Date.parse("2026-11-27T10:00:30Z"))));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it("prunes windows older than two days when a new window opens", async () => {
    const t = Date.parse("2026-11-27T10:00:30Z");
    await hitRateLimit(db, "old-caller", 5, t - 3 * 86_400_000);
    await hitRateLimit(db, "recent-caller", 5, t - 3_600_000);
    await hitRateLimit(db, "pruner", 5, t);
    const keys = (await db.execute(sql`select key from bones.rate_limits where key in ('old-caller', 'recent-caller')`)).map((r) => r.key);
    expect(keys).toEqual(["recent-caller"]);
  });
});
