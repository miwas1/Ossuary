import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { ProviderError } from "../../errors.ts";
import { assemble } from "../assemble.ts";
import type { ProviderRequest, Segment, StreamEvent } from "../types.ts";
import { anthropicFailure, anthropicSchema, buildAnthropicRequest, createAnthropicProvider, readAnthropicResponse, readAnthropicStream } from "./anthropic.ts";
import { classifyStatus, parseRetryAfter, toProviderError } from "./classify.ts";
import { buildOpenAiRequest, createOpenAiProvider, isMessage, openAiFailure, readOpenAiResponse } from "./openai.ts";

const segments = assemble({
  system: "SYS",
  skills: ["SKILL"],
  tools: [{ name: "lookup", description: "find", inputSchema: { type: "object" } }],
  reference: ["REF"],
  turn: [
    { role: "user", content: "Q1" },
    { role: "assistant", content: "A1" },
    { role: "user", content: "Q2" },
  ],
});
const req = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({
  modelId: "x:m",
  model: "m",
  segments,
  effort: "medium",
  maxOutputTokens: 64,
  thinking: "off",
  signal: new AbortController().signal,
  ...over,
});

function stubFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("classify (Requirement 9.1, D-70)", () => {
  it("classes statuses", () => {
    expect(classifyStatus(429)).toBe("rate_limited");
    expect(classifyStatus(529)).toBe("rate_limited");
    expect(classifyStatus(503)).toBe("server");
    expect(classifyStatus(400)).toBe("client");
    expect(classifyStatus(401)).toBe("client");
  });

  it("reads Retry-After as milliseconds, seconds or an HTTP date", () => {
    expect(parseRetryAfter({ "retry-after-ms": "250" })).toBe(250);
    expect(parseRetryAfter(new Headers({ "Retry-After": "2" }))).toBe(2000);
    expect(parseRetryAfter({ "retry-after": "Thu, 26 Nov 2026 10:00:01 GMT" }, Date.parse("Thu, 26 Nov 2026 10:00:00 GMT"))).toBe(1000);
    expect(parseRetryAfter({})).toBeUndefined();
    expect(parseRetryAfter({ "retry-after": "soon" })).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });

  it("maps SDK errors without copying their messages", () => {
    const e = toProviderError("openai", { status: 429, headers: { "retry-after": "1" }, message: "secret prompt text" });
    expect(e).toMatchObject({ failureClass: "rate_limited", retryAfterMs: 1000, status: 429 });
    expect(e.message).not.toContain("secret prompt text");
    expect(toProviderError("openai", { name: "APIConnectionTimeoutError" }).failureClass).toBe("timeout");
    expect(toProviderError("openai", new TypeError("fetch failed")).failureClass).toBe("server");
  });

  it("keeps the vendor's own reason for a refused request, and only for a refused request", () => {
    const body = { error: { type: "invalid_request_error", message: "output_config.format.schema: Schema type 'oneOf' is not supported" } };
    const refused = toProviderError("anthropic", { status: 400, error: body, message: "secret prompt text" });
    expect(refused).toMatchObject({ failureClass: "client", status: 400 });
    expect(refused.detail).toContain("'oneOf' is not supported");
    expect(refused.message).not.toContain("secret prompt text");
    expect(toProviderError("anthropic", { status: 400, error: { error: { message: "x".repeat(1000) } } }).detail).toHaveLength(300);
    expect(toProviderError("anthropic", { status: 500, error: body }).detail).toBeUndefined();
  });
});

describe("Anthropic adapter (Requirement 9, D-65)", () => {
  it("builds tools first, then system blocks, with one 5-minute breakpoint at the end of the stable prefix", () => {
    const body = buildAnthropicRequest(req({ jsonSchema: { type: "object" } }));
    expect(body.tools?.map((t) => t.name)).toEqual(["lookup"]);
    expect(body.system?.map((b) => b.text)).toEqual(["SYS", "SKILL", "REF"]);
    expect(body.system?.at(-1)?.cache_control).toEqual({ type: "ephemeral", ttl: "5m" });
    expect(body.system?.slice(0, -1).some((b) => b.cache_control)).toBe(false);
    expect(body.messages.map((m) => [m.role, m.content[0]?.text])).toEqual([["user", "Q1"], ["assistant", "A1"], ["user", "Q2"]]);
    expect(body).toMatchObject({ model: "m", max_tokens: 64, output_config: { effort: "medium", format: { type: "json_schema" } } });
  });

  it("trims a structured-output schema to the keywords the API accepts (D-129)", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        score: { type: "number", minimum: 0, maximum: 1 },
        // A field that happens to be called "minimum" is a name, not a keyword.
        minimum: { type: "string", minLength: 1, maxLength: 80 },
        tags: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 5 },
        one: { type: "array", items: { type: "integer", multipleOf: 5 }, minItems: 1 },
      },
      required: ["score", "minimum"],
      additionalProperties: false,
    };
    const trimmed = {
      type: "object",
      properties: {
        score: { type: "number" },
        minimum: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        one: { type: "array", items: { type: "integer" }, minItems: 1 },
      },
      required: ["score", "minimum"],
      additionalProperties: false,
    };
    expect(anthropicSchema(schema)).toEqual(trimmed);
    expect(buildAnthropicRequest(req({ jsonSchema: schema })).output_config.format?.schema).toEqual(trimmed);
    expect(schema.properties.score.minimum).toBe(0); // the caller's schema is left as it was
  });

  it("sends a discriminated union as anyOf, which structured outputs accept, and leaves a field named oneOf alone", () => {
    const schema = { type: "object", properties: { ref: { oneOf: [{ type: "string" }, { type: "number" }] }, oneOf: { type: "string" } } };
    expect(anthropicSchema(schema)).toEqual({ type: "object", properties: { ref: { anyOf: [{ type: "string" }, { type: "number" }] }, oneOf: { type: "string" } } });
  });

  it("returns thinking blocks for replay and sends a replayed turn exactly as it came (D-127)", () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Looking it up." },
      { type: "tool_use", id: "t1", name: "lookup", input: { q: "x" } },
    ];
    const r = readAnthropicResponse({ model: "m", stop_reason: "tool_use", content, usage: { input_tokens: 4, output_tokens: 9 } });
    expect(r.replay).toEqual({ vendor: "anthropic", blocks: content });
    expect(readAnthropicResponse({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1, output_tokens: 1 } }).replay).toBeUndefined();

    const turn = [
      { role: "user" as const, content: "Q" },
      { role: "assistant" as const, content: [{ type: "replay" as const, vendor: "anthropic", blocks: content, tokens: 9 }, { type: "text" as const, text: "Looking it up." }, { type: "tool_call" as const, id: "t1", name: "lookup", input: { q: "x" } }] },
      { role: "user" as const, content: [{ type: "tool_result" as const, id: "t1", content: "found" }] },
    ];
    const mine = buildAnthropicRequest(req({ segments: assemble({ system: "S", turn }) }));
    expect(mine.messages[1]).toEqual({ role: "assistant", content });
    // Another vendor's blocks are never sent to Anthropic, and Anthropic's are never sent to OpenAI.
    const foreign = turn.map((m) => (typeof m.content === "string" ? m : { ...m, content: m.content.map((p) => (p.type === "replay" ? { ...p, vendor: "openai" } : p)) }));
    expect(buildAnthropicRequest(req({ segments: assemble({ system: "S", turn: foreign }) })).messages[1]!.content.map((b) => b.type)).toEqual(["text", "tool_use"]);
    expect(JSON.stringify(buildOpenAiRequest(req({ segments: assemble({ system: "S", turn }) })))).not.toContain("sig");
  });

  it("replays thinking blocks only to the model that wrote them (D-127)", () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Looking it up." },
      { type: "tool_use", id: "t1", name: "lookup", input: { q: "x" } },
    ];
    const turn = (model: string) => [
      { role: "user" as const, content: "Q" },
      { role: "assistant" as const, content: [{ type: "replay" as const, vendor: "anthropic", model, blocks: content, tokens: 9 }, { type: "text" as const, text: "Looking it up." }, { type: "tool_call" as const, id: "t1", name: "lookup", input: { q: "x" } }] },
      { role: "user" as const, content: [{ type: "tool_result" as const, id: "t1", content: "found" }] },
    ];
    const sent = (writer: string, modelId: string) => buildAnthropicRequest(req({ modelId, segments: assemble({ system: "S", turn: turn(writer) }) })).messages[1]!.content.map((b) => b.type);
    expect(sent("anthropic:big", "anthropic:big")).toEqual(["thinking", "text", "tool_use"]);
    // A dated snapshot of the model being asked wrote them, so they go back.
    expect(sent("anthropic:big-20261101", "anthropic:big")).toEqual(["thinking", "text", "tool_use"]);
    // Another model from the same vendor (a fallback to another allowed tier) gets the text and tool calls.
    expect(sent("anthropic:big", "anthropic:small")).toEqual(["text", "tool_use"]);
  });

  it("throws on a stream that ends before message_stop, after passing on the text it read (D-103)", async () => {
    async function* events(...extra: { type: string; delta?: { stop_reason: string } }[]) {
      yield { type: "message_start", message: { model: "m", stop_reason: null, content: [], usage: { input_tokens: 5, output_tokens: 1 } } };
      yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
      yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half" } };
      yield* extra;
    }
    const read = async (it: AsyncIterable<StreamEvent>) => {
      const seen: StreamEvent[] = [];
      const err = await (async () => {
        for await (const e of it) seen.push(e);
      })().catch((e: unknown) => e);
      return { seen, err };
    };
    for (const cut of [events(), events({ type: "message_delta", delta: { stop_reason: "end_turn" } }), events({ type: "message_stop" })]) {
      const { seen, err } = await read(readAnthropicStream(cut));
      expect(seen).toEqual([{ type: "delta", text: "half" }]);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ failureClass: "server" });
    }
    const whole = await read(readAnthropicStream(events({ type: "message_delta", delta: { stop_reason: "end_turn" } }, { type: "message_stop" })));
    expect(whole.err).toBeUndefined();
    expect(whole.seen.at(-1)).toMatchObject({ type: "done", response: { text: "half", stop: "end" } });
  });

  it("throws when the SDK ends an aborted stream quietly, instead of passing the cut-off text as an answer", async () => {
    const enc = new TextEncoder();
    const ev = (data: { type: string } & Record<string, unknown>) => enc.encode(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    // Sends the start of an answer, then stalls until the request is aborted.
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(ev({ type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 1 } } }));
          c.enqueue(ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
          c.enqueue(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "half" } }));
          init?.signal?.addEventListener("abort", () => c.error(new DOMException("This operation was aborted", "AbortError")), { once: true });
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof globalThis.fetch;
    const ac = new AbortController();
    const provider = createAnthropicProvider({ env: { ANTHROPIC_API_KEY: "test-key-123" }, fetch });
    const seen: StreamEvent[] = [];
    const err = await (async () => {
      for await (const e of provider.stream!(req({ signal: ac.signal }))) {
        seen.push(e);
        if (e.type === "delta") ac.abort();
      }
    })().catch((e: unknown) => e);
    expect(seen).toEqual([{ type: "delta", text: "half" }]);
    expect(err).toBeInstanceOf(ProviderError);
  });

  it("sends a non-streamed request above the SDK's streaming threshold, and classes SDK-side errors as client errors", async () => {
    const reply = { id: "msg", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 1 } };
    for (const over of [{ maxOutputTokens: 64_000 }, { maxOutputTokens: 34_048, timeoutMs: 30_000 }]) {
      const stub = stubFetch(200, reply);
      await expect(createAnthropicProvider({ env: { ANTHROPIC_API_KEY: "test-key-123" }, fetch: stub.fetch }).send(req(over))).resolves.toMatchObject({ text: "hi" });
      expect(stub.calls[0]?.body).toMatchObject({ max_tokens: over.maxOutputTokens });
    }
    // An error the SDK raises itself is a client error, so it never falls back as if the vendor were down.
    expect(anthropicFailure(new Anthropic.AnthropicError("Streaming is required for operations that may take longer than 10 minutes.")).failureClass).toBe("client");
    expect(openAiFailure(new OpenAI.OpenAIError("a local check failed")).failureClass).toBe("client");
    // Network failures and aborts are still an outage and a timeout.
    expect(anthropicFailure(new Anthropic.APIConnectionError({ message: "down" })).failureClass).toBe("server");
    expect(anthropicFailure(new Anthropic.APIUserAbortError()).failureClass).toBe("timeout");
    expect(openAiFailure(new OpenAI.APIConnectionError({ message: "down" })).failureClass).toBe("server");
  });

  it("sums the three input counts", () => {
    const r = readAnthropicResponse({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 2 } });
    expect(r).toMatchObject({ text: "hi", inputTokens: 15, cacheReadTokens: 2, cacheWriteTokens: 3, outputTokens: 5, finishReason: "end_turn" });
  });

  it("sends the body through the SDK and makes no SDK retry on a 429", async () => {
    const okStub = stubFetch(200, { id: "msg", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "hi" }], stop_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 1 } });
    const p = createAnthropicProvider({ env: { ANTHROPIC_API_KEY: "test-key-123" }, fetch: okStub.fetch });
    expect((await p.send(req())).text).toBe("hi");
    expect(okStub.calls[0]?.body).toMatchObject({ model: "m", max_tokens: 64 });
    const limited = stubFetch(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "1" });
    const err = await createAnthropicProvider({ env: { ANTHROPIC_API_KEY: "test-key-123" }, fetch: limited.fetch }).send(req()).catch((e: unknown) => e);
    expect(err).toMatchObject({ failureClass: "rate_limited", retryAfterMs: 1000 });
    expect(limited.calls).toHaveLength(1);
  });

  it("sends images and PDFs as native blocks, and refuses a missing key without a request (03 Requirement 5.2)", async () => {
    const image: Segment = { kind: "turn", role: "user", parts: [{ type: "image", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }, { type: "document", mediaType: "application/pdf", data: new Uint8Array([4]), pages: 1 }, { type: "text", text: "read" }] };
    const body = buildAnthropicRequest(req({ segments: [image] }));
    expect(body.messages[0]?.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "BA==" } },
      { type: "text", text: "read" },
    ]);
    const stub = stubFetch(200, {});
    await expect(createAnthropicProvider({ env: {}, fetch: stub.fetch }).send(req())).rejects.toBeInstanceOf(ProviderError);
    expect(stub.calls).toHaveLength(0);
  });
});

describe("OpenAI adapter (Requirement 9, D-69)", () => {
  it("discards text from a failed response and preserves a normal output-token stop", () => {
    for (const status of ["failed", "cancelled", "queued", "in_progress"]) {
      expect(() => readOpenAiResponse({ model: "m", status, output_text: "partial reply" })).toThrow("OpenAI did not complete the response");
    }
    // A content filter is a refusal now (D-101), and its partial text is never kept.
    expect(readOpenAiResponse({ model: "m", status: "incomplete", incomplete_details: { reason: "content_filter" }, output_text: "partial reply" })).toMatchObject({ stop: "refusal", text: "", refusalCategory: "content_filter" });
    expect(readOpenAiResponse({ model: "m", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output_text: "reply" }).finishReason).toBe("max_output_tokens");
  });
  it("builds tools, then one developer message ending in the breakpoint, then the turn; never instructions", () => {
    const built = buildOpenAiRequest(req({ jsonSchema: { type: "object" } }));
    const body = { ...built, input: built.input.filter(isMessage) };
    expect(built.input.every(isMessage)).toBe(true);
    expect(body.tools?.map((t) => t.name)).toEqual(["lookup"]);
    expect(body.input[0]?.role).toBe("developer");
    expect(body.input[0]?.content.map((b) => b.text)).toEqual(["SYS", "SKILL", "REF"]);
    expect(body.input[0]?.content.at(-1)?.prompt_cache_breakpoint).toEqual({ mode: "explicit" });
    expect(body.input.slice(1).map((m) => [m.role, m.content[0]?.type, m.content[0]?.text])).toEqual([
      ["user", "input_text", "Q1"],
      ["assistant", "output_text", "A1"],
      ["user", "input_text", "Q2"],
    ]);
    expect(body).toMatchObject({ prompt_cache_options: { mode: "explicit", ttl: "30m" }, reasoning: { effort: "medium" }, max_output_tokens: 64, text: { format: { type: "json_schema" } } });
    expect(built).not.toHaveProperty("instructions");
  });

  it("reads total input, cache reads and cache writes", () => {
    const r = readOpenAiResponse({ model: "m", status: "completed", output_text: "hi", usage: { input_tokens: 20, output_tokens: 4, input_tokens_details: { cached_tokens: 5, cache_write_tokens: 3 } } });
    expect(r).toMatchObject({ inputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 3, outputTokens: 4, finishReason: "completed" });
  });

  it("sends the body through the SDK and makes no SDK retry on a 500", async () => {
    const okStub = stubFetch(200, {
      id: "resp_1",
      object: "response",
      model: "m",
      status: "completed",
      output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "hello", annotations: [] }] }],
      usage: { input_tokens: 9, output_tokens: 2, total_tokens: 11, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    });
    const p = createOpenAiProvider({ env: { OPENAI_API_KEY: "test-key-123" }, fetch: okStub.fetch });
    expect((await p.send(req())).text).toBe("hello");
    expect(okStub.calls[0]?.body).toMatchObject({ model: "m", max_output_tokens: 64 });
    const broken = stubFetch(500, { error: { type: "server_error", message: "boom" } });
    const err = await createOpenAiProvider({ env: { OPENAI_API_KEY: "test-key-123" }, fetch: broken.fetch }).send(req()).catch((e: unknown) => e);
    expect(err).toMatchObject({ failureClass: "server" });
    expect(broken.calls).toHaveLength(1);
  });
});
