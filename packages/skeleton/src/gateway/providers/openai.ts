// OpenAI Responses API adapter (Requirement 9; 03 Requirements 2 to 7). Vendor cache order: tools,
// then one developer message holding the system prompt, Skills and reference documents, then the turn.
// The top-level `instructions` field is never used, because newer models append it after the input and
// bill it uncached (D-69). Explicit caching with a 30-minute lifetime ends at the developer message.
// Tool calls and results are top-level input items; images and PDFs are native content parts.
import OpenAI from "openai";
import { ProviderError } from "../../errors.ts";
import type { Part, Provider, ProviderRequest, ProviderResponse, StopReason, StreamEvent, ToolCall } from "../types.ts";
import { textOf } from "../types.ts";
import { parseToolInput, sdkRefused, toProviderError } from "./classify.ts";

type Content =
  | { type: "input_text" | "output_text"; text: string; prompt_cache_breakpoint?: { mode: "explicit" } }
  | { type: "input_image"; image_url: string; detail: "high"; text?: undefined; prompt_cache_breakpoint?: undefined }
  | { type: "input_file"; filename: string; file_data: string; text?: undefined; prompt_cache_breakpoint?: undefined };
export type OpenAiMessage = { type?: "message"; role: "developer" | "user" | "assistant"; content: Content[] };
export type OpenAiItem = OpenAiMessage | { type: "function_call"; call_id: string; name: string; arguments: string } | { type: "function_call_output"; call_id: string; output: string };

export interface OpenAiBody {
  model: string;
  tools?: { type: "function"; name: string; description?: string; parameters: Record<string, unknown>; strict: false }[];
  input: OpenAiItem[];
  prompt_cache_options: { mode: "explicit"; ttl: "30m" };
  reasoning: { effort: string };
  max_output_tokens: number;
  store: false;
  text?: { format: { type: "json_schema"; name: string; schema: Record<string, unknown>; strict: false } };
}

export const isMessage = (i: OpenAiItem): i is OpenAiMessage => "role" in i;
const dataUrl = (mediaType: string, data: Uint8Array) => `data:${mediaType};base64,${Buffer.from(data).toString("base64")}`;

function content(p: Part, role: "user" | "assistant"): Content | undefined {
  if (p.type === "text") return { type: role === "assistant" ? "output_text" : "input_text", text: p.text };
  if (p.type === "image") return { type: "input_image", image_url: dataUrl(p.mediaType, p.data), detail: "high" };
  if (p.type === "document") return { type: "input_file", filename: "document.pdf", file_data: dataUrl(p.mediaType, p.data) };
  return undefined;
}

/** Pure: the request body for a provider request. */
export function buildOpenAiRequest(req: Omit<ProviderRequest, "signal">): OpenAiBody {
  const tools = req.segments
    .filter((s) => s.kind === "tool" && s.tool)
    .map((s) => ({ type: "function" as const, name: s.tool!.name, ...(s.tool!.description ? { description: s.tool!.description } : {}), parameters: s.tool!.inputSchema, strict: false as const }));
  const developer: Content[] = req.segments
    .filter((s) => s.kind === "system" || s.kind === "skill" || s.kind === "reference")
    .map((s) => ({ type: "input_text", text: textOf(s.parts) }));
  const lastDev = developer.at(-1);
  if (lastDev) lastDev.prompt_cache_breakpoint = { mode: "explicit" };
  const turns: OpenAiItem[] = [];
  for (const s of req.segments.filter((x) => x.kind === "turn")) {
    const role = s.role === "assistant" ? ("assistant" as const) : ("user" as const);
    const parts = s.parts.map((p) => content(p, role)).filter((c): c is Content => c !== undefined);
    // Results answer the previous turn's calls, so they come before any new user text.
    for (const p of s.parts) if (p.type === "tool_result") turns.push({ type: "function_call_output", call_id: p.id, output: p.isError ? `ERROR: ${p.content}` : p.content });
    if (parts.length) turns.push({ role, content: parts });
    for (const p of s.parts) if (p.type === "tool_call") turns.push({ type: "function_call", call_id: p.id, name: p.name, arguments: JSON.stringify(p.input ?? {}) });
  }
  return {
    model: req.model,
    ...(tools.length ? { tools } : {}),
    input: [...(developer.length ? [{ role: "developer" as const, content: developer }] : []), ...turns],
    prompt_cache_options: { mode: "explicit", ttl: "30m" },
    reasoning: { effort: req.thinking === "off" && req.thinkingOff ? req.thinkingOff : req.effort },
    max_output_tokens: req.maxOutputTokens,
    store: false,
    ...(req.jsonSchema ? { text: { format: { type: "json_schema" as const, name: "output", schema: req.jsonSchema, strict: false as const } } } : {}),
  };
}

interface OpenAiResponse {
  model: string;
  status?: string | null;
  incomplete_details?: { reason?: string | null } | null;
  output_text?: string;
  output?: { type: string; content?: { type: string; text?: string; refusal?: string }[]; call_id?: string; name?: string; arguments?: string }[];
  usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } } | null;
}

/** Pure: OpenAI's input_tokens is already the total; cached_tokens excludes tokens billed as writes. */
export function readOpenAiResponse(r: OpenAiResponse): ProviderResponse {
  const reason = r.incomplete_details?.reason ?? undefined;
  const truncated = r.status === "incomplete" && reason === "max_output_tokens";
  const filtered = r.status === "incomplete" && reason === "content_filter";
  if (r.status && r.status !== "completed" && !truncated && !filtered) {
    throw new ProviderError("server", "OpenAI did not complete the response");
  }
  const parts = (r.output ?? []).flatMap((o) => (o.type === "message" ? (o.content ?? []) : []));
  const refusal = parts.find((c) => c.type === "refusal");
  const toolCalls: ToolCall[] = (r.output ?? [])
    .filter((o) => o.type === "function_call")
    .map((o) => ({ id: o.call_id ?? "", name: o.name ?? "", input: parseToolInput(o.arguments) }));
  const text = r.output ? parts.map((c) => (c.type === "output_text" ? (c.text ?? "") : "")).join("") : (r.output_text ?? "");
  const stop: StopReason = filtered || refusal ? "refusal" : truncated ? "max_tokens" : toolCalls.length ? "tool_use" : "end";
  return {
    // A filtered or refused response's text is never used (D-101).
    text: stop === "refusal" ? (refusal?.refusal ?? "") : text,
    model: r.model,
    finishReason: reason ?? r.status ?? "unknown",
    stop,
    toolCalls,
    ...(filtered ? { refusalCategory: "content_filter" } : {}),
    inputTokens: r.usage?.input_tokens ?? 0,
    cacheReadTokens: r.usage?.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: r.usage?.input_tokens_details?.cache_write_tokens ?? 0,
    outputTokens: r.usage?.output_tokens ?? 0,
  };
}

interface OpenAiEvent {
  type: string;
  delta?: string;
  response?: OpenAiResponse;
}

/** Pure: Responses API stream events → deltas and one final response. */
export async function* readOpenAiStream(events: AsyncIterable<OpenAiEvent>): AsyncIterable<StreamEvent> {
  for await (const e of events) {
    if (e.type === "response.output_text.delta" && e.delta) yield { type: "delta", text: e.delta };
    else if ((e.type === "response.completed" || e.type === "response.incomplete" || e.type === "response.failed") && e.response) {
      yield { type: "done", response: readOpenAiResponse(e.response) };
      return;
    } else if (e.type === "error") throw new ProviderError("server", "openai stream reported an error");
  }
  throw new ProviderError("server", "openai stream ended without a final response");
}

/** An SDK failure as a ProviderError. An error that isn't an API error was raised by the SDK itself before anything was sent: a client error, never an outage. */
export function openAiFailure(err: unknown): ProviderError {
  return err instanceof OpenAI.OpenAIError && !(err instanceof OpenAI.APIError) ? sdkRefused("openai") : toProviderError("openai", err);
}

export function createOpenAiProvider(opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}): Provider {
  const client = () => {
    const apiKey = (opts.env ?? process.env).OPENAI_API_KEY;
    if (!apiKey) throw new ProviderError("client", "OPENAI_API_KEY is not set");
    return new OpenAI({ apiKey, maxRetries: 0, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  };
  return {
    vendors: ["openai"],
    async send(req) {
      const c = client();
      try {
        const resp = await c.responses.create(buildOpenAiRequest(req) as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming, { signal: req.signal });
        return readOpenAiResponse(resp as unknown as OpenAiResponse);
      } catch (err) {
        throw openAiFailure(err);
      }
    },
    async *stream(req) {
      const c = client();
      let events: unknown;
      try {
        events = await c.responses.create({ ...(buildOpenAiRequest(req) as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming), stream: true }, { signal: req.signal });
      } catch (err) {
        throw openAiFailure(err);
      }
      try {
        yield* readOpenAiStream(events as AsyncIterable<OpenAiEvent>);
      } catch (err) {
        throw toProviderError("openai", err);
      }
    },
  };
}
