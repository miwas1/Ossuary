// Anthropic Messages API adapter (Requirement 9; 03 Requirements 2 to 7). Vendor cache order: tools,
// then the system prompt, Skills and reference documents as system blocks, then the turn (D-65). One
// 5-minute breakpoint ends the stable prefix. Images, PDFs, tool calls and tool results are sent as
// native blocks; thinking is set explicitly on every request (D-102). An assistant turn that came back
// with thinking blocks is replayed exactly as received, to the same model only (D-127), and
// structured-output schemas are trimmed to the keywords the API accepts (D-129). A stream counts as
// finished only at `message_stop`, because the SDK ends a cut-off stream without an error.
import Anthropic from "@anthropic-ai/sdk";
import { ProviderError } from "../../errors.ts";
import type { Part, Provider, ProviderRequest, ProviderResponse, StopReason, StreamEvent, ToolCall } from "../types.ts";
import { modelFamily, textOf } from "../types.ts";
import { parseToolInput, sdkRefused, toProviderError } from "./classify.ts";

const CACHE = { type: "ephemeral", ttl: "5m" } as const;

type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface AnthropicBody {
  model: string;
  max_tokens: number;
  thinking: { type: string };
  tools?: { name: string; description?: string; input_schema: Record<string, unknown>; cache_control?: typeof CACHE }[];
  system?: { type: "text"; text: string; cache_control?: typeof CACHE }[];
  messages: { role: "user" | "assistant"; content: (Block & { text?: string })[] }[];
  output_config: { effort: string; format?: { type: "json_schema"; schema: Record<string, unknown> } };
}

const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64");

function block(p: Exclude<Part, { type: "replay" }>): Block {
  switch (p.type) {
    case "text":
      return { type: "text", text: p.text };
    case "image":
      return { type: "image", source: { type: "base64", media_type: p.mediaType, data: b64(p.data) } };
    case "document":
      return { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(p.data) } };
    case "tool_call":
      return { type: "tool_use", id: p.id, name: p.name, input: p.input ?? {} };
    case "tool_result":
      return { type: "tool_result", tool_use_id: p.id, content: p.content, ...(p.isError ? { is_error: true } : {}) };
  }
}

/**
 * One turn's content: the vendor's own blocks when the model being asked wrote them, otherwise the neutral
 * parts. Thinking blocks are signed by the model that wrote them, so another model, even from this vendor
 * (a fallback to another allowed tier), gets the text and tool calls instead (D-127).
 */
function content(parts: readonly Part[], modelId: string): Block[] {
  const sameModel = (id: string | undefined) => id === undefined || modelFamily(id) === modelFamily(modelId);
  const replay = parts.find((p) => p.type === "replay" && p.vendor === "anthropic" && sameModel(p.model));
  if (replay?.type === "replay") return replay.blocks as Block[];
  return parts.filter((p) => p.type !== "replay").map(block);
}

// Keywords Anthropic's structured outputs reject. The gateway still checks them, because every reply is
// parsed with the original Zod schema.
const UNSUPPORTED = new Set(["$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems"]);
const NAME_MAPS = new Set(["properties", "$defs", "definitions", "patternProperties"]);

/** Pure: a JSON Schema without the keywords Anthropic's structured outputs reject (D-129). */
export function anthropicSchema(node: unknown, names = false): unknown {
  if (Array.isArray(node)) return node.map((n) => anthropicSchema(n));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    // Under `properties` the keys are field names, not keywords, so none is dropped.
    if (!names && (UNSUPPORTED.has(key) || (key === "minItems" && typeof value === "number" && value > 1))) continue;
    // Structured outputs reject `oneOf` (a zod discriminated union); `anyOf` accepts the same values here, and the
    // gateway re-validates every reply with zod, so the exclusivity is still enforced.
    out[!names && key === "oneOf" ? "anyOf" : key] = anthropicSchema(value, !names && NAME_MAPS.has(key));
  }
  return out;
}

/** Pure: the request body for a provider request. */
export function buildAnthropicRequest(req: Omit<ProviderRequest, "signal">): AnthropicBody {
  const tools = req.segments
    .filter((s) => s.kind === "tool" && s.tool)
    .map((s) => ({ name: s.tool!.name, ...(s.tool!.description ? { description: s.tool!.description } : {}), input_schema: s.tool!.inputSchema }));
  const system = req.segments.filter((s) => s.kind === "system" || s.kind === "skill" || s.kind === "reference").map((s) => ({ type: "text" as const, text: textOf(s.parts) }));
  const messages = req.segments
    .filter((s) => s.kind === "turn")
    .map((s) => ({ role: s.role === "assistant" ? ("assistant" as const) : ("user" as const), content: content(s.parts, req.modelId) }));
  const lastSystem = system.at(-1);
  if (lastSystem) Object.assign(lastSystem, { cache_control: CACHE });
  else if (tools.length > 0) Object.assign(tools.at(-1)!, { cache_control: CACHE });
  return {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    thinking: { type: req.thinking === "off" && req.thinkingOff ? req.thinkingOff : "adaptive" },
    ...(tools.length ? { tools } : {}),
    ...(system.length ? { system } : {}),
    messages,
    output_config: { effort: req.effort, ...(req.jsonSchema ? { format: { type: "json_schema" as const, schema: anthropicSchema(req.jsonSchema) as Record<string, unknown> } } : {}) },
  };
}

interface AnthropicMessage {
  model: string;
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  content: ({ type: string; text?: string; id?: string; name?: string; input?: unknown } & Record<string, unknown>)[];
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
}

/** Pure: the gateway's reading of an Anthropic stop_reason (D-100). */
export function anthropicStop(reason: string | null): StopReason {
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "max_tokens";
  if (reason === "refusal") return "refusal";
  if (reason === "tool_use") return "tool_use";
  return "end";
}

/** Pure: Anthropic reports input_tokens without cached tokens, so the total is the sum of the three. */
export function readAnthropicResponse(msg: AnthropicMessage): ProviderResponse {
  const write = msg.usage.cache_creation_input_tokens ?? 0;
  const read = msg.usage.cache_read_input_tokens ?? 0;
  const toolCalls: ToolCall[] = msg.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id ?? "", name: b.name ?? "", input: b.input ?? {} }));
  const category = msg.stop_details?.category ?? undefined;
  // Anything beyond text and tool calls (thinking) must go back unchanged on the next turn (D-127).
  const replay = msg.content.some((b) => b.type !== "text" && b.type !== "tool_use");
  return {
    text: msg.content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join(""),
    model: msg.model,
    finishReason: msg.stop_reason ?? "unknown",
    stop: anthropicStop(msg.stop_reason),
    toolCalls,
    ...(category ? { refusalCategory: category } : {}),
    ...(replay ? { replay: { vendor: "anthropic", blocks: msg.content } } : {}),
    inputTokens: msg.usage.input_tokens + write + read,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    outputTokens: msg.usage.output_tokens,
  };
}

interface AnthropicEvent {
  type: string;
  index?: number;
  message?: AnthropicMessage;
  content_block?: { type: string } & Record<string, unknown>;
  delta?: { type?: string; text?: string; partial_json?: string; thinking?: string; signature?: string; stop_reason?: string | null; stop_details?: { category?: string | null } | null };
  usage?: Partial<AnthropicMessage["usage"]>;
}

/**
 * Pure: Messages API stream events → deltas and one final response, with every block rebuilt as it was
 * sent. A stream that ends before `message_stop` and its stop reason was cut off (the SDK returns quietly
 * when its request is aborted), so it throws rather than passing part of an answer off as the whole.
 */
export async function* readAnthropicStream(events: AsyncIterable<AnthropicEvent>): AsyncIterable<StreamEvent> {
  let msg: AnthropicMessage | undefined;
  let stopped = false;
  const blocks: ({ type: string } & Record<string, unknown>)[] = [];
  const json: string[] = [];
  for await (const e of events) {
    if (e.type === "message_start" && e.message) msg = { ...e.message, content: [], usage: { ...e.message.usage } };
    else if (e.type === "content_block_start" && e.content_block) {
      const i = e.index ?? blocks.length;
      blocks[i] = { ...e.content_block };
      json[i] = "";
    } else if (e.type === "content_block_delta" && e.delta) {
      const i = e.index ?? blocks.length - 1;
      const b = blocks[i];
      if (e.delta.type === "text_delta" && e.delta.text) {
        if (b) b.text = `${typeof b.text === "string" ? b.text : ""}${e.delta.text}`;
        yield { type: "delta", text: e.delta.text };
      } else if (e.delta.type === "input_json_delta" && b) json[i] += e.delta.partial_json ?? "";
      else if (e.delta.type === "thinking_delta" && b) b.thinking = `${typeof b.thinking === "string" ? b.thinking : ""}${e.delta.thinking ?? ""}`;
      else if (e.delta.type === "signature_delta" && b) b.signature = e.delta.signature;
    } else if (e.type === "message_delta" && msg) {
      if (e.delta?.stop_reason !== undefined) msg.stop_reason = e.delta.stop_reason;
      if (e.delta?.stop_details !== undefined) msg.stop_details = e.delta.stop_details;
      Object.assign(msg.usage, Object.fromEntries(Object.entries(e.usage ?? {}).filter(([, v]) => v !== null && v !== undefined)));
    } else if (e.type === "message_stop") stopped = true;
  }
  if (!msg) throw new ProviderError("server", "anthropic stream ended without a message");
  if (!stopped || msg.stop_reason === null) throw new ProviderError("server", "anthropic stream ended before message_stop");
  msg.content = blocks.flatMap((b, i) => (b ? [b.type === "tool_use" ? { ...b, input: parseToolInput(json[i]) } : b] : []));
  yield { type: "done", response: readAnthropicResponse(msg) };
}

/** The SDK's own default limit, used when a request names none. */
const SDK_TIMEOUT_MS = 600_000;

/** An SDK failure as a ProviderError. An error that isn't an API error was raised by the SDK itself before anything was sent: a client error, never an outage. */
export function anthropicFailure(err: unknown): ProviderError {
  return err instanceof Anthropic.AnthropicError && !(err instanceof Anthropic.APIError) ? sdkRefused("anthropic") : toProviderError("anthropic", err);
}

export function createAnthropicProvider(opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}): Provider {
  const client = () => {
    const apiKey = (opts.env ?? process.env).ANTHROPIC_API_KEY;
    if (!apiKey) throw new ProviderError("client", "ANTHROPIC_API_KEY is not set");
    return new Anthropic({ apiKey, maxRetries: 0, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  };
  return {
    vendors: ["anthropic"],
    async send(req) {
      const c = client();
      try {
        // An explicit timeout skips the SDK's own guard, which refuses a non-streamed request whose
        // max_tokens is above about 21,333 before sending it. The gateway's signal is the real limit.
        const msg = await c.messages.create(buildAnthropicRequest(req) as unknown as Anthropic.MessageCreateParamsNonStreaming, { signal: req.signal, timeout: req.timeoutMs ?? SDK_TIMEOUT_MS });
        return readAnthropicResponse(msg as unknown as AnthropicMessage);
      } catch (err) {
        throw anthropicFailure(err);
      }
    },
    async *stream(req) {
      const c = client();
      let events: unknown;
      try {
        events = await c.messages.create({ ...(buildAnthropicRequest(req) as unknown as Anthropic.MessageCreateParamsNonStreaming), stream: true }, { signal: req.signal });
      } catch (err) {
        throw anthropicFailure(err);
      }
      try {
        yield* readAnthropicStream(events as AsyncIterable<AnthropicEvent>);
      } catch (err) {
        throw toProviderError("anthropic", err);
      }
    },
  };
}
