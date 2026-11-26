// The prompt token estimate (D-60, D-105, D-133): one token per byte of text, images and PDF pages by
// per-model allowance, never their bytes. A token is never shorter than a byte, so this can't undercount
// text; the first recorded counts reached 0.98 tokens per byte (base64) where bytes / 2.5 allowed 0.4.
// One estimate serves the prompt-limit check and the token and spend reservations, which are settled to
// the real usage after each call. P1-5 checks it against counts real vendors reported.
import type { Part, Segment } from "./types.ts";

export const SEGMENT_ALLOWANCE = 8;
export const REQUEST_ALLOWANCE = 32;
const encoder = new TextEncoder();

/** The text a part adds to the prompt: its text, a tool call's name and input, or a tool result. */
function partText(p: Part): string {
  if (p.type === "text") return p.text;
  if (p.type === "tool_call") return p.name + JSON.stringify(p.input ?? null);
  if (p.type === "tool_result") return p.content;
  return "";
}

export function textBytes(segments: readonly Segment[]): number {
  let n = 0;
  for (const s of segments) for (const p of s.parts) n += encoder.encode(partText(p)).length;
  return n;
}

export function imageCount(segments: readonly Segment[]): number {
  let n = 0;
  for (const s of segments) for (const p of s.parts) if (p.type === "image") n += 1;
  return n;
}

export function pageCount(segments: readonly Segment[]): number {
  let n = 0;
  for (const s of segments) for (const p of s.parts) if (p.type === "document") n += p.pages;
  return n;
}

export function documentCount(segments: readonly Segment[]): number {
  let n = 0;
  for (const s of segments) for (const p of s.parts) if (p.type === "document") n += 1;
  return n;
}

/** Tokens of replayed vendor turns, as that vendor counted them when it wrote them (D-127). */
export function replayTokens(segments: readonly Segment[]): number {
  let n = 0;
  for (const s of segments) for (const p of s.parts) if (p.type === "replay") n += p.tokens;
  return n;
}

/**
 * Text bytes + one allowance per image and per PDF page + replayed turns at their recorded count
 * + per-segment and per-request allowances, in integers. A replayed turn's text and tool calls are counted
 * twice, which keeps the estimate on the high side.
 */
export function promptTokenEstimate(segments: readonly Segment[], imageAllowance = 0, pageAllowance = 0): number {
  const bytes = textBytes(segments);
  return bytes + imageCount(segments) * imageAllowance + pageCount(segments) * pageAllowance + replayTokens(segments) + segments.length * SEGMENT_ALLOWANCE + REQUEST_ALLOWANCE;
}
