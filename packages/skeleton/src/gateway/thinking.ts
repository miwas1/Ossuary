// Thinking per step and per model (D-102). Pure: the routing entry and the serving model's price row
// decide whether the model may think and what output limit to send.
import type { ModelStep, Price } from "../manifest/schemas.ts";
import type { ThinkingMode } from "./types.ts";

export const DEFAULT_THINKING_TOKENS = 2_048;
export const MAX_OUTPUT_TOKENS = 64_000;

export interface ThinkingPlan {
  mode: ThinkingMode;
  /** The vendor value that turns thinking off, when mode is "off". */
  vendorOff?: string;
  /** The output limit to send and reserve: the answer allowance, plus the thinking allowance when the model may think. */
  maxTokens: number;
}

export function thinkingFor(entry: Pick<ModelStep, "thinking" | "thinking_tokens">, price: Pick<Price, "thinking_off"> | undefined, answerTokens: number): ThinkingPlan {
  const off = (entry.thinking ?? "off") === "off" && price?.thinking_off !== undefined;
  if (off) return { mode: "off", vendorOff: price!.thinking_off!, maxTokens: answerTokens };
  return { mode: "adaptive", maxTokens: Math.min(MAX_OUTPUT_TOKENS, answerTokens + (entry.thinking_tokens ?? DEFAULT_THINKING_TOKENS)) };
}
