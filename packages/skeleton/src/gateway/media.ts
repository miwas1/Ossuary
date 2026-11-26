// Images and PDFs (D-104, D-105). fitWithin is pure; prepareImage resizes with sharp (prebuilt
// binaries, loaded on first use) and pdfPart counts pages with pdf-lib, so the estimate and the
// spend reservation count each image and page at the model's allowance, never by bytes.
import { GatewayError } from "../errors.ts";
import type { Part, Segment } from "./types.ts";

/** Anthropic's standard resolution, which also fits OpenAI's 2,500-patch `high` detail budget (D-104). */
export const MAX_EDGE = 1_568;
export const MAX_PIXELS = 1_150_000;
const SENDABLE = new Set(["image/jpeg", "image/png", "image/webp"]);
const ACCEPTED = new Set([...SENDABLE, "image/gif"]);

/** The largest size within MAX_EDGE and MAX_PIXELS with the same aspect ratio, never larger than the original. */
export function fitWithin(width: number, height: number): { width: number; height: number } {
  if (!(width > 0 && height > 0)) throw new GatewayError(`image size ${width}×${height} is not valid`);
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  if (scale >= 1) return { width, height };
  // Floor, then step down while rounding left the area over the limit.
  // The epsilon keeps 6000 × (1568 / 6000) from flooring to 1567.
  let w = Math.max(1, Math.floor(width * scale + 1e-9));
  let h = Math.max(1, Math.floor(height * scale + 1e-9));
  while (w * h > MAX_PIXELS || Math.max(w, h) > MAX_EDGE) {
    if (w >= h) w -= 1;
    else h -= 1;
  }
  return { width: w, height: h };
}

type Sharp = typeof import("sharp");
let sharpModule: Promise<Sharp> | undefined;
const loadSharp = () => (sharpModule ??= import("sharp").then((m) => ((m as unknown as { default?: Sharp }).default ?? m) as Sharp));

/** An image part sized to the standard resolution. Images already within it pass through untouched. */
export async function prepareImage(data: Uint8Array, mediaType: string): Promise<Extract<Part, { type: "image" }>> {
  if (!ACCEPTED.has(mediaType)) throw new GatewayError(`images must be JPEG, PNG, WebP or GIF, not ${mediaType}`);
  const sharp = await loadSharp();
  let meta: { width?: number | undefined; height?: number | undefined };
  try {
    meta = await sharp(data).metadata();
  } catch {
    throw new GatewayError(`the ${mediaType} image can't be read`);
  }
  const target = fitWithin(meta.width ?? 0, meta.height ?? 0);
  const resized = target.width !== meta.width || target.height !== meta.height;
  if (!resized && SENDABLE.has(mediaType)) return { type: "image", mediaType, data };
  const format = mediaType === "image/jpeg" ? "jpeg" : mediaType === "image/webp" ? "webp" : "png";
  const out = await sharp(data, { animated: false }).resize(target.width, target.height, { fit: "fill" }).toFormat(format).toBuffer();
  return { type: "image", mediaType: `image/${format}`, data: new Uint8Array(out) };
}

/** A document part for a PDF, with its page count. Throws GatewayError for a file that isn't a readable PDF. */
export async function pdfPart(data: Uint8Array): Promise<Extract<Part, { type: "document" }>> {
  const { PDFDocument } = await import("pdf-lib");
  let pages: number;
  try {
    pages = (await PDFDocument.load(data, { updateMetadata: false })).getPageCount();
  } catch {
    throw new GatewayError("the file is not a readable PDF (it may be damaged or encrypted)");
  }
  if (pages < 1) throw new GatewayError("the PDF has no pages");
  return { type: "document", mediaType: "application/pdf", data, pages };
}

/** Resize every image part before it is estimated or sent (03 Requirement 5.4). Text-only prompts pass through as they are. */
export async function prepareSegments(segments: Segment[]): Promise<Segment[]> {
  if (!segments.some((s) => s.parts.some((p) => p.type === "image"))) return segments;
  return Promise.all(
    segments.map(async (s) => ({ ...s, parts: await Promise.all(s.parts.map((p) => (p.type === "image" ? prepareImage(p.data, p.mediaType) : p))) })),
  );
}
