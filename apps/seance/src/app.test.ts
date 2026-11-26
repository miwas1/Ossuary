// Séance end to end on in-memory PGlite with the fake provider: health, a session, one voice turn, and MCP.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openAiCompatibleHandler } from "@ossuary/skeleton";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "./server.ts";
const KEY = "test-key-0123456789";
const SECRET = "voice-secret-0123456789";
const env = { NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake", VOICE_LLM_SECRET: SECRET } as NodeJS.ProcessEnv;
const server = createServer(env);
describe("Séance", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
  });
  it("answers its health check", { timeout: 60_000 }, async () => {
    const res = await server.health();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", app: "seance", code: "CNV-A0-R2", provider: "fake" });
  });
  it("opens a session and answers a voice turn behind the secret", { timeout: 60_000 }, async () => {
    const made = await server.handle(new Request("http://localhost/api/sessions", { method: "POST" }));
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const voice = openAiCompatibleHandler(server, { env });
    const ask = (auth?: string) =>
      voice(new Request("http://localhost/api/voice/v1/chat/completions", { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify({ stream: false, user: id, messages: [{ role: "user", content: "I'm ready" }] }) }));
    expect((await ask()).status).toBe(401);
    const res = await ask(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]?.message.content).toContain("AI");
  });
  it("lists the four standard tools over MCP", { timeout: 60_000 }, async () => {
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: (input, init) => server.mcp(new Request(input, init)),
    });
    const client = new Client({ name: "seance-test", version: "1.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["feedback", "result", "run", "status"]);
    await client.close();
  });
});
