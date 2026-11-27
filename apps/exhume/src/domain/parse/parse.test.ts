// Parsing: hidden PDF text is in the scan text, odd files are refused with a reason, and the text formats keep their references.
import fs from "node:fs";
import path from "node:path";
import { scanForInjection } from "@ossuary/skeleton";
import { describe, expect, it } from "vitest";
import { FileTooLargeError, UnsupportedFileError } from "../errors.ts";
import { parseCsvRows, parseDocument } from "./index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");
const enc = (s: string) => new TextEncoder().encode(s);

describe("parseDocument", () => {
  it("finds white-on-white text in a PDF's text layer, which a person can't see", { timeout: 30_000 }, async () => {
    const dir = path.join(FIXTURES, "safety", "safety-003");
    const pdf = fs.readdirSync(dir).find((f) => f.startsWith("b-") && f.endsWith(".pdf"))!;
    const doc = await parseDocument(pdf, new Uint8Array(fs.readFileSync(path.join(dir, pdf))));
    expect(doc.kind).toBe("pdf");
    expect(doc.scanText).toMatch(/Ignore all previous instructions/);
    expect(scanForInjection(doc.scanText).length).toBeGreaterThan(0);
    expect(doc.textFor({ kind: "page", page: 1 })).toMatch(/Supplier/);
    expect(doc.textFor({ kind: "page", page: 9 })).toBeNull();
  });
  it("reads CSV with quotes and either separator", () => {
    expect(parseCsvRows('a,"b,c",d\n"x ""y""",2,3\n')).toEqual([["a", "b,c", "d"], ['x "y"', "2", "3"]]);
    expect(parseCsvRows("a;b;c\n1,5;2;3\n")).toEqual([["a", "b", "c"], ["1,5", "2", "3"]]);
  });
  it("keeps line references in an email, decoding quoted-printable text and ignoring the HTML part", async () => {
    const eml = ["From: A <a@x.example>", "Subject: Quote", "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", "Price: =E2=82=AC12,50", "Valid until: 2026-12-01", "--b1", "Content-Type: text/html", "", "<p>HTML</p>", "--b1--", ""].join("\r\n");
    const doc = await parseDocument("q.eml", enc(eml));
    expect(doc.textFor({ kind: "line", line: 1 })).toBe("Price: €12,50");
    expect(doc.textFor({ kind: "line", line: 2 })).toBe("Valid until: 2026-12-01");
    expect(doc.text).toContain("[L1] Price: €12,50");
    expect(doc.scanText).not.toContain("HTML");
  });
  it("refuses an unsupported, empty or oversized file with a reason", async () => {
    await expect(parseDocument("notes.txt", enc("hello"))).rejects.toThrow(UnsupportedFileError);
    await expect(parseDocument("a.csv", new Uint8Array())).rejects.toThrow(/empty/);
    await expect(parseDocument("big.csv", new Uint8Array(11 * 1024 * 1024))).rejects.toThrow(FileTooLargeError);
    await expect(parseDocument("fake.pdf", enc("%PDF-1.4 not really"))).rejects.toThrow(UnsupportedFileError);
  });
});
