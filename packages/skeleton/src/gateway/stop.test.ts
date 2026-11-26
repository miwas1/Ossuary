// 03-skeleton-hardening Requirements 1 to 3: the fake provider's new outcomes, vendor stop reasons,
// truncation, refusals and thinking.
import { describe, expect, it } from "vitest";
import { GatewayError, Refused, Truncated } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import type { Routing } from "../manifest/schemas.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { memorySpanSink, withTrace } from "../trace/trace.ts";
import { createFakeProvider, fakeModelRegister, type FakeScript } from "./fake.ts";
import { createGateway, type ChargeBudget } from "./gateway.ts";
import { anthropicStop, buildAnthropicRequest, readAnthropicResponse } from "./providers/anthropic.ts";
import { buildOpenAiRequest, readOpenAiResponse } from "./providers/openai.ts";
import { thinkingFor } from "./thinking.ts";
import type { ProviderRequest } from "./types.ts";

const routing: Routing = { steps: { gen: { tier: "small", effort: "low", max_output_tokens: 100 } } };
const open = (): ChargeBudget => new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });

function setup(script: FakeScript, budget: ChargeBudget = open(), r: Routing = routing) {
  const fake = createFakeProvider(script);
  const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {}, sleep: async () => {} });
  const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing: r, stepName: "gen", budget });
  return { fake, scoped };
}
const ask = { system: "s", turn: [{ role: "user" as const, content: "hello" }] };

describe("fake provider outcomes (03 Requirement 1)", () => {
  const req = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({ modelId: "fake:small", model: "small", segments: [], effort: "low", maxOutputTokens: 50, thinking: "off", signal: new AbortController().signal, ...over });

  it("returns truncated, refused and tool-call responses with their stop reasons", async () => {
    const fake = createFakeProvider([{ kind: "truncated", text: "half" }, { kind: "refused", category: "cyber" }, { kind: "tool_calls", calls: [{ id: "c1", name: "lookup", input: { q: 1 } }] }]);
    expect(await fake.send(req())).toMatchObject({ text: "half", stop: "max_tokens", outputTokens: 50 });
    expect(await fake.send(req())).toMatchObject({ stop: "refusal", refusalCategory: "cyber" });
    expect(await fake.send(req())).toMatchObject({ stop: "tool_use", toolCalls: [{ id: "c1", name: "lookup", input: { q: 1 } }] });
  });

  it("answers guard calls unflagged by default, without moving the script", async () => {
    const fake = createFakeProvider([{ kind: "ok", text: "first" }]);
    const verdict = await fake.send(req({ purpose: "guard" }));
    expect(JSON.parse(verdict.text)).toEqual({ flagged: false, categories: [], signals: [] });
    expect((await fake.send(req())).text).toBe("first");
    const flagged = createFakeProvider([], { guard: (t) => ({ flagged: t.includes("bad"), categories: ["x"] }) });
    expect(JSON.parse((await flagged.send(req({ purpose: "guard", segments: [{ kind: "turn", role: "user", parts: [{ type: "text", text: "bad" }] }] }))).text).flagged).toBe(true);
  });

  it("streams every outcome as deltas, then its final record", async () => {
    const fake = createFakeProvider([{ kind: "ok", text: "abcdefghijklmnop" }, { kind: "partial", text: "abc", then: "server" }], { chunk: 4 });
    const events: unknown[] = [];
    for await (const e of fake.stream(req())) events.push(e);
    expect(events.filter((e) => (e as { type: string }).type === "delta")).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({ type: "done", response: { text: "abcdefghijklmnop" } });
    const got: string[] = [];
    await expect(
      (async () => {
        for await (const e of fake.stream(req())) if (e.type === "delta") got.push(e.text);
      })(),
    ).rejects.toMatchObject({ failureClass: "server" });
    expect(got.join("")).toBe("abc");
  });
});

describe("vendor stop reasons (03 Requirement 2.1)", () => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  it.each([
    ["end_turn", "end"],
    ["stop_sequence", "end"],
    ["pause_turn", "end"],
    ["max_tokens", "max_tokens"],
    ["model_context_window_exceeded", "max_tokens"],
    ["refusal", "refusal"],
    ["tool_use", "tool_use"],
  ])("Anthropic %s → %s", (raw, stop) => {
    expect(anthropicStop(raw)).toBe(stop);
    expect(readAnthropicResponse({ model: "m", stop_reason: raw, content: [], usage }).stop).toBe(stop);
  });

  it("reads Anthropic tool calls and the refusal category", () => {
    const r = readAnthropicResponse({ model: "m", stop_reason: "tool_use", content: [{ type: "text", text: "looking" }, { type: "tool_use", id: "t1", name: "find", input: { a: 1 } }], usage });
    expect(r.toolCalls).toEqual([{ id: "t1", name: "find", input: { a: 1 } }]);
    expect(readAnthropicResponse({ model: "m", stop_reason: "refusal", stop_details: { category: "cyber" }, content: [], usage }).refusalCategory).toBe("cyber");
  });

  it("reads OpenAI completions, truncations, refusal parts, content filters and function calls", () => {
    const msg = (content: { type: string; text?: string; refusal?: string }[]) => [{ type: "message", content }];
    expect(readOpenAiResponse({ model: "m", status: "completed", output: msg([{ type: "output_text", text: "hi" }]) })).toMatchObject({ stop: "end", text: "hi" });
    expect(readOpenAiResponse({ model: "m", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: msg([{ type: "output_text", text: "h" }]) }).stop).toBe("max_tokens");
    expect(readOpenAiResponse({ model: "m", status: "completed", output: msg([{ type: "refusal", refusal: "no" }]) })).toMatchObject({ stop: "refusal", text: "no" });
    expect(readOpenAiResponse({ model: "m", status: "incomplete", incomplete_details: { reason: "content_filter" } }).stop).toBe("refusal");
    const call = readOpenAiResponse({ model: "m", status: "completed", output: [{ type: "function_call", call_id: "c9", name: "find", arguments: '{"q":"x"}' }] });
    expect(call).toMatchObject({ stop: "tool_use", toolCalls: [{ id: "c9", name: "find", input: { q: "x" } }] });
    expect(() => readOpenAiResponse({ model: "m", status: "failed" })).toThrow("did not complete");
  });
});

describe("truncation and refusal in the gateway (03 Requirement 2)", () => {
  it("retries a truncated answer once on the served model with twice the allowance", async () => {
    const { fake, scoped } = setup([{ kind: "truncated", text: "half" }, { kind: "ok", text: "whole" }]);
    const sink = memorySpanSink();
    const res = await withTrace({ sink, appId: "t" }, () => scoped.call(ask));
    expect(res.text).toBe("whole");
    expect(fake.requests.map((r) => [r.modelId, r.maxOutputTokens])).toEqual([["fake:small", 100], ["fake:small", 200]]);
    expect(sink.spans.filter((s) => s.attributes[OSSUARY.truncatedRetry] === true)).toHaveLength(1);
  });

  it("throws Truncated when the retry is cut off too, and never returns the half answer", async () => {
    const { fake, scoped } = setup([{ kind: "truncated", text: "half" }]);
    await expect(scoped.call(ask)).rejects.toBeInstanceOf(Truncated);
    expect(fake.requests).toHaveLength(2);
  });

  it("throws Truncated when the budget can't hold the retry", async () => {
    // Enough for one attempt at 100 output tokens, not for a second at 200.
    const budget = new Budget({ steps: 10, tokens: 300, activeMs: 60_000, spendMicros: 1_000_000_000 });
    const { fake, scoped } = setup([{ kind: "truncated", text: "half", usage: { inputTokens: 40, outputTokens: 100 } }], budget);
    const err = await scoped.call(ask).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Truncated);
    expect((err as Error).message).toContain("no budget");
    expect(fake.requests).toHaveLength(1);
  });

  it("throws Refused on a refusal, records it, and never tries the fallback vendor", async () => {
    const { fake, scoped } = setup([{ kind: "refused", category: "weapons" }]);
    const sink = memorySpanSink();
    const err = await withTrace({ sink, appId: "t" }, () => scoped.call(ask)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Refused);
    expect((err as Refused).category).toBe("weapons");
    expect(fake.requests.map((r) => r.modelId)).toEqual(["fake:small"]);
    const chat = sink.spans.find((s) => s.name.startsWith("chat"));
    expect(chat?.attributes).toMatchObject({ [OSSUARY.refused]: true, [OSSUARY.refusalCategory]: "weapons" });
  });

  it("returns tool calls with stop tool_use, and refuses a schema on stream()", async () => {
    const { scoped } = setup([{ kind: "tool_calls", calls: [{ id: "a", name: "t", input: {} }] }]);
    const res = await scoped.call(ask);
    expect(res).toMatchObject({ stop: "tool_use", toolCalls: [{ id: "a", name: "t" }] });
    const { scoped: s2 } = setup([{ kind: "ok", text: "x" }]);
    const { z } = await import("zod");
    await expect((async () => {
      for await (const _ of s2.stream({ ...ask, schema: z.string() })) void _;
    })()).rejects.toBeInstanceOf(GatewayError);
  });
});

describe("thinking (03 Requirement 3)", () => {
  it("turns thinking off only where the model can, and adds the thinking allowance otherwise", () => {
    expect(thinkingFor({ thinking: "off" }, { thinking_off: "disabled" }, 300)).toEqual({ mode: "off", vendorOff: "disabled", maxTokens: 300 });
    expect(thinkingFor({ thinking: "off", thinking_tokens: 1024 }, {}, 300)).toEqual({ mode: "adaptive", maxTokens: 1324 });
    expect(thinkingFor({ thinking: "adaptive" }, { thinking_off: "none" }, 300)).toEqual({ mode: "adaptive", maxTokens: 2348 });
    expect(thinkingFor({}, { thinking_off: "disabled" }, 300).mode).toBe("off");
    expect(thinkingFor({ thinking: "adaptive", thinking_tokens: 32_000 }, {}, 40_000).maxTokens).toBe(64_000);
  });

  it("sends the vendor's thinking settings", () => {
    const base = { modelId: "x:m", model: "m", segments: [], effort: "low" as const, maxOutputTokens: 300 };
    expect(buildAnthropicRequest({ ...base, thinking: "off", thinkingOff: "disabled" }).thinking).toEqual({ type: "disabled" });
    expect(buildAnthropicRequest({ ...base, thinking: "off", thinkingOff: "between_tools" }).thinking).toEqual({ type: "between_tools" });
    expect(buildAnthropicRequest({ ...base, thinking: "adaptive" })).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "low" } });
    expect(buildOpenAiRequest({ ...base, thinking: "off", thinkingOff: "none" }).reasoning).toEqual({ effort: "none" });
    expect(buildOpenAiRequest({ ...base, thinking: "adaptive" }).reasoning).toEqual({ effort: "low" });
  });

  it("reserves and sends the larger limit when the model may think, and records the mode", async () => {
    const models = fakeModelRegister();
    delete (models.prices["fake:small"] as { thinking_off?: string }).thinking_off;
    const fake = createFakeProvider([{ kind: "ok", text: "x" }]);
    const gateway = createGateway({ models, providers: [fake], vendorAdapters: false, env: {} });
    const r: Routing = { steps: { gen: { tier: "small", effort: "low", thinking: "off", max_output_tokens: 300, thinking_tokens: 1024 } } };
    const reserved: number[] = [];
    const b = new Budget({ steps: 10, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1_000_000_000 });
    const budget: ChargeBudget = { ...b, reserve: (t, m) => (reserved.push(t), b.reserve(t, m)), settle: b.settle.bind(b), release: b.release.bind(b), remainingMs: b.remainingMs.bind(b), timeExceeded: b.timeExceeded.bind(b) };
    const sink = memorySpanSink();
    await withTrace({ sink, appId: "t" }, () => gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing: r, stepName: "gen", budget }).call(ask));
    expect(fake.requests[0]).toMatchObject({ thinking: "adaptive", maxOutputTokens: 1324 });
    expect(reserved[0]).toBeGreaterThanOrEqual(1324);
    expect(sink.spans.find((s) => s.name.startsWith("chat"))?.attributes[OSSUARY.thinking]).toBe("adaptive");
  });
});
