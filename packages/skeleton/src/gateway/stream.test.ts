// 03-skeleton-hardening Requirement 4: streaming in the adapters and the gateway.
import { describe, expect, it } from "vitest";
import { GatewayError, Refused, Truncated } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import type { Routing } from "../manifest/schemas.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { memorySpanSink, withTrace } from "../trace/trace.ts";
import { createFakeProvider, fakeModelRegister, type FakeScript } from "./fake.ts";
import { promptTokenEstimate } from "./estimate.ts";
import { createGateway, type StreamItem } from "./gateway.ts";
import { createAnthropicProvider, readAnthropicStream } from "./providers/anthropic.ts";
import { createOpenAiProvider, readOpenAiStream } from "./providers/openai.ts";
import type { ProviderRequest, StreamEvent } from "./types.ts";

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
async function* from<T>(items: T[]) {
  for (const i of items) yield i;
}

function sse(events: { event?: string; data: unknown }[]) {
  const body = events.map((e) => `${e.event ? `event: ${e.event}\n` : ""}data: ${JSON.stringify(e.data)}\n\n`).join("");
  return (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
}

const preq: ProviderRequest = { modelId: "x:m", model: "m", segments: [{ kind: "turn", role: "user", parts: [{ type: "text", text: "hi" }] }], effort: "low", maxOutputTokens: 50, thinking: "off", signal: new AbortController().signal };

describe("adapter streams (03 Requirement 4.1)", () => {
  it("reads Anthropic text deltas, tool input and the final stop", async () => {
    const events = await collect(
      readAnthropicStream(
        from([
          { type: "message_start", message: { model: "m", stop_reason: null, content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
          { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "find" } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":' } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"x"}' } },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } },
          { type: "message_stop" },
        ]),
      ),
    );
    expect(events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text)).toEqual(["Hel", "lo"]);
    expect((events.at(-1) as Extract<StreamEvent, { type: "done" }>).response).toMatchObject({ text: "Hello", stop: "tool_use", toolCalls: [{ id: "t1", name: "find", input: { q: "x" } }], inputTokens: 5, outputTokens: 9 });
  });

  it("reads OpenAI deltas and the completed response", async () => {
    const events = await collect(
      readOpenAiStream(
        from([
          { type: "response.output_text.delta", delta: "Hi " },
          { type: "response.output_text.delta", delta: "there" },
          { type: "response.completed", response: { model: "m", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Hi there" }] }], usage: { input_tokens: 3, output_tokens: 2 } } },
        ]),
      ),
    );
    expect(events.map((e) => e.type)).toEqual(["delta", "delta", "done"]);
    expect((events[2] as Extract<StreamEvent, { type: "done" }>).response).toMatchObject({ text: "Hi there", stop: "end" });
    await expect(collect(readOpenAiStream(from([{ type: "response.output_text.delta", delta: "x" }])))).rejects.toMatchObject({ failureClass: "server" });
  });

  it("streams through both SDKs from server-sent events", async () => {
    const anthropic = createAnthropicProvider({
      env: { ANTHROPIC_API_KEY: "test-key-123" },
      fetch: sse([
        { event: "message_start", data: { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 0 } } } },
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ]),
    });
    const a = await collect(anthropic.stream!(preq));
    expect(a.at(-1)).toMatchObject({ type: "done", response: { text: "ok", stop: "end" } });
    const openai = createOpenAiProvider({
      env: { OPENAI_API_KEY: "test-key-123" },
      fetch: sse([
        { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "yo", item_id: "i", output_index: 0, content_index: 0, sequence_number: 1 } },
        { event: "response.completed", data: { type: "response.completed", sequence_number: 2, response: { id: "r", object: "response", model: "m", status: "completed", output: [{ type: "message", id: "i", role: "assistant", status: "completed", content: [{ type: "output_text", text: "yo", annotations: [] }] }], usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 } } } },
      ]),
    });
    const o = await collect(openai.stream!(preq));
    expect(o.at(-1)).toMatchObject({ type: "done", response: { text: "yo", stop: "end" } });
  });
});

const routing: Routing = { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 100 } } };
function setup(script: FakeScript, onDelta?: (t: string) => void) {
  const fake = createFakeProvider(script, { chunk: 3 });
  const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, sleep: async () => {} });
  const budget = new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });
  const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing, stepName: "gen", budget, ...(onDelta ? { onDelta } : {}) });
  return { fake, scoped };
}
const ask = { system: "s", turn: [{ role: "user" as const, content: "q" }] };
const text = (items: StreamItem[]) => items.filter((i) => i.type === "delta").map((i) => i.text).join("");

describe("gateway.stream (03 Requirement 4)", () => {
  it("yields deltas, then one done record, and publishes each delta", async () => {
    const published: string[] = [];
    const { scoped } = setup([{ kind: "ok", text: "abcdefgh" }], (t) => published.push(t));
    const sink = memorySpanSink();
    const items = await withTrace({ sink, appId: "t" }, () => collect(scoped.stream(ask)));
    expect(text(items)).toBe("abcdefgh");
    expect(items.filter((i) => i.type === "done")).toHaveLength(1);
    expect(items.at(-1)).toMatchObject({ type: "done", text: "abcdefgh", stop: "end", model: "fake:small" });
    expect(published.join("")).toBe("abcdefgh");
    expect(sink.spans.find((s) => s.name.startsWith("chat"))?.attributes).toMatchObject({ [OSSUARY.stream]: true, [OSSUARY.streamDeltas]: 3 });
  });

  it("falls back when the primary fails before its first delta", async () => {
    const { fake, scoped } = setup((req) => (req.modelId === "fake:small" ? { kind: "server" } : { kind: "ok", text: "from fallback" }));
    const items = await collect(scoped.stream(ask));
    expect(text(items)).toBe("from fallback");
    expect(fake.requests.map((r) => r.modelId)).toEqual(["fake:small", "fake-b:small"]);
  });

  it("never falls back or retries once a delta was sent", async () => {
    const { fake, scoped } = setup((req) => (req.modelId === "fake:small" ? { kind: "partial", text: "half an ans", then: "server" } : { kind: "ok", text: "other" }));
    const seen: StreamItem[] = [];
    const err = await (async () => {
      for await (const i of scoped.stream(ask)) seen.push(i);
    })().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(text(seen)).toBe("half an ans");
    expect(fake.requests).toHaveLength(1);
  });

  it("throws Truncated mid-stream without a retry, and Refused on a refusal", async () => {
    const t = setup([{ kind: "truncated", text: "cut off" }]);
    await expect(collect(t.scoped.stream(ask))).rejects.toBeInstanceOf(Truncated);
    expect(t.fake.requests).toHaveLength(1);
    const r = setup([{ kind: "refused" }]);
    await expect(collect(r.scoped.stream(ask))).rejects.toBeInstanceOf(Refused);
    expect(r.fake.requests).toHaveLength(1);
  });

  it("streams a provider without stream() as one delta from send()", async () => {
    const fake = createFakeProvider([{ kind: "ok", text: "whole" }]);
    const plain = { vendors: fake.vendors, send: fake.send };
    const gateway = createGateway({ models: fakeModelRegister(), providers: [plain], vendorAdapters: false, env: {} });
    const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing, stepName: "gen", budget: new Budget({ steps: 1, tokens: 1e6, activeMs: 60_000, spendMicros: 1e9 }) });
    const items = await collect(scoped.stream(ask));
    expect(items.map((i) => i.type)).toEqual(["delta", "done"]);
  });

  it("starts the timeout again on every delta, so it bounds silence and not the whole answer (D-130)", async () => {
    const armed: number[] = [];
    const fake = createFakeProvider([{ kind: "ok", text: "abcdefgh" }], { chunk: 3 });
    const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, timer: (ms) => (armed.push(ms), () => {}) });
    const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing: { steps: { gen: { tier: "small", effort: "low", timeout_ms: 5_000 } } }, stepName: "gen", budget: new Budget({ steps: 1, tokens: 1e6, activeMs: 60_000, spendMicros: 1e9 }) });
    await collect(scoped.stream(ask));
    expect(armed).toEqual([5_000, 5_000, 5_000, 5_000]); // once at the start, then once per delta
  });

  it("charges a stream that broke after text was sent, and holds nothing for one that failed before (D-130)", async () => {
    const run = async (script: FakeScript) => {
      const fake = createFakeProvider(script, { chunk: 3 });
      const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, sleep: async () => {} });
      const budget = new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });
      const scoped = gateway.scope({ appId: "t", workspaceId: `w-${Math.random()}`, workspaceCapUsd: 100, routing, stepName: "gen", budget });
      const sink = memorySpanSink();
      await withTrace({ sink, appId: "t" }, () => collect(scoped.stream(ask))).catch(() => undefined);
      return { used: budget.view().used(), chat: sink.spans.find((s) => s.name.startsWith("chat")) };
    };
    const broken = await run([{ kind: "partial", text: "half an answer", then: "server" }]);
    expect(broken.used.spendMicros).toBeGreaterThan(0);
    expect(broken.used.tokens).toBeGreaterThan(0);
    expect(broken.used.overrun).toBe(false);
    expect(broken.chat?.attributes).toMatchObject({ [OSSUARY.costEstimated]: true });
    const failed = await run([{ kind: "server" }, { kind: "server" }]);
    expect(failed.used).toMatchObject({ spendMicros: 0, tokens: 0 });
  });

  // A gateway whose every timeout fires at once, and a budget whose use can be read back.
  const quick = (script: FakeScript, stepName = "gen", exclude?: Set<string>) => {
    const fake = createFakeProvider(script, { chunk: 3 });
    const gateway = createGateway({
      models: fakeModelRegister(),
      providers: [fake],
      vendorAdapters: false,
      env: {},
      sleep: async () => {},
      timer: (_ms, fire) => {
        const t = setTimeout(fire, 0);
        return () => clearTimeout(t);
      },
    });
    const budget = new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });
    const judged: Routing = { steps: { ...routing.steps, judge: { tier: "mid", effort: "low", role: "judge", max_output_tokens: 100 } } };
    const scoped = gateway.scope({ appId: "t", workspaceId: `w-${Math.random()}`, workspaceCapUsd: 100, routing: judged, stepName, budget, ...(exclude ? { exclude } : {}) });
    const sink = memorySpanSink();
    const estimate = () => promptTokenEstimate(fake.requests[0]!.segments);
    return { fake, scoped, budget, sink, estimate };
  };

  it("never falls back when an SDK ends a cut-off stream quietly, and charges it by estimate (D-103, D-130)", async () => {
    const q = quick((req) => (req.modelId === "fake:small" ? { kind: "partial", text: "half an answer", then: "quiet" } : { kind: "ok", text: "FALLBACK" }));
    const seen: StreamItem[] = [];
    const err = await withTrace({ sink: q.sink, appId: "t" }, async () => {
      for await (const i of q.scoped.stream(ask)) seen.push(i);
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).attempts).toEqual([{ model: "fake:small", outcome: "timeout" }]);
    expect(text(seen)).toBe("half an answer");
    expect(seen.some((i) => i.type === "done")).toBe(false);
    expect(q.fake.requests.map((r) => r.modelId)).toEqual(["fake:small"]);
    // The prompt estimate plus the streamed bytes, not the one output token the opening event reported.
    expect(q.budget.view().used().tokens).toBe(q.estimate() + "half an answer".length);
    expect(q.sink.spans.find((s) => s.name.startsWith("chat"))?.attributes).toMatchObject({ [OSSUARY.costEstimated]: true });
    expect(q.scoped.served).toEqual(["fake:small"]);
  });

  it("charges a stream the consumer cancelled after text was sent by estimate (D-130)", async () => {
    const q = quick([{ kind: "partial", text: "a long answer", then: "quiet" }]);
    await withTrace({ sink: q.sink, appId: "t" }, async () => {
      for await (const i of q.scoped.stream(ask)) {
        if (i.type === "delta") break;
      }
    });
    expect(q.fake.requests).toHaveLength(1);
    expect(q.budget.view().used().tokens).toBe(q.estimate() + "a long answer".length);
    expect(q.sink.spans.find((s) => s.name.startsWith("chat"))?.attributes).toMatchObject({ [OSSUARY.costEstimated]: true });
  });

  it("settles an attempt that timed out before any text at the prompt estimate, not at nothing (D-130)", async () => {
    const q = quick([{ kind: "timeout" }, { kind: "timeout" }]);
    await expect(withTrace({ sink: q.sink, appId: "t" }, () => q.scoped.call(ask))).rejects.toBeInstanceOf(GatewayError);
    expect(q.fake.requests.map((r) => r.modelId)).toEqual(["fake:small", "fake-b:small"]);
    expect(q.budget.view().used().tokens).toBe(2 * q.estimate());
    expect(q.budget.view().used().spendMicros).toBeGreaterThan(0);
    expect(q.sink.spans.filter((s) => s.name.startsWith("chat")).map((s) => s.attributes[OSSUARY.costEstimated])).toEqual([true, true]);
  });

  it("never switches a judge stream to the fallback after text was shown, even when the served model is excluded", async () => {
    const fake = createFakeProvider([{ kind: "ok", text: "PRIMARY says pass" }, { kind: "ok", text: "FALLBACK says fail" }], { chunk: 8 });
    // The primary (fake:mid) reports that fake:small, the excluded model, answered.
    const provider = {
      vendors: fake.vendors,
      send: fake.send,
      async *stream(req: ProviderRequest): AsyncIterable<StreamEvent> {
        for await (const e of fake.stream(req)) yield e.type === "done" && req.modelId === "fake:mid" ? { type: "done", response: { ...e.response, model: "small" } } : e;
      },
    };
    const gateway = createGateway({ models: fakeModelRegister(), providers: [provider], vendorAdapters: false, env: {}, sleep: async () => {} });
    const judged: Routing = { steps: { judge: { tier: "mid", effort: "low", role: "judge", max_output_tokens: 100 } } };
    const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing: judged, stepName: "judge", budget: new Budget({ steps: 10, tokens: 1e6, activeMs: 60_000, spendMicros: 1e9 }), exclude: new Set(["fake:small"]) });
    const seen: StreamItem[] = [];
    const err = await (async () => {
      for await (const i of scoped.stream(ask)) seen.push(i);
    })().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).attempts).toEqual([{ model: "fake:mid", outcome: "judge_excluded" }]);
    expect(text(seen)).toBe("PRIMARY says pass");
    expect(fake.requests.map((r) => r.modelId)).toEqual(["fake:mid"]);
  });

  it("cancels the attempt when the consumer stops early", async () => {
    const { fake, scoped } = setup([{ kind: "ok", text: "a long answer that keeps going" }]);
    for await (const i of scoped.stream(ask)) {
      if (i.type === "delta") break;
    }
    expect(fake.requests).toHaveLength(1);
  });
});
