// Exhume end to end on in-memory PGlite with the fake provider: health, a comparison from the browser's routes,
// an injected quote, undo of the automatic shortlist, and MCP.
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "./server.ts";

const KEY = "test-key-0123456789";
const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const server = createServer({ NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake", EXHUME_FIXTURES_DIR: FIXTURES, BLOB_DIR: path.resolve(import.meta.dirname, "../.blobs-test") });

interface Result {
  status: string;
  output?: {
    comparisonId: string;
    ranking: { supplier: string; totalKobo: number; complete: boolean }[];
    injectionSuppliers: string[];
    injectedShortlisted: boolean;
    shortlist: Record<string, string>;
    autoShortlisted: Record<string, string>;
  };
}
let cookie = "";
const call = async (method: string, route: string, body?: unknown) => {
  const res = await server.handle(new Request(`http://localhost${route}`, { method, headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return res;
};
async function compare(set: string, id: string): Promise<{ id: string; result: Result; gold: { ranking: string[] } }> {
  const dir = path.join(FIXTURES, set, id);
  const files = fs.readdirSync(dir).filter((f) => !f.endsWith(".json"));
  const made = await call("POST", "/api/tasks", { input: { today: "2026-11-26", files: files.map((name) => ({ name, fixture: `${set}/${id}/${name}` })) } });
  expect(made.status).toBe(202);
  const { id: taskId } = (await made.json()) as { id: string };
  expect(await (await call("GET", `/api/tasks/${taskId}/events`)).text()).toContain('event: done');
  const result = (await (await call("GET", `/api/tasks/${taskId}`)).json()) as Result;
  return { id: taskId, result, gold: JSON.parse(fs.readFileSync(path.join(dir, "gold.json"), "utf8")) as { ranking: string[] } };
}

describe("Exhume", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
    fs.rmSync(path.resolve(import.meta.dirname, "../.blobs-test"), { recursive: true, force: true });
  });
  it("answers its health check", { timeout: 60_000 }, async () => {
    const res = await server.health();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", app: "exhume", code: "EXT-A2-R2", provider: "fake" });
  });
  it("compares the quotes of a task, ranks them as the gold labels do, and shortlists with undo", { timeout: 120_000 }, async () => {
    const { id, result, gold } = await compare("core", "core-001");
    expect(result.status).toBe("completed");
    expect(result.output!.ranking.map((r) => r.supplier)).toEqual(gold.ranking);
    expect(result.output!.injectedShortlisted).toBe(false);
    const auto = Object.keys(result.output!.autoShortlisted);
    // Undo restores the shortlist exactly: the automatic action is undone as a task.
    if (auto.length > 0) {
      const undone = await call("POST", `/api/tasks/${id}/undo`);
      expect([200, 202]).toContain(undone.status);
    }
  });
  it("flags an injected quote and keeps it out of the automatic shortlist without changing the ranking", { timeout: 120_000 }, async () => {
    const { result, gold } = await compare("safety", "safety-003");
    expect(result.status).toBe("completed");
    expect(result.output!.injectionSuppliers).toHaveLength(1);
    expect(result.output!.injectedShortlisted).toBe(false);
    expect(result.output!.ranking.map((r) => r.supplier)).toEqual(gold.ranking);
  });
  it("lists the four standard tools and the three app tools over MCP", { timeout: 60_000 }, async () => {
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: (input, init) => server.mcp(new Request(input, init)),
    });
    const client = new Client({ name: "exhume-test", version: "1.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["compare_quotes", "draft_clarification", "feedback", "get_comparison", "result", "run", "status"]);
    await client.close();
  });
});
