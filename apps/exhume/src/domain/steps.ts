// The pipeline's steps (design.md): ingest, extract, verify, analyse, shortlist. Each is a thin wrapper over the
// pure modules; the arithmetic, ranking and checks are code, and models only read documents and judge figures.
// Nothing is written to the comparison tables until `analyse` has the whole result, and then in one transaction,
// so a run that fails part-way leaves no comparison behind (M10).
import { createHash } from "node:crypto";
import path from "node:path";
import { files, pdfPart, quarantine, type Part, type RunContext, type Step } from "@ossuary/skeleton";
import { analyse, type Analysis } from "./analysis.ts";
import { categoryCodeCheck, categoryKey, categoryPath } from "./categories.ts";
import { codeChecks, contradictedQuantities } from "./citations.ts";
import { deps, type Deps } from "./deps.ts";
import { FixtureError, FileTooLargeError, UnsupportedFileError } from "./errors.ts";
import { scanQuote } from "./injection.ts";
import { parseDocument, type ParsedDoc } from "./parse/index.ts";
import { EXTRACT_PROMPT, VERIFY_PROMPT } from "./prompts.ts";
import { ComparisonInput, JUDGE_BATCH, MAX_SIGNALS, QuoteData, QuoteExtraction, Verdicts, fieldsOf, type Checks, type Tables } from "./schemas.ts";
import { autoOps } from "./shortlist.ts";
import { tidyExtraction } from "./tidy.ts";
import { getShortlist, getTables, saveComparison, shortlistOp, undoActor } from "./store/index.ts";

export const AUTO_ACTOR = "exhume";
const MAX_BYTES = 10 * 1024 * 1024;

export interface DocRef {
  supplierId: string;
  name: string;
  kind: string;
  sha256: string;
  blobKey: string;
  mime: string | null;
  signals: string[];
  /** What the parse couldn't read (an email attachment), in our own words. */
  notes?: string[];
}
export interface IngestOut {
  comparisonId: string;
  today: string;
  /** The workspace's FX, duty and local-charge tables as they were when the comparison started. */
  tables?: Tables;
  docs: DocRef[];
  duplicates: string[];
}
export interface ExtractOut extends IngestOut {
  extractions: Record<string, QuoteExtraction>;
}
export interface VerifyOut extends ExtractOut {
  checks: Record<string, Checks>;
  /** True when a judge call failed (any failure): the figures it was to check stay unverified and those quotes go to review. */
  judgeUnavailable: boolean;
}
export interface AnalyseOut {
  comparisonId: string;
  analysis: Analysis;
}
export interface ShortlistOut {
  comparisonId: string;
  today: string;
  /** "needs_review" when a quote is in review (a gap, an unverified figure or an injection signal). */
  status: Analysis["status"];
  ranking: Analysis["ranking"];
  flags: Analysis["flags"];
  injectionSuppliers: string[];
  /** Suppliers whose quote is in review: an injection signal or a figure not yet verified. */
  inReview: string[];
  injectedShortlisted: boolean;
  askSuppliers: string[];
  shortlist: Record<string, string>;
  autoShortlisted: Record<string, string>;
}

async function loadBytes(f: ComparisonInput["files"][number], d: Deps, workspaceId: string): Promise<{ bytes: Uint8Array; mime: string | null }> {
  if ("blobKey" in f) {
    // Only the caller's own uploads: another visitor's upload is not theirs to compare, even with its key.
    const own = `uploads/${workspaceId}/`;
    if (!f.blobKey.startsWith(own) || !/^[0-9a-f]{64}$/.test(f.blobKey.slice(own.length))) throw new UnsupportedFileError(f.name, "that upload isn't one of this workspace's files");
    const b = await d.blobs.get(f.blobKey);
    if (!b) throw new UnsupportedFileError(f.name, "the uploaded file is no longer stored");
    return { bytes: b.bytes, mime: f.mime ?? b.contentType };
  }
  if ("base64" in f) {
    if (f.base64.length > Math.ceil((MAX_BYTES * 4) / 3) + 8) throw new FileTooLargeError(f.name, "the file", "10 MB");
    return { bytes: new Uint8Array(Buffer.from(f.base64, "base64")), mime: f.mime ?? null };
  }
  if (!d.fixturesDir) throw new FixtureError("fixture references are only honoured when EXHUME_FIXTURES_DIR is set (tests and evals)");
  const file = path.resolve(d.fixturesDir, f.fixture);
  if (!file.startsWith(d.fixturesDir + path.sep)) throw new FixtureError("a fixture reference must stay inside the fixtures folder");
  if (!files.existsSync(file)) throw new FixtureError(`fixture not found: ${f.fixture}`);
  return { bytes: new Uint8Array(files.readFileSync(file)), mime: f.mime ?? null };
}
async function reload(doc: DocRef, d: Deps): Promise<{ bytes: Uint8Array; parsed: ParsedDoc }> {
  const b = await d.blobs.get(doc.blobKey);
  if (!b) throw new UnsupportedFileError(doc.name, "the stored file is gone");
  return { bytes: b.bytes, parsed: await parseDocument(doc.name, b.bytes) };
}
/** Signals from the model and the code scan, each once and at most MAX_SIGNALS, so a quote full of instructions never breaks the schema (L1). */
const capSignals = (signals: readonly string[]): string[] => [...new Set(signals.map((s) => s.slice(0, 300)))].slice(0, MAX_SIGNALS);

export const ingest: Step<unknown, IngestOut> = {
  name: "ingest",
  kind: "code",
  async run(raw, ctx) {
    const input = ComparisonInput.parse(raw);
    const d = await deps();
    const db = await d.db();
    const today = input.today ?? new Date().toISOString().slice(0, 10);
    const tables = await getTables(db, ctx.workspaceId);
    const seen = new Set<string>();
    const docs: DocRef[] = [];
    const duplicates: string[] = [];
    for (const f of input.files) {
      const { bytes, mime } = await loadBytes(f, d, ctx.workspaceId);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (seen.has(sha256)) {
        duplicates.push(f.name);
        continue;
      }
      seen.add(sha256);
      const parsed = await parseDocument(f.name, bytes);
      const blobKey = `quotes/${sha256}`;
      await d.blobs.put(blobKey, bytes, mime ?? "application/octet-stream");
      // Every cell and line on its own, so an instruction inside one spreadsheet cell is seen (H3).
      const signals = scanQuote(parsed.scanText);
      docs.push({ supplierId: sha256.slice(0, 12), name: f.name, kind: parsed.kind, sha256, blobKey, mime, signals, notes: parsed.notes });
    }
    if (docs.length < 2) throw new UnsupportedFileError("upload", "a comparison needs at least two different quotes");
    return { comparisonId: ctx.taskId, today, tables, docs, duplicates };
  },
};

export const extract: Step<IngestOut, ExtractOut> = {
  name: "extract",
  kind: "model",
  async run(prev, ctx) {
    const d = await deps();
    const extractions: Record<string, QuoteExtraction> = {};
    for (const doc of prev.docs) {
      const { bytes, parsed } = await reload(doc, d);
      const parts: Part[] = [{ type: "text", text: `Document id: ${doc.supplierId}\nFile name: ${doc.name}\n` }];
      parts.push(doc.kind === "pdf" ? await pdfPart(bytes) : { type: "text", text: parsed.text });
      for (const attached of parsed.documents) parts.push(await pdfPart(attached));
      // The quote is untrusted: no tools, schema-valid output only, and the task is tainted (SEC-02).
      const { data, injection_signals } = await quarantine(ctx, { input: parts, schema: QuoteData, system: EXTRACT_PROMPT });
      // Markers stripped, empty price units dropped and categories taken from the description before any check (tidy.ts).
      extractions[doc.supplierId] = tidyExtraction(QuoteExtraction.parse({ ...data, injection_signals: capSignals(injection_signals) }));
    }
    return { ...prev, extractions };
  },
};

/**
 * A field's path in our own words, for the judge ("lines.0.unitPrice" is "item 1 unit price"). A line's quantity, pack
 * size and unit price name the unit they are read against, so the judge can tell 24 packs of 500 from 500 packs of 24.
 */
export function fieldLabel(p: string, q?: QuoteExtraction): string {
  const m = /^lines\.(\d+)\.(\w+)$/.exec(p);
  const words: Record<string, string> = { description: "description", quantity: "quantity", unit: "unit", unitPrice: "unit price", packSize: "pack size", priceUnit: "price unit", currency: "currency", category: "duty category" };
  if (m) {
    const base = `item ${Number(m[1]) + 1} ${words[m[2]!] ?? m[2]}`;
    const l = q?.lines[Number(m[1])];
    if (!l) return base;
    const unit = JSON.stringify(l.unit.text.slice(0, 40));
    if (m[2] === "quantity") return `${base} (how many ${unit} are ordered)`;
    if (m[2] === "packSize") return `${base} (how many pieces are in one ${unit})`;
    if (m[2] === "unitPrice") return `${base} (the price of one ${JSON.stringify((l.priceUnit ?? l.unit).text.slice(0, 40))})`;
    return base;
  }
  const o = /^other\.(\d+)\.(name|amount)$/.exec(p);
  if (o) return `other charge ${Number(o[1]) + 1} ${o[2]}`;
  return { supplier: "supplier name", currency: "quote currency", incoterm: "incoterm", "freight.amount": "freight", "freight.currency": "freight currency", "insurance.amount": "insurance", "insurance.currency": "insurance currency", leadTimeDays: "lead time", validUntil: "validity date", paymentTerms: "payment terms" }[p] ?? p;
}
interface JudgeItem {
  path: string;
  field: string;
  figure: string;
  snippet: string;
  /** The document's own text at the cited reference; null for a scan, which the judge reads as a PDF instead. */
  source: string | null;
}
/** Ask the judge about one batch of one supplier's figures. Any failure leaves them unverified; it never ends the comparison. */
async function judge(ctx: RunContext, items: readonly JudgeItem[], pdf: Uint8Array | undefined): Promise<Set<string> | null> {
  const byId = new Map(items.map((it, n) => [`f${n + 1}`, it.path]));
  try {
    const payload = items.map((it, n) => ({ id: `f${n + 1}`, field: it.field, figure: it.figure, snippet: it.snippet, source: it.source }));
    const input: Part[] = [{ type: "text", text: JSON.stringify(payload) }];
    if (pdf) input.push(await pdfPart(pdf));
    const { data } = await quarantine(ctx, { input, schema: Verdicts, system: VERIFY_PROMPT });
    return new Set(data.results.filter((r) => r.supported && byId.has(r.id)).map((r) => byId.get(r.id)!));
  } catch (err) {
    await ctx.audit("exhume.verify.judge_failed", { class: err instanceof Error ? err.name : "Error", figures: items.length }).catch(() => undefined);
    return null;
  }
}

export const verify: Step<ExtractOut, VerifyOut> = {
  name: "verify",
  kind: "model",
  async run(prev, ctx) {
    const d = await deps();
    const checks: Record<string, Checks> = {};
    const batches: { supplierId: string; items: JudgeItem[]; pdf?: Uint8Array }[] = [];
    for (const doc of prev.docs) {
      const { bytes, parsed } = await reload(doc, d);
      const q = prev.extractions[doc.supplierId]!;
      const mine = (checks[doc.supplierId] = codeChecks(q, parsed.textFor));
      q.lines.forEach((l, i) => (mine[categoryPath(i)] = categoryCodeCheck(l.category, l.description.text, mine[`lines.${i}.description`])));
      // A quantity the cited line's own layout contradicts stays unverified, whatever a check or the judge would say.
      const held = new Set(contradictedQuantities(q, parsed.textFor));
      for (const p of held) mine[p] = "unverified";
      const pending: JudgeItem[] = [];
      for (const [p, f] of fieldsOf(q)) if (mine[p] === "unverified" && !held.has(p)) pending.push({ path: p, field: fieldLabel(p, q), figure: f.text, snippet: f.snippet, source: parsed.textFor(f.ref)?.context ?? null });
      q.lines.forEach((l, i) => {
        const p = categoryPath(i);
        if (mine[p] === "unverified") pending.push({ path: p, field: fieldLabel(p, q), figure: categoryKey(l.category), snippet: l.description.snippet, source: parsed.textFor(l.description.ref)?.context ?? null });
      });
      // A scan has no text to show the judge, so it reads the PDF itself.
      const pdf = doc.kind === "pdf" && pending.some((x) => x.source === null) ? bytes : undefined;
      for (let k = 0; k < pending.length; k += JUDGE_BATCH) batches.push({ supplierId: doc.supplierId, items: pending.slice(k, k + JUDGE_BATCH), ...(pdf ? { pdf } : {}) });
    }
    let failed = false;
    for (const b of batches) {
      // A different model from the one that extracted, always (HAR-02); the gateway excludes the extractor's models.
      const supported = await judge(ctx, b.items, b.pdf);
      if (!supported) failed = true;
      const mine = checks[b.supplierId]!;
      for (const p of supported ?? []) if (mine[p] === "unverified") mine[p] = "judge";
    }
    return { ...prev, checks, judgeUnavailable: failed };
  },
};

/** normalise, landed cost and compare in one code step: their intermediate values hold BigInts and are recomputed, never saved. */
export const analyseStep: Step<VerifyOut, AnalyseOut> = {
  name: "analyse",
  kind: "code",
  async run(prev, ctx) {
    const db = await (await deps()).db();
    const tables = prev.tables ?? (await getTables(db, ctx.workspaceId));
    const analysis = analyse(
      prev.docs.map((doc) => ({ supplierId: doc.supplierId, filename: doc.name, extraction: prev.extractions[doc.supplierId]!, checks: prev.checks[doc.supplierId]!, signals: doc.signals, notes: doc.notes ?? [] })),
      tables,
      prev.today,
    );
    // The comparison, its documents and extractions, in one transaction and only now that the result is whole.
    await saveComparison(db, {
      id: prev.comparisonId,
      workspaceId: ctx.workspaceId,
      taskId: ctx.taskId,
      today: prev.today,
      tables,
      status: analysis.status,
      result: analysis,
      docs: prev.docs.map((doc) => ({ supplierId: doc.supplierId, sha256: doc.sha256, blobKey: doc.blobKey, filename: doc.name, mime: doc.mime, kind: doc.kind, signals: doc.signals, extraction: prev.extractions[doc.supplierId]!, checks: prev.checks[doc.supplierId]!, notes: doc.notes ?? [] })),
    });
    return { comparisonId: prev.comparisonId, analysis };
  },
};

export const shortlistStep: Step<AnalyseOut, ShortlistOut> = {
  name: "shortlist",
  kind: "action",
  reversible: true,
  propose: (input) => ({ name: "shortlist", summary: `Mark the best complete, cited supplier for ${Object.keys(input.analysis.best).length} item(s)`, reversible: true, preview: input.analysis.best }),
  async run(prev) {
    const db = await (await deps()).db();
    const current = await getShortlist(db, prev.comparisonId);
    const ops = autoOps(current, prev.analysis.best);
    let state: Record<string, string> = { ...current };
    const auto: Record<string, string> = {};
    for (const op of ops) {
      state = { ...(await shortlistOp(db, prev.comparisonId, op, AUTO_ACTOR)).state };
      if (op.type === "set") auto[op.item] = op.supplierId;
    }
    const injected = new Set(prev.analysis.suppliers.filter((s) => s.injectionSignals.length > 0).map((s) => s.supplierId));
    return {
      comparisonId: prev.comparisonId,
      today: prev.analysis.today,
      status: prev.analysis.status,
      ranking: prev.analysis.ranking,
      flags: prev.analysis.flags,
      injectionSuppliers: prev.analysis.injectionSuppliers,
      inReview: prev.analysis.inReview,
      injectedShortlisted: Object.values(state).some((id) => injected.has(id)),
      askSuppliers: prev.analysis.askSuppliers,
      shortlist: state,
      autoShortlisted: auto,
    };
  },
  /** Undoes the automatic picks that are still in effect; a person's later choice for an item stays (M2). */
  async undo(out) {
    const db = await (await deps()).db();
    // False when a person has since changed every automatic pick: the skeleton then answers "nothing left to undo".
    return (await undoActor(db, out.comparisonId, AUTO_ACTOR)) > 0;
  },
};
