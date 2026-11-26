// The prompt token estimate (D-60, D-105): text bytes / 2.5, images and PDF pages by per-model
// allowance, never their bytes. One estimate serves the prompt-limit check and the token and spend
// reservations. P1-5 checks it against counts real vendors reported.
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

/** ceil(bytes × 2 / 5) + one allowance per image and per PDF page + per-segment and per-request allowances, in integers. */
export function promptTokenEstimate(segments: readonly Segment[], imageAllowance = 0, pageAllowance = 0): number {
  const bytes = textBytes(segments);
  return Math.ceil((bytes * 2) / 5) + imageCount(segments) * imageAllowance + pageCount(segments) * pageAllowance + segments.length * SEGMENT_ALLOWANCE + REQUEST_ALLOWANCE;
}
