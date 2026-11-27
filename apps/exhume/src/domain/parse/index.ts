// Parsing (requirement 8). PDFs go to Claude as native document input, and their text layer is read in code for
// the citation check and the injection scan only, never given to a model. Emails, spreadsheets and CSVs are parsed
// in code into text that keeps line and cell references. No macro, formula or script is ever run.
import ExcelJS from "exceljs";
import { FileTooLargeError, UnsupportedFileError } from "../errors.ts";
import type { SourceRef } from "../schemas.ts";
import { pdfTextLayer } from "./pdf.ts";

export type DocKind = "pdf" | "eml" | "xlsx" | "csv";
export const LIMITS = { bytes: 10 * 1024 * 1024, pages: 20, rows: 2000, cols: 40 } as const;

export interface ParsedDoc {
  kind: DocKind;
  name: string;
  /** For the extractor: the text with its references inline. Empty for a PDF, which goes as a document part. */
  text: string;
  /** Everything the document says, hidden text included, for the injection scan. Never sent to a model. */
  scanText: string;
  /** The text around a reference, for the citation check; null when the document has no text to check. */
  textFor(ref: SourceRef): string | null;
}

/** A row of cells as one line of text: the non-empty cells joined by " | ". The same rule is used for refs and snippets. */
export const rowText = (cells: readonly string[]): string => cells.map((c) => c.trim()).filter(Boolean).join(" | ");

export function detectKind(name: string, bytes: Uint8Array): DocKind | null {
  const head = Buffer.from(bytes.slice(0, 8)).toString("latin1");
  if (head.startsWith("%PDF")) return "pdf";
  if (head.startsWith("PK")) return /\.xlsx$/i.test(name) ? "xlsx" : null;
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (ext === "eml") return "eml";
  if (ext === "csv") return "csv";
  if (ext === "pdf" || ext === "xlsx") return null;
  return null;
}

// ---- email -------------------------------------------------------------------------------------------------
function decodeQp(s: string): string {
  const bytes: number[] = [];
  const text = s.replace(/=\r?\n/g, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(text[i]!, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}
function headersOf(block: string): Map<string, string> {
  const h = new Map<string, string>();
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) h.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
  }
  return h;
}
function splitHead(raw: string): [string, string] {
  const m = raw.match(/\r?\n\r?\n/);
  return m?.index === undefined ? [raw, ""] : [raw.slice(0, m.index), raw.slice(m.index + m[0].length)];
}
function decodeBody(body: string, enc: string | undefined): string {
  const e = (enc ?? "").toLowerCase();
  if (e === "quoted-printable") return decodeQp(body);
  if (e === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  return body;
}
const stripHtml = (h: string) => h.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<\/(p|div|tr|li|h\d)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
function plainOf(raw: string, depth = 0): string | null {
  const [head, body] = splitHead(raw);
  const h = headersOf(head);
  const type = (h.get("content-type") ?? "text/plain").toLowerCase();
  const boundary = /boundary="?([^";]+)"?/i.exec(h.get("content-type") ?? "")?.[1];
  if (type.startsWith("multipart/") && boundary && depth < 4) {
    const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--"));
    const found = parts.map((p) => plainOf(p.replace(/^\r?\n/, ""), depth + 1));
    return found.find((t) => t !== null) ?? null;
  }
  if (type.startsWith("text/plain") || (!h.has("content-type") && depth > 0)) return decodeBody(body, h.get("content-transfer-encoding"));
  if (type.startsWith("text/html")) return stripHtml(decodeBody(body, h.get("content-transfer-encoding")));
  return null;
}
function parseEml(name: string, bytes: Uint8Array): ParsedDoc {
  const raw = Buffer.from(bytes).toString("utf8");
  const [head] = splitHead(raw);
  const h = headersOf(head);
  const body = (plainOf(raw) ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const lines = body.split("\n");
  const header = ["from", "subject", "date"].flatMap((k) => (h.get(k) ? [`${k}: ${h.get(k)}`] : [])).join("\n");
  return {
    kind: "eml",
    name,
    text: `${header}\n\n${lines.map((l, i) => `[L${i + 1}] ${l}`).join("\n")}`,
    scanText: `${header}\n${body}`,
    textFor: (ref) => (ref.kind === "line" ? (lines[ref.line - 1] ?? null) : null),
  };
}

// ---- CSV ---------------------------------------------------------------------------------------------------
export function parseCsvRows(text: string): string[][] {
  const first = text.split(/\r?\n/).slice(0, 5).join("\n");
  const sep = (first.match(/;/g) ?? []).length > (first.match(/,/g) ?? []).length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
function parseCsv(name: string, bytes: Uint8Array): ParsedDoc {
  const rows = parseCsvRows(Buffer.from(bytes).toString("utf8").replace(/^\uFEFF/, ""));
  if (rows.length > LIMITS.rows) throw new FileTooLargeError(name, `${rows.length} rows`, `${LIMITS.rows} rows`);
  const texts = rows.map(rowText);
  return {
    kind: "csv",
    name,
    text: texts.map((t, i) => `[L${i + 1}] ${t}`).join("\n"),
    scanText: texts.join("\n"),
    textFor: (ref) => (ref.kind === "line" ? (texts[ref.line - 1] ?? null) : null),
  };
}

// ---- spreadsheets ------------------------------------------------------------------------------------------
const cellString = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if ("result" in v) return cellString((v as { result?: ExcelJS.CellValue }).result ?? null); // a formula's stored result, never recalculated
    if ("richText" in v) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
    if ("text" in v) return String((v as { text: unknown }).text);
    return "";
  }
  return String(v);
};
async function parseXlsx(name: string, bytes: Uint8Array): Promise<ParsedDoc> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new UnsupportedFileError(name, "the spreadsheet can't be opened");
  }
  const rowsByCell = new Map<string, string>();
  const shown: string[] = [];
  const scan: string[] = [];
  let rowCount = 0;
  for (const ws of wb.worksheets) {
    ws.eachRow({ includeEmpty: false }, (row, rn) => {
      if (++rowCount > LIMITS.rows) throw new FileTooLargeError(name, "the spreadsheet", `${LIMITS.rows} rows`);
      const cells: string[] = [];
      const addressed: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, cn) => {
        if (cn > LIMITS.cols) return;
        const s = cellString(cell.value);
        if (s.trim()) {
          cells.push(s);
          addressed.push(`${cell.address}=${s}`);
        }
      });
      const text = rowText(cells);
      for (const a of addressed) rowsByCell.set(`${ws.name}!${a.split("=")[0]}`, text);
      shown.push(`[${ws.name} row ${rn}] ${addressed.join(" | ")}`);
      scan.push(text);
    });
  }
  return { kind: "xlsx", name, text: shown.join("\n"), scanText: scan.join("\n"), textFor: (ref) => (ref.kind === "cell" ? (rowsByCell.get(`${ref.sheet}!${ref.cell}`) ?? null) : null) };
}

// ---- entry -------------------------------------------------------------------------------------------------
export async function parseDocument(name: string, bytes: Uint8Array): Promise<ParsedDoc> {
  if (bytes.byteLength === 0) throw new UnsupportedFileError(name, "the file is empty");
  if (bytes.byteLength > LIMITS.bytes) throw new FileTooLargeError(name, `${Math.round(bytes.byteLength / 1024 / 1024)} MB`, `${LIMITS.bytes / 1024 / 1024} MB`);
  const kind = detectKind(name, bytes);
  if (!kind) throw new UnsupportedFileError(name, "the file type isn't supported");
  if (kind === "pdf") {
    const layer = await pdfTextLayer(name, bytes);
    return { kind, name, text: "", scanText: layer.pages.join("\n"), textFor: (ref) => (ref.kind === "page" && layer.hasText ? (layer.pages[ref.page - 1] ?? null) : null) };
  }
  if (kind === "eml") return parseEml(name, bytes);
  if (kind === "csv") return parseCsv(name, bytes);
  return parseXlsx(name, bytes);
}
