import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_EDGE, MAX_PIXELS, fitWithin, prepareImage } from "./media.ts";

describe("resize properties", () => {
  // Feature: 03-skeleton-hardening, Property P3-8: The resize step fits the standard resolution and never enlarges an image
  it("P3-8: fitWithin stays within 1,568 px and 1,150,000 px, never enlarges, and keeps the aspect ratio", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20_000 }), fc.integer({ min: 1, max: 20_000 }), (w, h) => {
        const out = fitWithin(w, h);
        expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(MAX_EDGE);
        expect(out.width * out.height).toBeLessThanOrEqual(MAX_PIXELS);
        expect(out.width).toBeLessThanOrEqual(w);
        expect(out.height).toBeLessThanOrEqual(h);
        expect(out.width).toBeGreaterThanOrEqual(1);
        expect(out.height).toBeGreaterThanOrEqual(1);
        if (w <= MAX_EDGE && h <= MAX_EDGE && w * h <= MAX_PIXELS) expect(out).toEqual({ width: w, height: h });
        // Aspect ratio within the rounding of one pixel on each side.
        if (out.width > 4 && out.height > 4) expect(Math.abs(out.width / out.height - w / h)).toBeLessThanOrEqual((w / h) * (3 / Math.min(out.width, out.height)) + 1e-9);
      }),
      { numRuns: 1_000 },
    );
  });

  it("P3-8: prepareImage returns real images within the limits for any size", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2_600 }), fc.integer({ min: 1, max: 2_600 }), async (w, h) => {
        const data = new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: "#808080" } }).png().toBuffer());
        const meta = await sharp((await prepareImage(data, "image/png")).data).metadata();
        expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(MAX_EDGE);
        expect(meta.width! * meta.height!).toBeLessThanOrEqual(MAX_PIXELS);
        expect(meta.width!).toBeLessThanOrEqual(w);
        expect(meta.height!).toBeLessThanOrEqual(h);
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
