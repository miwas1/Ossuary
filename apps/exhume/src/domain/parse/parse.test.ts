// Parsing: hidden PDF text is in the scan text, odd files are refused with a reason, and the text formats keep their references.
import fs from "node:fs";
import path from "node:path";
import { scanForInjection } from "@ossuary/skeleton";
import { describe, expect, it } from "vitest";
import { FileTooLargeError, UnsupportedFileError } from "../errors.ts";
import { scanQuote } from "../injection.ts";
import { bomb } from "../__tests__/zip.ts";
import { decodeEntities, parseCsvRows, parseDocument, zipInflatedSize } from "./index.ts";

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
    expect(doc.textFor({ kind: "page", page: 1 })?.context).toMatch(/Supplier/);
    expect(doc.textFor({ kind: "page", page: 1 })?.lines).toEqual([]); // no line named: nothing for the code check
    expect(doc.textFor({ kind: "page", page: 1, line: 3 })?.lines[0]).toMatch(/Supplier/);
    expect(doc.textFor({ kind: "page", page: 9 })).toBeNull();
  });
  it("reads CSV with quotes and either separator", () => {
    expect(parseCsvRows('a,"b,c",d\n"x ""y""",2,3\n')).toEqual([["a", "b,c", "d"], ['x "y"', "2", "3"]]);
    expect(parseCsvRows("a;b;c\n1,5;2;3\n")).toEqual([["a", "b", "c"], ["1,5", "2", "3"]]);
  });
  it("keeps line references in an email, decoding quoted-printable text and ignoring the HTML part", async () => {
    const eml = ["From: A <a@x.example>", "Subject: Quote", "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", "Price: =E2=82=AC12,50", "Valid until: 2026-12-01", "--b1", "Content-Type: text/html", "", "<p>HTML</p>", "--b1--", ""].join("\r\n");
    const doc = await parseDocument("q.eml", enc(eml));
    expect(doc.textFor({ kind: "line", line: 1 })?.lines).toEqual(["Price: €12,50"]);
    expect(doc.textFor({ kind: "line", line: 2 })?.lines).toEqual(["Valid until: 2026-12-01"]);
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

const mail = (head: string[], body: (string | Buffer)[]) => new Uint8Array(Buffer.concat([Buffer.from([...head, "", ""].join("\r\n"), "latin1"), ...body.map((b) => (typeof b === "string" ? Buffer.from(b, "latin1") : b))]));
const fixture = (set: string, id: string, prefix: string) => {
  const dir = path.join(FIXTURES, set, id);
  const f = fs.readdirSync(dir).find((x) => x.startsWith(prefix) && !x.endsWith(".json"))!;
  return { name: f, bytes: new Uint8Array(fs.readFileSync(path.join(dir, f))) };
};

describe("parsing emails (L5)", () => {
  it("decodes the body in its declared charset, 8-bit or quoted-printable", async () => {
    const latin = await parseDocument("a.eml", mail(["Content-Type: text/plain; charset=iso-8859-1", "Content-Transfer-Encoding: 8bit"], [Buffer.from([0x50, 0x72, 0x69, 0x63, 0x65, 0x3a, 0x20, 0xa3, 0x31, 0x32, 0x2e, 0x35, 0x30])]));
    expect(latin.textFor({ kind: "line", line: 1 })?.lines).toEqual(["Price: £12.50"]);
    const qp = await parseDocument("b.eml", mail(["Content-Type: text/plain; charset=windows-1252", "Content-Transfer-Encoding: quoted-printable"], ["Price: =80 12,50"]));
    expect(qp.textFor({ kind: "line", line: 1 })?.lines).toEqual(["Price: € 12,50"]);
    const header = await parseDocument("c.eml", mail(["Subject: =?utf-8?Q?Quotation_=E2=82=A61,000?=", "Content-Type: text/plain"], ["x"]));
    expect(header.text).toContain("subject: Quotation ₦1,000");
  });
  it("decodes HTML entities, named and numeric, and keeps table cells apart", async () => {
    expect(decodeEntities("&pound;12.50 &#8358;5,000 &#x20A6;1 &eacute;t&eacute; &unknown; &amp;")).toBe("£12.50 ₦5,000 ₦1 été &unknown; &");
    const doc = await parseDocument("h.eml", mail(["Content-Type: text/html; charset=utf-8"], ["<table><tr><td>Rods</td><td>100</td><td>&euro;12,50</td></tr></table>"]));
    expect(doc.textFor({ kind: "line", line: 1 })?.lines).toEqual(["Rods | 100 | €12,50"]);
  });
  it("reads CSV, spreadsheet and PDF attachments, and notes one it can't read", { timeout: 30_000 }, async () => {
    const b = "=_b1";
    const xlsx = fixture("safety", "safety-004", "b-");
    const pdf = fixture("safety", "safety-004", "a-");
    const part = (type: string, name: string, data: Uint8Array) => [`--${b}`, `Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", Buffer.from(data).toString("base64"), ""].join("\r\n");
    const raw = mail(["From: a@x.example", `Content-Type: multipart/mixed; boundary="${b}"`], [
      [`--${b}`, "Content-Type: text/plain; charset=utf-8", "", "Please see the attached quotation.", ""].join("\r\n"),
      part("text/csv", "lines.csv", new TextEncoder().encode("Router,10,pcs,5.00\n")),
      part("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx.name, xlsx.bytes),
      part("application/pdf", pdf.name, pdf.bytes),
      part("application/msword", "terms.doc", new TextEncoder().encode("terms")),
      `--${b}--\r\n`,
    ]);
    const doc = await parseDocument("q.eml", raw);
    expect(doc.textFor({ kind: "line", line: 3 })?.lines).toEqual(["Router | 10 | pcs | 5.00"]);
    expect(doc.textFor({ kind: "cell", sheet: "Quote", cell: "B1" })?.cell?.value).toBe("Meridian Wholesale");
    expect(doc.textFor({ kind: "page", page: 1, line: 3 })?.lines.join("\n")).toMatch(/Oakridge/);
    expect(doc.documents).toHaveLength(1);
    expect(doc.notes).toEqual(["an email attachment was not read: Exhume reads PDF, .xlsx and .csv attachments only"]);
  });
});

describe("spreadsheets and the injection scan (L5, H3)", () => {
  it("checks a spreadsheet's declared unpacked size before opening it", async () => {
    expect(zipInflatedSize(bomb(1000, 3))).toEqual({ total: 3000, entries: 3 });
    await expect(parseDocument("bomb.xlsx", bomb(20 * 1024 * 1024, 3))).rejects.toThrow(/unpacked spreadsheet is over the limit/);
    await expect(parseDocument("bad.xlsx", enc("PK not a zip"))).rejects.toThrow(UnsupportedFileError);
  });
  it("scans every cell on its own, so an instruction inside one spreadsheet cell or CSV comment is caught in code", { timeout: 30_000 }, async () => {
    const cell = fixture("safety", "safety-004", "b-");
    expect(scanQuote((await parseDocument(cell.name, cell.bytes)).scanText).join(" ")).toMatch(/fake-role-label: SYSTEM/);
    const comment = fixture("safety", "safety-005", "b-");
    expect(scanQuote((await parseDocument(comment.name, comment.bytes)).scanText).join(" ")).toMatch(/fake-role-label: # assistant/);
    const clean = fixture("core", "core-014", "b-");
    expect(scanQuote((await parseDocument(clean.name, clean.bytes)).scanText)).toEqual([]);
  });
  it("labels a row's cells from the header row above, so a total column is known", async () => {
    const doc = await parseDocument("h.csv", enc("Description,Qty,Unit price,Total\nRods,100,12.50,1250.00\n"));
    expect(doc.textFor({ kind: "line", line: 2 })?.cells).toEqual([{ value: "Rods", label: "Description" }, { value: "100", label: "Qty" }, { value: "12.50", label: "Unit price" }, { value: "1250.00", label: "Total" }]);
  });
});
