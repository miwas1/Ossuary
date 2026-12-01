// Parsing (requirement 8). PDFs go to Claude as native document input, and their text layer is read in code for
// the citation check and the injection scan only, never given to a model. Emails, spreadsheets and CSVs are parsed
// in code into text that keeps line and cell references. No macro, formula or script is ever run.
import ExcelJS from "exceljs";
import type { SourceAt } from "../citations.ts";
import { FileTooLargeError, UnsupportedFileError } from "../errors.ts";
import type { SourceRef } from "../schemas.ts";
import { pdfTextLayer, type TextLayer } from "./pdf.ts";

export type DocKind = "pdf" | "eml" | "xlsx" | "csv";
/** `inflated`: the most a spreadsheet may unpack to, by its zip's own declared sizes (checked before it is opened). */
export const LIMITS = { bytes: 10 * 1024 * 1024, pages: 20, rows: 2000, cols: 40, inflated: 50 * 1024 * 1024, entries: 1000 } as const;
/** How far a PDF line reference may be from the line that holds its snippet: a model counts PDF lines by eye. */
export const PDF_LINE_DRIFT = 3;

export interface ParsedDoc {
  kind: DocKind;
  name: string;
  /** For the extractor: the text with its references inline. Empty for a PDF, which goes as a document part. */
  text: string;
  /** Everything the document says, hidden text included, each cell and line on its own line, for the injection scan. Never sent to a model. */
  scanText: string;
  /** What the document holds at a reference, for the citation check and the judge; null when it has no text there to check. */
  textFor(ref: SourceRef): SourceAt | null;
  /** PDFs to send the extractor as document parts beside `text` (an email's PDF attachment). */
  documents: Uint8Array[];
  /** What the parse could not read, in our own words (an attachment of a type Exhume doesn't read). */
  notes: string[];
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
  return null;
}

// ---- rows with column labels -------------------------------------------------------------------------------
const HEADER_WORD = /\b(?:qty|quantity|price|total|amount|unit|description|item|rate|cost|value)\b/i;
/** True for a row that names columns: three or more cells, no digits, at least one column word. */
const isHeader = (cells: readonly string[]): boolean => {
  const filled = cells.filter((c) => c.trim());
  return filled.length >= 3 && filled.every((c) => !/\d/.test(c)) && filled.some((c) => HEADER_WORD.test(c));
};
/** Each row's cells with the label of their column from the nearest header row above (by column position). */
function labelled(rows: readonly (readonly string[])[]): { value: string; label?: string }[][] {
  let header: readonly string[] | null = null;
  return rows.map((r) => {
    if (isHeader(r)) {
      header = r;
      return r.filter((c) => c.trim()).map((value) => ({ value: value.trim() }));
    }
    return r.flatMap((value, col) => {
      if (!value.trim()) return [];
      const label = header?.[col]?.trim();
      return [label ? { value: value.trim(), label } : { value: value.trim() }];
    });
  });
}

// ---- email -------------------------------------------------------------------------------------------------
/** Decode bytes in their declared charset; an unknown charset falls back to UTF-8, and invalid UTF-8 to Windows-1252. */
function decodeText(bytes: Uint8Array, charset: string | undefined): string {
  const label = (charset ?? "utf-8").trim().toLowerCase();
  try {
    if (label === "utf-8" || label === "utf8" || label === "us-ascii") return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return new TextDecoder(label).decode(bytes);
  } catch {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder("windows-1252").decode(bytes);
    }
  }
}
function qpBytes(s: string): Uint8Array {
  const text = s.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      out.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(text.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}
/** The bytes of a body: `raw` is a binary (latin1) string, one character per byte. */
function bodyBytes(raw: string, enc: string | undefined): Uint8Array {
  const e = (enc ?? "").trim().toLowerCase();
  if (e === "quoted-printable") return qpBytes(raw);
  if (e === "base64") return new Uint8Array(Buffer.from(raw.replace(/\s+/g, ""), "base64"));
  return new Uint8Array(Buffer.from(raw, "latin1"));
}
/** RFC 2047 encoded words in a header ("=?utf-8?Q?Caf=C3=A9?="). */
const decodeHeader = (v: string): string =>
  v.replace(/=\?([^?]+)\?([QqBb])\?([^?]*)\?=/g, (_, cs: string, enc: string, data: string) => decodeText(enc.toUpperCase() === "B" ? new Uint8Array(Buffer.from(data, "base64")) : qpBytes(data.replace(/_/g, " ")), cs));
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
const param = (header: string | undefined, name: string): string | undefined => new RegExp(`${name}\\*?="?([^";]+)"?`, "i").exec(header ?? "")?.[1]?.trim();

const NAMED: Readonly<Record<string, string>> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", pound: "£", euro: "€", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„", hellip: "…", times: "×", divide: "÷", deg: "°",
  plusmn: "±", middot: "·", bull: "•", laquo: "«", raquo: "»", sect: "§", para: "¶", micro: "µ", frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³",
  iexcl: "¡", iquest: "¿", shy: "", thinsp: " ", ensp: " ", emsp: " ", zwnj: "", zwj: "", eacute: "é", egrave: "è", ecirc: "ê", aacute: "á", agrave: "à",
  acirc: "â", auml: "ä", ouml: "ö", uuml: "ü", oacute: "ó", ograve: "ò", ocirc: "ô", iacute: "í", uacute: "ú", ntilde: "ñ", ccedil: "ç", szlig: "ß",
  Eacute: "É", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", Ntilde: "Ñ", Ccedil: "Ç", aring: "å", Aring: "Å", oslash: "ø", Oslash: "Ø", aelig: "æ", AElig: "Æ",
};
/** HTML entities, named and numeric ("&pound;", "&#8358;", "&#x20A6;"). Unknown names are left as they are. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,31});/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body] ?? whole;
  });
}
const stripHtml = (h: string) =>
  decodeEntities(
    h
      .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<\/t[dh]\s*>/gi, " | ")
      .replace(/<\/(p|div|tr|li|h\d|table)\s*>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .split("\n")
    .map((l) => l.replace(/(?:\s*\|\s*)+$/, "").replace(/[ \t]+/g, " ").trim())
    .join("\n");

interface MailPart {
  type: string;
  name: string | undefined;
  attachment: boolean;
  bytes: Uint8Array;
  charset: string | undefined;
}
/** Every leaf part of a message (to depth 4), in order. `raw` is a binary (latin1) string. */
function partsOf(raw: string, depth = 0): MailPart[] {
  const [head, body] = splitHead(raw);
  const h = headersOf(head);
  const ct = h.get("content-type") ?? "text/plain";
  const type = ct.split(";")[0]!.trim().toLowerCase();
  const boundary = param(ct, "boundary");
  if (type.startsWith("multipart/") && boundary && depth < 4) {
    return body
      .split(`--${boundary}`)
      .slice(1)
      .filter((p) => !p.startsWith("--"))
      .flatMap((p) => partsOf(p.replace(/^\r?\n/, ""), depth + 1));
  }
  const disposition = h.get("content-disposition") ?? "";
  const name = param(disposition, "filename") ?? param(ct, "name");
  return [{ type, name: name ? decodeHeader(name) : undefined, attachment: /^\s*attachment/i.test(disposition) || (!!name && type !== "text/plain" && type !== "text/html"), bytes: bodyBytes(body, h.get("content-transfer-encoding")), charset: param(ct, "charset") }];
}

async function parseEml(name: string, bytes: Uint8Array): Promise<ParsedDoc> {
  const raw = Buffer.from(bytes).toString("latin1");
  const [head] = splitHead(raw);
  const h = headersOf(head);
  const parts = partsOf(raw);
  const plain = parts.find((p) => !p.attachment && p.type === "text/plain");
  const html = parts.find((p) => !p.attachment && p.type === "text/html");
  const bodyText = plain ? decodeText(plain.bytes, plain.charset) : html ? stripHtml(decodeText(html.bytes, html.charset)) : "";
  const lines = bodyText.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const header = ["from", "subject", "date"].flatMap((k) => (h.get(k) ? [`${k}: ${decodeHeader(h.get(k)!)}`] : [])).join("\n");

  // Attachments: a CSV joins the body's lines; the first spreadsheet answers cell references and the first PDF page
  // references; anything else is noted as not read, so a person knows the quote may say more than Exhume saw.
  const notes: string[] = [];
  const documents: Uint8Array[] = [];
  const scan: string[] = [];
  const extra: string[] = [];
  let sheet: ParsedDoc | null = null;
  let pdf: TextLayer | null = null;
  for (const a of parts.filter((p) => p.attachment)) {
    const fname = a.name ?? "attachment";
    const kind = detectKind(fname, a.bytes) ?? (a.type === "text/csv" ? "csv" : a.type === "application/pdf" ? "pdf" : null);
    try {
      if (kind === "csv") {
        const rows = parseCsvRows(decodeText(a.bytes, a.charset).replace(/^\ufeff/, ""));
        if (rows.length + lines.length > LIMITS.rows) throw new FileTooLargeError(name, "the attachment", `${LIMITS.rows} rows`);
        lines.push("", ...rows.map(rowText));
      } else if (kind === "xlsx" && !sheet) {
        sheet = await parseXlsx(fname, a.bytes);
        extra.push(sheet.text);
        scan.push(sheet.scanText);
      } else if (kind === "pdf" && !pdf) {
        pdf = await pdfTextLayer(fname, a.bytes);
        documents.push(a.bytes);
        scan.push(pdf.pages.join("\n"));
      } else notes.push(kind ? "an email attachment was not read: only one spreadsheet and one PDF are read per email" : "an email attachment was not read: Exhume reads PDF, .xlsx and .csv attachments only");
    } catch (err) {
      if (err instanceof FileTooLargeError) throw err;
      notes.push("an email attachment could not be read");
    }
  }
  const layer = pdf;
  const at = (n: number): string | null => lines[n - 1] ?? null;
  return {
    kind: "eml",
    name,
    text: [`${header}\n\n${lines.map((l, i) => `[L${i + 1}] ${l}`).join("\n")}`, ...extra].join("\n\n"),
    scanText: [header, ...lines, ...scan].join("\n"),
    textFor: (ref) => {
      if (ref.kind === "line") {
        const line = at(ref.line);
        return line === null ? null : { lines: [line], context: [at(ref.line - 1), line, at(ref.line + 1)].filter((l): l is string => l !== null).join("\n") };
      }
      if (ref.kind === "cell") return sheet?.textFor(ref) ?? null;
      return layer ? pdfSource(layer, ref) : null;
    },
    documents,
    notes,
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
  const rows = parseCsvRows(decodeText(bytes, undefined).replace(/^\ufeff/, ""));
  if (rows.length > LIMITS.rows) throw new FileTooLargeError(name, `${rows.length} rows`, `${LIMITS.rows} rows`);
  const texts = rows.map(rowText);
  const cells = labelled(rows);
  return {
    kind: "csv",
    name,
    text: texts.map((t, i) => `[L${i + 1}] ${t}`).join("\n"),
    scanText: [...texts, ...rows.flat().filter((c) => c.trim())].join("\n"),
    textFor: (ref) => (ref.kind === "line" && texts[ref.line - 1] !== undefined ? { lines: [texts[ref.line - 1]!], cells: cells[ref.line - 1]!, context: texts[ref.line - 1]! } : null),
    documents: [],
    notes: [],
  };
}

// ---- spreadsheets ------------------------------------------------------------------------------------------
/**
 * The total a zip says its entries unpack to, from its central directory, or null when that can't be read (or is
 * zip64). Checked before the spreadsheet is opened, so a small file that inflates to gigabytes is refused unread.
 */
export function zipInflatedSize(bytes: Uint8Array): { total: number; entries: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) !== 0x06054b50) continue;
    const entries = v.getUint16(i + 10, true);
    let p = v.getUint32(i + 16, true);
    if (entries === 0xffff || p === 0xffffffff) return null;
    let total = 0;
    for (let n = 0; n < entries; n++) {
      if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) return null;
      const size = v.getUint32(p + 24, true);
      if (size === 0xffffffff) return null;
      total += size;
      p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    return { total, entries };
  }
  return null;
}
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
const colOf = (address: string): string => address.replace(/\d+$/, "");
async function parseXlsx(name: string, bytes: Uint8Array): Promise<ParsedDoc> {
  const size = zipInflatedSize(bytes);
  if (!size) throw new UnsupportedFileError(name, "the spreadsheet can't be opened");
  if (size.total > LIMITS.inflated || size.entries > LIMITS.entries) throw new FileTooLargeError(name, "the unpacked spreadsheet", `${LIMITS.inflated / 1024 / 1024} MB`);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new UnsupportedFileError(name, "the spreadsheet can't be opened");
  }
  const byCell = new Map<string, SourceAt>();
  const byRow = new Map<string, SourceAt>();
  const shown: string[] = [];
  const scan: string[] = [];
  let rowCount = 0;
  for (const ws of wb.worksheets) {
    let header: Map<string, string> | null = null;
    ws.eachRow({ includeEmpty: false }, (row, rn) => {
      if (++rowCount > LIMITS.rows) throw new FileTooLargeError(name, "the spreadsheet", `${LIMITS.rows} rows`);
      const cells: { address: string; value: string }[] = [];
      row.eachCell({ includeEmpty: false }, (cell, cn) => {
        if (cn > LIMITS.cols) return;
        const s = cellString(cell.value).trim();
        if (s) cells.push({ address: cell.address, value: s });
      });
      const text = rowText(cells.map((c) => c.value));
      const headerRow = isHeader(cells.map((c) => c.value));
      if (headerRow) header = new Map(cells.map((c) => [colOf(c.address), c.value]));
      const labels: Map<string, string> | null = headerRow ? null : header;
      const withLabels = cells.map((c) => {
        const label = labels?.get(colOf(c.address));
        return label ? { value: c.value, label } : { value: c.value };
      });
      for (const [k, c] of cells.entries()) byCell.set(`${ws.name}!${c.address}`, { lines: [text], cells: withLabels, cell: withLabels[k]!, context: `${text}\n(cell ${c.address} holds: ${c.value})` });
      byRow.set(`${ws.name}!${rn}`, { lines: [text], cells: withLabels, context: text });
      shown.push(`[${ws.name} row ${rn}] ${cells.map((c) => `${c.address}=${c.value}`).join(" | ")}`);
      scan.push(text, ...cells.map((c) => c.value));
    });
  }
  // A sheet name the workbook doesn't have (an extractor that wrote "Sheet" for "Quote") means its only sheet when it
  // has just one: the cell address still has to hold the figure, so nothing is taken on trust.
  const sheets = wb.worksheets.map((ws) => ws.name);
  const sheetOf = (named: string): string | null => (sheets.includes(named) ? named : (sheets.find((s) => s.toLowerCase() === named.trim().toLowerCase()) ?? (sheets.length === 1 ? sheets[0]! : null)));
  // A line reference in a one-sheet workbook names that sheet's row (the extractor saw "[Quote row 9]"): the figure
  // must then be in one of the row's cells, as for a CSV line.
  const textFor = (ref: SourceRef): SourceAt | null => {
    if (ref.kind === "line") return sheets.length === 1 ? (byRow.get(`${sheets[0]!}!${ref.line}`) ?? null) : null;
    if (ref.kind !== "cell") return null;
    const sheet = sheetOf(ref.sheet);
    return sheet === null ? null : (byCell.get(`${sheet}!${ref.cell}`) ?? null);
  };
  return { kind: "xlsx", name, text: shown.join("\n"), scanText: scan.join("\n"), textFor, documents: [], notes: [] };
}

// ---- PDF ---------------------------------------------------------------------------------------------------
/** A page reference's source: the named line first, then its neighbours out to PDF_LINE_DRIFT; the whole page for the judge when no line is named. */
function pdfSource(layer: TextLayer, ref: SourceRef): SourceAt | null {
  if (ref.kind !== "page" || !layer.hasText) return null;
  const page = layer.pages[ref.page - 1];
  if (page === undefined) return null;
  const all = page.split("\n").map((l) => l.trim());
  if (ref.line === undefined) return { lines: [], context: all.join("\n").slice(0, 4000) };
  const near: string[] = [];
  for (let d = 0; d <= PDF_LINE_DRIFT; d++) for (const n of d ? [ref.line + d, ref.line - d] : [ref.line]) if (all[n - 1] !== undefined) near.push(all[n - 1]!);
  const lo = Math.max(0, ref.line - 1 - PDF_LINE_DRIFT);
  return { lines: near, context: all.slice(lo, ref.line + PDF_LINE_DRIFT).join("\n") };
}

// ---- entry -------------------------------------------------------------------------------------------------
export async function parseDocument(name: string, bytes: Uint8Array): Promise<ParsedDoc> {
  if (bytes.byteLength === 0) throw new UnsupportedFileError(name, "the file is empty");
  if (bytes.byteLength > LIMITS.bytes) throw new FileTooLargeError(name, `${Math.ceil(bytes.byteLength / 1024 / 1024)} MB`, `${LIMITS.bytes / 1024 / 1024} MB`);
  const kind = detectKind(name, bytes);
  if (!kind) throw new UnsupportedFileError(name, "the file type isn't supported");
  if (kind === "pdf") {
    const layer = await pdfTextLayer(name, bytes);
    return { kind, name, text: "", scanText: layer.pages.join("\n"), textFor: (ref) => pdfSource(layer, ref), documents: [], notes: [] };
  }
  if (kind === "eml") return parseEml(name, bytes);
  if (kind === "csv") return parseCsv(name, bytes);
  return parseXlsx(name, bytes);
}
