// 03-skeleton-hardening Requirement 5: the resize step, PDFs and media in the gateway.
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { GatewayError } from "../errors.ts";
import { Budget } from "../harness/budget.ts";
import { createFakeProvider, fakeModelRegister } from "./fake.ts";
import { createGateway } from "./gateway.ts";
import { MAX_EDGE, MAX_PIXELS, fitWithin, pdfPart, prepareImage } from "./media.ts";

const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c0ffee" } }).png().toBuffer();

describe("the resize step (03 Requirement 5.4, D-104)", () => {
  it("fits large images within the standard resolution and keeps small ones", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    const big = fitWithin(4032, 3024);
    expect(Math.max(big.width, big.height)).toBeLessThanOrEqual(MAX_EDGE);
    expect(big.width * big.height).toBeLessThanOrEqual(MAX_PIXELS);
    expect(fitWithin(6000, 200).width).toBe(MAX_EDGE);
    expect(() => fitWithin(0, 10)).toThrow(GatewayError);
  });

  it("resizes a large PNG and passes a small JPEG through untouched", async () => {
    const out = await prepareImage(new Uint8Array(await png(3000, 2000)), "image/png");
    const meta = await sharp(out.data).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(MAX_EDGE);
    expect(meta.width! * meta.height!).toBeLessThanOrEqual(MAX_PIXELS);
    expect(out.mediaType).toBe("image/png");
    const small = new Uint8Array(await sharp({ create: { width: 40, height: 30, channels: 3, background: "#000" } }).jpeg().toBuffer());
    expect((await prepareImage(small, "image/jpeg")).data).toBe(small);
  });

  it("refuses an unknown media type and unreadable bytes", async () => {
    await expect(prepareImage(new Uint8Array(4), "image/tiff")).rejects.toThrow(GatewayError);
    await expect(prepareImage(new Uint8Array([1, 2, 3]), "image/png")).rejects.toThrow("can't be read");
  });
});

describe("PDF parts (03 Requirement 5.5)", () => {
  it("counts pages and refuses a file that isn't a PDF", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.addPage();
    const part = await pdfPart(await doc.save());
    expect(part).toMatchObject({ type: "document", mediaType: "application/pdf", pages: 2 });
    await expect(pdfPart(new TextEncoder().encode("not a pdf"))).rejects.toThrow(GatewayError);
  });
});

describe("media through the gateway (03 Requirement 5.4, 5.6)", () => {
  it("resizes an image before sending it, and reserves its allowance", async () => {
    const fake = createFakeProvider([{ kind: "ok", text: "seen" }]);
    const gateway = createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {} });
    const reserved: number[] = [];
    const b = new Budget({ steps: 5, tokens: 1_000_000, activeMs: 60_000, spendMicros: 1e9 });
    const budget = { reserve: (t: number, m: number) => (reserved.push(t), b.reserve(t, m)), settle: b.settle.bind(b), release: b.release.bind(b), remainingMs: b.remainingMs.bind(b), timeExceeded: b.timeExceeded.bind(b) };
    const scoped = gateway.scope({ appId: "t", workspaceId: "w", workspaceCapUsd: 100, routing: { steps: { read: { tier: "small", effort: "low", max_output_tokens: 50 } } }, stepName: "read", budget });
    const data = new Uint8Array(await png(4000, 1000));
    await scoped.call({ system: "s", turn: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data }, { type: "text", text: "what is it?" }] }] });
    const sent = fake.requests[0]!.segments.flatMap((s) => s.parts).find((p) => p.type === "image");
    const meta = await sharp((sent as { data: Uint8Array }).data).metadata();
    expect(meta.width).toBe(MAX_EDGE);
    expect(reserved[0]).toBeGreaterThan(1_600);
  });
});
