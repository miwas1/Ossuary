// Feature: 02-skeleton-complete, Property 12: Every MCP tool output matches its schema and contains no secret from the environment
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { fakeGateway, memDb } from "../harness/__tests__/helpers.ts";
import { createMcpHandler, OUTPUT_SCHEMAS } from "./handler.ts";
import { mcpTestApp } from "./__tests__/app.ts";
import { callTool, MODERN } from "./__tests__/rpc.ts";

// Secrets carry a prefix no UUID, status word or JSON key contains, so a match is always a leak.
const secretArb = fc.stringMatching(/^[A-Za-z0-9]{4,20}$/).map((s) => `s3cr3t-${s}`);
const envArb = fc.record({
  OSSUARY_MCP_KEY: secretArb,
  ANTHROPIC_API_KEY: secretArb,
  VOICE_LLM_SECRET: secretArb,
  BLOB_TOKEN: secretArb,
  DATABASE_URL: secretArb.map((s) => `postgres://u:${s}@db/x`),
});
// A topic that may quote any of the secrets, mixed with ordinary text.
const topicArb = (secrets: string[]) => fc.array(fc.oneof(fc.constantFrom(...secrets), fc.string({ maxLength: 12 })), { minLength: 1, maxLength: 4 }).map((parts) => parts.join(" "));

const echoTool = { description: "Echo a word", input: z.object({ word: z.string() }), output: z.object({ word: z.string() }), run: async ({ word }: { word: string }) => ({ word }) };

describe("Property 12: MCP outputs", () => {
  let db: DbHandle;
  beforeAll(async () => {
    db = await memDb();
  }, 60_000);
  afterAll(() => db.close());
  const app = mcpTestApp({ tools: ["echo"], limit: 10_000 });

  it("every tool output matches its output schema and holds no secret value", { timeout: 600_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        envArb.chain((env) => fc.tuple(fc.constant(env), topicArb(Object.values(env)), topicArb(Object.values(env)), fc.option(topicArb(Object.values(env)), { nil: undefined }), fc.constantFrom("2025-11-25", MODERN))),
        async ([env, topic, word, note, version]) => {
          // The fake model repeats its prompt, secrets included, so only redaction stands between them and the caller.
          const { gateway } = fakeGateway((req) => ({ kind: "ok", text: req.segments.map((s) => s.parts.map((p) => (p.type === "text" ? p.text : "")).join("")).join(" ") }));
          const h = createMcpHandler(app, { db: async () => db, gateway: () => gateway, env, tools: { echo: echoTool }, input: z.object({ topic: z.string() }) });
          const secrets = Object.values(env).flatMap((v) => (v.startsWith("postgres://") ? [v, /:(s3cr3t-[^@]+)@/.exec(v)![1]!] : [v]));
          const key = env.OSSUARY_MCP_KEY;
          const run = await callTool(h, "run", { input: { topic } }, key, version);
          const taskId = (run.body.result!.structuredContent as { task_id: string }).task_id;
          const calls = [
            ["run", run],
            ["status", await callTool(h, "status", { task_id: taskId }, key, version)],
            ["result", await callTool(h, "result", { task_id: taskId }, key, version)],
            ["feedback", await callTool(h, "feedback", { task_id: taskId, rating: -1, ...(note ? { note, correction: { text: note } } : {}) }, key, version)],
            ["echo", await callTool(h, "echo", { word }, key, version)],
          ] as const;
          for (const [tool, res] of calls) {
            expect(res.status, tool).toBe(200);
            const result = res.body.result!;
            expect(result.isError, `${tool}: ${result.content?.[0]?.text}`).toBeFalsy();
            const schema = tool === "echo" ? echoTool.output : OUTPUT_SCHEMAS[tool];
            expect(schema.safeParse(result.structuredContent).success, tool).toBe(true);
            for (const s of secrets) expect(res.text.includes(s), `${tool} leaked a secret`).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
