// Vendor-neutral gateway contracts (plan §6, Requirement 9.1; 03 Requirements 1 to 7).
import type { ZodType } from "zod";
import type { Effort } from "../manifest/schemas.ts";

export type SegmentKind = "system" | "skill" | "tool" | "reference" | "turn";
export const CACHE_ORDER: readonly SegmentKind[] = ["system", "skill", "tool", "reference", "turn"];

export type Part =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: Uint8Array }
  | { type: "document"; mediaType: "application/pdf"; data: Uint8Array; pages: number }
  /** An assistant's request to run a tool (03 Requirement 7.1). */
  | { type: "tool_call"; id: string; name: string; input: unknown }
  /** The answer to one tool call, sent back in a user turn. */
  | { type: "tool_result"; id: string; content: string; isError?: boolean }
  /**
   * An assistant turn exactly as its vendor returned it, thinking blocks included. That vendor's adapter
   * sends `blocks` unchanged in place of the turn's text and tool calls, but only to the model that wrote
   * them (`model`, the served Model ID); other models and vendors get the text and tool calls (D-127).
   */
  | { type: "replay"; vendor: string; model?: string; blocks: unknown[]; tokens: number };

export interface ToolSpec {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface Segment {
  kind: SegmentKind;
  role: "system" | "user" | "assistant";
  parts: Part[];
  /** Set on tool segments, so adapters can send the structured definition. */
  tool?: ToolSpec;
}

export interface Message {
  role: "user" | "assistant";
  content: string | Part[];
}

export interface CallRequest<T = string> {
  /** The routing.yaml step; defaults to the running step's name and may not name another step (D-66), except `guard` (D-115). */
  step?: string;
  system: string;
  skills?: string[];
  tools?: ToolSpec[];
  reference?: string[];
  turn: Message[];
  schema?: ZodType<T>;
}

export type ThinkingMode = "off" | "adaptive";

export interface ProviderRequest {
  /** The full Model ID, vendor included. */
  modelId: string;
  /** The vendor's own model name: the Model ID without "vendor:". */
  model: string;
  segments: readonly Segment[];
  effort: Effort;
  /** The output limit actually sent: the answer allowance, plus the thinking allowance when the model may think (D-102). */
  maxOutputTokens: number;
  thinking: ThinkingMode;
  /** The vendor value that turns thinking off; set only when `thinking` is "off". */
  thinkingOff?: string;
  jsonSchema?: Record<string, unknown>;
  /** "guard" marks a guard-classifier call (D-115). */
  purpose?: "guard";
  signal: AbortSignal;
  /** The attempt's time limit. The gateway aborts `signal` when it passes; an SDK that needs an explicit limit is given this one. */
  timeoutMs?: number;
}

/** The gateway's reading of why the model stopped (D-100). */
export type StopReason = "end" | "max_tokens" | "refusal" | "tool_use";

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ProviderResponse {
  text: string;
  model: string;
  /** The vendor's raw stop value, for the span. */
  finishReason: string;
  stop: StopReason;
  toolCalls: ToolCall[];
  /** The vendor's refusal category, when it gave one. */
  refusalCategory?: string;
  /** The vendor's own content blocks, set when they hold more than text and tool calls (thinking), for replay (D-127). */
  replay?: { vendor: string; blocks: unknown[] };
  /** All input tokens, cached ones included (OpenTelemetry's gen_ai.usage.input_tokens). */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

export type StreamEvent = { type: "delta"; text: string } | { type: "done"; response: ProviderResponse };

/** One provider interface for every vendor (MODEL-01). Failures are thrown as ProviderError. */
export interface Provider {
  readonly vendors: readonly string[];
  send(req: ProviderRequest): Promise<ProviderResponse>;
  /** Stream the answer. Providers without it are streamed as one delta from send() (D-103). */
  stream?(req: ProviderRequest): AsyncIterable<StreamEvent>;
}

/** A dated snapshot's model family: the Model ID without its date suffix (D-79). */
export function modelFamily(id: string): string {
  return id.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, "");
}

export function textOf(parts: readonly Part[]): string {
  return parts.map((p) => (p.type === "text" ? p.text : "")).join("");
}
