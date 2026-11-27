// The pipeline's steps (design.md): ingest, extract, verify, analyse, shortlist. Each is a thin wrapper over the
// pure modules; the arithmetic, ranking and checks are code, and models only read documents and judge figures.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { JudgeConflictError, pdfPart, quarantine, scanForInjection, type Part, type Step } from "@ossuary/skeleton";
import { analyse, type Analysis } from "./analysis.ts";
import { checkField } from "./citations.ts";
import { deps, type Deps } from "./deps.ts";
import { FixtureError, FileTooLargeError, UnsupportedFileError } from "./errors.ts";
import { parseDocument, type ParsedDoc } from "./parse/index.ts";
import { EXTRACT_PROMPT, VERIFY_PROMPT } from "./prompts.ts";
import { ComparisonInput, QuoteData, QuoteExtraction, Verdicts, fieldsOf, type Checks } from "./schemas.ts";
import { autoOps } from "./shortlist.ts";
import { finishComparison, getComparison, getShortlist, getTables, saveDocument, saveExtraction, shortlistOp, startComparison, undoActor } from "./store/index.ts";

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
}
export interface IngestOut {
  comparisonId: string;
  today: string;
  docs: DocRef[];
  duplicates: string[];
}
export interface ExtractOut extends IngestOut {
  extractions: Record<string, QuoteExtraction>;
}
export interface VerifyOut extends ExtractOut {
  checks: Record<string, Checks>;
  /** True when the judge couldn't run: the figures it was to check stay unverified and those quotes go to review. */
  judgeUnavailable: boolean;
}
export interface AnalyseOut {
  comparisonId: string;
  analysis: Analysis;
}
export interface ShortlistOut {
  comparisonId: string;
  today: string;
  ranking: Analysis["ranking"];
  flags: Analysis["flags"];
  injectionSuppliers: string[];
  injectedShortlisted: boolean;
  askSuppliers: string[];
  shortlist: Record<string, string>;
  autoShortlisted: Record<string, string>;
}

async function loadBytes(f: ComparisonInput["files"][number], d: Deps): Promise<{ bytes: Uint8Array; mime: string | null }> {
  if ("blobKey" in f) {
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
  if (!fs.existsSync(file)) throw new FixtureError(`fixture not found: ${f.fixture}`);
  return { bytes: new Uint8Array(fs.readFileSync(file)), mime: f.mime ?? null };
}
async function reload(doc: DocRef, d: Deps): Promise<{ bytes: Uint8Array; parsed: ParsedDoc }> {
  const b = await d.blobs.get(doc.blobKey);
  if (!b) throw new UnsupportedFileError(doc.name, "the stored file is gone");
  return { bytes: b.bytes, parsed: await parseDocument(doc.name, b.bytes) };
}

export const ingest: Step<unknown, IngestOut> = {
  name: "ingest",
  kind: "code",
  async run(raw, ctx) {
    const input = ComparisonInput.parse(raw);
    const d = await deps();
    const db = await d.db();
    const today = input.today ?? new Date().toISOString().slice(0, 10);
    const comparisonId = ctx.taskId;
    await startComparison(db, { id: comparisonId, workspaceId: ctx.workspaceId, taskId: ctx.taskId, today, tables: await getTables(db, ctx.workspaceId) });
    const seen = new Set<string>();
    const docs: DocRef[] = [];
    const duplicates: string[] = [];
    for (const f of input.files) {
      const { bytes, mime } = await loadBytes(f, d);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (seen.has(sha256)) {
        duplicates.push(f.name);
        continue;
      }
      seen.add(sha256);
      const parsed = await parseDocument(f.name, bytes);
      const blobKey = `quotes/${sha256}`;
      await d.blobs.put(blobKey, bytes, mime ?? "application/octet-stream");
      const signals = scanForInjection(parsed.scanText);
      const supplierId = sha256.slice(0, 12);
      await saveDocument(db, { comparisonId, supplierId, sha256, blobKey, filename: f.name, mime, kind: parsed.kind, signals });
      docs.push({ supplierId, name: f.name, kind: parsed.kind, sha256, blobKey, mime, signals });
    }
    if (docs.length < 2) throw new UnsupportedFileError("upload", "a comparison needs at least two different quotes");
    return { comparisonId, today, docs, duplicates };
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
      // The quote is untrusted: no tools, schema-valid output only, and the task is tainted (SEC-02).
      const { data, injection_signals } = await quarantine(ctx, { input: parts, schema: QuoteData, system: EXTRACT_PROMPT });
      extractions[doc.supplierId] = QuoteExtraction.parse({ ...data, injection_signals });
    }
    return { ...prev, extractions };
  },
};

export const verify: Step<ExtractOut, VerifyOut> = {
  name: "verify",
  kind: "model",
  async run(prev, ctx) {
    const d = await deps();
    const db = await d.db();
    const checks: Record<string, Checks> = {};
    const pending: { id: string; figure: string; snippet: string }[] = [];
    for (const doc of prev.docs) {
      const { parsed } = await reload(doc, d);
      const mine: Checks = (checks[doc.supplierId] = {});
      for (const [p, f] of fieldsOf(prev.extractions[doc.supplierId]!)) {
        mine[p] = checkField(f, parsed.textFor(f.ref));
        if (mine[p] === "unverified") pending.push({ id: `${doc.supplierId}:${p}`, figure: f.text, snippet: f.snippet });
      }
    }
    let judgeUnavailable = false;
    if (pending.length > 0) {
      try {
        // A different model from the one that extracted, always (HAR-02); the gateway excludes the extractor's models.
        const { data } = await quarantine(ctx, { input: JSON.stringify(pending), schema: Verdicts, system: VERIFY_PROMPT });
        for (const r of data.results) {
          const [sid, ...rest] = r.id.split(":");
          const mine = checks[sid ?? ""];
          if (r.supported && mine && mine[rest.join(":")] === "unverified") mine[rest.join(":")] = "judge";
        }
      } catch (err) {
        if (!(err instanceof JudgeConflictError)) throw err;
        judgeUnavailable = true; // the only other allowed model is down: the figures stay unverified and go to review
      }
    }
    for (const doc of prev.docs) await saveExtraction(db, { comparisonId: prev.comparisonId, supplierId: doc.supplierId, extraction: prev.extractions[doc.supplierId]!, checks: checks[doc.supplierId]!, issues: [] });
    return { ...prev, checks, judgeUnavailable };
  },
};

/** normalise, landed cost and compare in one code step: their intermediate values hold BigInts and are recomputed, never saved. */
export const analyseStep: Step<VerifyOut, AnalyseOut> = {
  name: "analyse",
  kind: "code",
  async run(prev, ctx) {
    const db = await (await deps()).db();
    const c = await getComparison(db, ctx.workspaceId, prev.comparisonId);
    const tables = c?.tables ?? (await getTables(db, ctx.workspaceId));
    const analysis = analyse(
      prev.docs.map((doc) => ({ supplierId: doc.supplierId, filename: doc.name, extraction: prev.extractions[doc.supplierId]!, checks: prev.checks[doc.supplierId]!, signals: doc.signals })),
      tables,
      prev.today,
    );
    const clean = analysis.suppliers.every((s) => s.complete && s.injectionSignals.length === 0);
    await finishComparison(db, prev.comparisonId, clean ? "ready" : "needs_review", analysis);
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
      ranking: prev.analysis.ranking,
      flags: prev.analysis.flags,
      injectionSuppliers: prev.analysis.injectionSuppliers,
      injectedShortlisted: Object.values(state).some((id) => injected.has(id)),
      askSuppliers: prev.analysis.askSuppliers,
      shortlist: state,
      autoShortlisted: auto,
    };
  },
  async undo(out) {
    const db = await (await deps()).db();
    await undoActor(db, out.comparisonId, AUTO_ACTOR);
  },
};
