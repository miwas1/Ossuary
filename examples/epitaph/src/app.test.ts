// Epitaph end to end on in-memory PGlite with the fake provider: a task, health, and MCP.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "./server.ts";

const KEY = "test-key-0123456789";
const server = createServer({ NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake" });

describe("Epitaph", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
  });

  it("answers its health check", { timeout: 60_000 }, async () => {
    const res = await server.health();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", app: "epitaph", code: "GEN-A1-R1", provider: "fake" });
  });

  it("runs a task from the browser's routes: start, follow the stream, read the result, rate it", { timeout: 60_000 }, async () => {
    let cookie = "";
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await server.handle(new Request(`http://localhost${path}`, { method, headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return res;
    };
    const made = await call("POST", "/api/tasks", { input: { subject: "Windows XP" } });
    expect(made.status).toBe(202);
    const { id } = (await made.json()) as { id: string };
    // The worker started with the first request; the stream ends when the task does.
    const events = await (await call("GET", `/api/tasks/${id}/events`)).text();
    expect(events).toContain('event: done\ndata: {"status":"completed"}');
    expect(events).toContain("event: delta");
    expect(await (await call("GET", `/api/tasks/${id}`)).json()).toMatchObject({ status: "completed" });
    expect((await call("POST", `/api/tasks/${id}/feedback`, { rating: 1 })).status).toBe(201);
    // Another visitor can't see it.
    expect((await server.handle(new Request(`http://localhost/api/tasks/${id}`))).status).toBe(404);
  });

  it("lists the four standard tools over MCP and runs a task", { timeout: 60_000 }, async () => {
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: (input, init) => server.mcp(new Request(input, init)),
    });
    const client = new Client({ name: "epitaph-test", version: "1.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["feedback", "result", "run", "status"]);
    const run = await client.callTool({ name: "run", arguments: { input: { subject: "Windows XP" } } });
    expect(run.structuredContent).toMatchObject({ status: "completed" });
    await client.close();
  });
});
