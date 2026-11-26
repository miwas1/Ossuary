// An MCP client lists Echo's four standard tools and calls them (02-skeleton-complete Requirement 15.10).
// The SDK's own client speaks Streamable HTTP; its fetch goes straight to Echo's /api/mcp handler.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, describe, expect, it } from "vitest";
import { createEchoServer } from "./server.ts";

const KEY = "echo-test-key-0123456789";
const server = createEchoServer({ NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake" });

async function connect() {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${KEY}` } },
    fetch: (input, init) => server.mcp(new Request(input, init)),
  });
  const client = new Client({ name: "echo-test-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

describe("Echo over MCP", () => {
  afterAll(async () => (await server.db()).close());

  it("lists the four standard tools and Echo's app tool, and serves its Skill", { timeout: 60_000 }, async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["count_words", "feedback", "result", "run", "status"]);
    for (const t of tools) expect(t.outputSchema, t.name).toBeDefined();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(["skill://echo/epitaph-style"]);
    await client.close();
  });

  it("calls run, status, result and feedback", { timeout: 60_000 }, async () => {
    const client = await connect();
    const run = await client.callTool({ name: "run", arguments: { input: { topic: "a lighthouse keeper" } } });
    const { task_id, status } = run.structuredContent as { task_id: string; status: string };
    expect(status).toBe("completed");
    const st = await client.callTool({ name: "status", arguments: { task_id } });
    expect(st.structuredContent).toMatchObject({ status: "completed", approvals_waiting: [] });
    const res = await client.callTool({ name: "result", arguments: { task_id } });
    expect(res.structuredContent).toMatchObject({ status: "completed", output: { accepted: true, candidate: "Here lies a lighthouse keeper, faithful to the very last." } });
    expect((res.structuredContent as { summary: string }).summary).toMatch(/^Completed in 2 steps/);
    const fb = await client.callTool({ name: "feedback", arguments: { task_id, rating: 1 } });
    expect(fb.structuredContent).toMatchObject({ task_id });
    const words = await client.callTool({ name: "count_words", arguments: { text: "Here lies the keeper." } });
    expect(words.structuredContent).toEqual({ words: 4, within_limit: true, limit: 25 });
    await client.close();
  });

  it("refuses a client without the key", async () => {
    const res = await server.mcp(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" }));
    expect(res.status).toBe(401);
  });
});
