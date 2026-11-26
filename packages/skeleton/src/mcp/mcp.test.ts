// MCP handler tests on PGlite (02-skeleton-complete Requirements 15 to 17).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { fakeGateway, memDb } from "../harness/__tests__/helpers.ts";
import { createMcpHandler, idempotentTaskId, STANDARD_TOOLS } from "./handler.ts";
import { callerFor, parseKeys } from "./keys.ts";
import { hitRateLimit } from "./rate-limit.ts";
import { loadSkills, parseSkill } from "./skills.ts";
import { mcpTestApp, shout } from "./__tests__/app.ts";
import { callTool, rpc } from "./__tests__/rpc.ts";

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
    expect(events.map((e) => e.event).sort()).toEqual(["mcp.feedback", "mcp.result", "mcp.status"]);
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
    expect((a.body.result!.structuredContent as { task_id: string }).task_id).toBe(idempotentTaskId("default", "k1"));
    const n = await db.execute(sql`select count(*)::int as n from bones.tasks where id = ${idempotentTaskId("default", "k1")}`);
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

  it("counts atomically: parallel hits never exceed the limit", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => hitRateLimit(db, "parallel", 5, Date.parse("2026-11-27T10:00:30Z"))));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
});
