// Bedrock Converse adapter (D-183): request shape, response reading, auth and error classes, all offline.
import { describe, expect, it } from "vitest";
import { ProviderError } from "../../errors.ts";
import { assemble } from "../assemble.ts";
import type { ProviderRequest, Segment } from "../types.ts";
import { bedrockAuth, bedrockStop, buildBedrockRequest, createBedrockProvider, readBedrockResponse, signingKey, signV4 } from "./bedrock.ts";

const segments = assemble({
  system: "SYS",
  tools: [{ name: "lookup", description: "find", inputSchema: { type: "object" } }],
  turn: [{ role: "user", content: "Q" }],
});
const req = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({
  modelId: "bedrock:us.anthropic.example-model",
  model: "us.anthropic.example-model",
  segments,
  effort: "medium",
  maxOutputTokens: 64,
  thinking: "off",
  thinkingOff: "disabled",
  signal: new AbortController().signal,
  ...over,
});
function stubFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
const ok = { output: { message: { role: "assistant", content: [{ text: "hi" }] } }, stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 1, cacheReadInputTokens: 2, cacheWriteInputTokens: 3 } };

describe("bedrock adapter", () => {
  it("builds a Converse body with one cache point after the system prompt, and thinking for Claude", () => {
    const body = buildBedrockRequest(req());
    expect(body.system).toEqual([{ text: "SYS" }, { cachePoint: { type: "default" } }]);
    expect(body.toolConfig?.tools).toEqual([{ toolSpec: { name: "lookup", description: "find", inputSchema: { json: { type: "object" } } } }]);
    expect(body.messages).toEqual([{ role: "user", content: [{ text: "Q" }] }]);
    expect(body.inferenceConfig).toEqual({ maxTokens: 64 });
    expect(body.outputConfig).toEqual({ effort: "medium" });
    expect(body.additionalModelRequestFields).toEqual({ thinking: { type: "disabled" } });
    // A non-Claude model gets no Anthropic-only fields.
    expect(buildBedrockRequest(req({ model: "amazon.nova-pro-v1" })).additionalModelRequestFields).toBeUndefined();
  });
  it("sends media, tool calls and results as native blocks, and a schema as a JSON string", () => {
    const turn: Segment[] = [
      { kind: "turn", role: "user", parts: [{ type: "image", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }, { type: "document", mediaType: "application/pdf", data: new Uint8Array([4]), pages: 1 }, { type: "document", mediaType: "application/pdf", data: new Uint8Array([5]), pages: 1 }] },
      { kind: "turn", role: "assistant", parts: [{ type: "tool_call", id: "t1", name: "lookup", input: { q: 1 } }] },
      { kind: "turn", role: "user", parts: [{ type: "tool_result", id: "t1", content: "nope", isError: true }] },
    ];
    const body = buildBedrockRequest(req({ segments: turn, jsonSchema: { type: "object", properties: { n: { type: "integer", minimum: 0 } } } }));
    expect(body.messages[0]?.content).toEqual([
      { image: { format: "png", source: { bytes: "AQID" } } },
      { document: { format: "pdf", name: "document-1", source: { bytes: "BA==" } } },
      { document: { format: "pdf", name: "document-2", source: { bytes: "BQ==" } } },
    ]);
    expect(body.messages[1]?.content).toEqual([{ toolUse: { toolUseId: "t1", name: "lookup", input: { q: 1 } } }]);
    expect(body.messages[2]?.content).toEqual([{ toolResult: { toolUseId: "t1", content: [{ text: "nope" }], status: "error" } }]);
    // Claude's schema is trimmed of keywords Anthropic rejects (D-129).
    expect(JSON.parse(body.outputConfig.textFormat!.structure.jsonSchema.schema)).toEqual({ type: "object", properties: { n: { type: "integer" } } });
  });
  it("reads text, tool calls, stop reasons and summed usage", () => {
    expect(readBedrockResponse(ok, "m")).toMatchObject({ text: "hi", model: "m", stop: "end", inputTokens: 9, cacheReadTokens: 2, cacheWriteTokens: 3, outputTokens: 1 });
    const tool = readBedrockResponse({ output: { message: { content: [{ toolUse: { toolUseId: "a", name: "lookup", input: { q: 1 } } }] } }, stopReason: "tool_use" }, "m");
    expect(tool.toolCalls).toEqual([{ id: "a", name: "lookup", input: { q: 1 } }]);
    expect(bedrockStop("guardrail_intervened")).toBe("refusal");
    expect(bedrockStop("content_filtered")).toBe("refusal");
    expect(bedrockStop("model_context_window_exceeded")).toBe("max_tokens");
    // Reasoning blocks come back for replay to the same model (D-127).
    const thought = readBedrockResponse({ output: { message: { content: [{ reasoningContent: { reasoningText: { text: "x", signature: "s" } } }, { text: "hi" }] } } }, "m");
    expect(thought.replay?.vendor).toBe("bedrock");
  });
  it("authenticates with an API key or AWS credentials, and refuses without either before sending", async () => {
    expect(() => bedrockAuth({})).toThrow(/AWS_REGION/);
    expect(() => bedrockAuth({ AWS_REGION: "us-east-1" })).toThrow(ProviderError);
    const keyed = stubFetch(200, ok);
    await createBedrockProvider({ env: { AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "tok" }, fetch: keyed.fetch }).send(req());
    expect(keyed.calls[0]?.url).toBe("https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.example-model/converse");
    expect((keyed.calls[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    const signed = stubFetch(200, ok);
    await createBedrockProvider({ env: { AWS_REGION: "eu-west-1", AWS_ACCESS_KEY_ID: "AKID", AWS_SECRET_ACCESS_KEY: "secret", AWS_SESSION_TOKEN: "sess" }, fetch: signed.fetch, now: () => new Date("2026-12-03T10:00:00Z") }).send(req());
    const h = signed.calls[0]?.init.headers as Record<string, string>;
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/20261203\/eu-west-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
    expect(h["x-amz-security-token"]).toBe("sess");
    expect(h["x-amz-date"]).toBe("20261203T100000Z");
  });
  it("derives the SigV4 signing key AWS documents, and signs the body it sends", () => {
    // The example in AWS's SigV4 guide (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html).
    expect(signingKey("wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", "20150830", "us-east-1", "iam").toString("hex")).toBe("c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9");
    const base = { host: "bedrock-runtime.us-east-1.amazonaws.com", path: "/model/m/converse", body: "{}", region: "us-east-1", service: "bedrock", credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" }, now: new Date("2015-08-30T12:36:00Z") };
    expect(signV4(base).authorization).toBe(signV4(base).authorization);
    expect(signV4({ ...base, body: "{ }" }).authorization).not.toBe(signV4(base).authorization);
    expect(signV4(base)["x-amz-content-sha256"]).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });
  it("classes HTTP failures without retrying itself", async () => {
    const limited = stubFetch(429, { message: "Too many requests" }, { "x-amzn-errortype": "ThrottlingException:http://internal.amazon.com/", "retry-after": "2" });
    const err = await createBedrockProvider({ env: { AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "tok" }, fetch: limited.fetch }).send(req()).catch((e: unknown) => e);
    expect(err).toMatchObject({ failureClass: "rate_limited", retryAfterMs: 2000 });
    expect(limited.calls).toHaveLength(1);
    const bad = stubFetch(400, { message: "bad schema" }, { "x-amzn-errortype": "ValidationException" });
    const e2 = await createBedrockProvider({ env: { AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "tok" }, fetch: bad.fetch }).send(req()).catch((e: unknown) => e);
    expect(e2).toMatchObject({ failureClass: "client", detail: "bad schema" });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const e3 = await createBedrockProvider({ env: { AWS_REGION: "us-east-1", AWS_BEARER_TOKEN_BEDROCK: "tok" }, fetch: down }).send(req()).catch((e: unknown) => e);
    expect(e3).toMatchObject({ failureClass: "server" });
  });
});
