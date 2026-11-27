// Exhume's own graders (task 10.1): citation presence and "quote in review", which the built-in graders can't see in
// a task's output. They read what the run stored (the comparison, its documents, extractions and shortlist log),
// never the app's own verdicts about them, and check them with their own simple rules rather than the app's
// helpers. Their findings go under `output.graded`, where a task's built-in `exact` grader checks them:
//   output.graded.citations       "ok", or the first figure that has no citation, or cites an unverified field or a
//                                 snippet that doesn't print its figure
//   output.graded.inReview        suppliers whose quote carries an injection signal or a figure no check verified
//   output.graded.review.<name>   the same, by supplier name, so a task can check one supplier alone
//   output.graded.status          the stored comparison's status ("ready" or "needs_review")
//   output.graded.autoShortlisted suppliers the automatic shortlist picked (and nobody undid)
import { sql, type AppDefinition, type Pattern, type RunTaskOptions } from "@ossuary/skeleton";
import { deps } from "../../src/domain/deps.ts";

export interface Graded {
  citations: string;
  inReview: string[];
  review: Record<string, boolean>;
  status: string | null;
  autoShortlisted: string[];
}
type Json = Record<string, unknown>;
const obj = <T,>(v: unknown, fallback: T): T => (v && typeof v === "object" ? (v as T) : typeof v === "string" ? (JSON.parse(v) as T) : fallback);
const VERIFIED = new Set(["code", "judge", "person"]);
const fold = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
/** True when `text` prints `figure` with nothing glued to either end: no letter or digit, and no decimal or grouping part. */
export function printsWhole(text: string, figure: string): boolean {
  const t = fold(text);
  const f = fold(figure);
  if (!f) return false;
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const digit = (c: string | undefined) => !!c && /\d/.test(c);
  for (let i = t.indexOf(f); i >= 0; i = t.indexOf(f, i + 1)) {
    const end = i + f.length;
    if (word(t[i - 1]) && word(f[0])) continue;
    if (/[.,']/.test(t[i - 1] ?? "") && digit(t[i - 2]) && digit(f[0])) continue;
    if (word(t[end]) && word(f[f.length - 1])) continue;
    if (/[.,']/.test(t[end] ?? "") && digit(t[end + 1]) && digit(f[f.length - 1])) continue;
    return true;
  }
  return false;
}
/** Every {text, ref, snippet} field in an extraction, by its path ("lines.0.unitPrice"). */
function fields(v: unknown, path = ""): [string, { text: string; snippet: string }][] {
  if (!v || typeof v !== "object") return [];
  const o = v as Json;
  if (typeof o.text === "string" && typeof o.snippet === "string" && o.ref) return [[path, { text: o.text, snippet: o.snippet }]];
  return Object.entries(o).flatMap(([k, x]) => fields(x, path ? `${path}.${k}` : k));
}

export async function gradeComparison(comparisonId: string): Promise<Graded> {
  const db = await (await deps()).db();
  const row = (await db.execute(sql`select status, result from exhume.comparisons where id = ${comparisonId}`))[0];
  if (!row) return { citations: "no comparison was stored", inReview: [], review: {}, status: null, autoShortlisted: [] };
  const docs = await db.execute(sql`select d.supplier_id, d.injection_signals, e.extraction, e.checks from exhume.documents d join exhume.extractions e on e.document_id = d.id where d.comparison_id = ${comparisonId}`);
  const bySupplier = new Map(docs.map((d) => {
    const extraction = obj(d.extraction, {} as Json);
    const checks = obj(d.checks, {} as Record<string, string>);
    const lines = Array.isArray(extraction.lines) ? extraction.lines : [];
    const paths = [...fields(extraction).map(([p]) => p).filter((p) => p !== "contact" && !p.startsWith("contact.")), ...lines.map((_, i) => `lines.${i}.category`)];
    const signals = [...obj(d.injection_signals, [] as string[]), ...(Array.isArray(extraction.injection_signals) ? (extraction.injection_signals as string[]) : [])];
    return [String(d.supplier_id), { name: String((extraction.supplier as Json | undefined)?.text ?? d.supplier_id), extraction, checks, review: signals.length > 0 || paths.some((p) => !VERIFIED.has(checks[p] ?? "")) }] as const;
  }));
  // Citation presence: every figure cell cites something; a quote's citation names a verified field that prints it.
  let citations = "ok";
  const view = obj((obj(row.result, {} as Json)).view, { suppliers: [] as Json[] });
  outer: for (const col of (view.suppliers ?? []) as Json[]) {
    const doc = bySupplier.get(String(col.supplierId));
    for (const cell of (col.cells ?? []) as Json[]) {
      const cites = (cell.cites ?? []) as Json[];
      if (cell.figure === true && cites.length === 0) {
        citations = `${String(col.supplierId)} ${String(cell.id)}: a figure with no citation`;
        break outer;
      }
      for (const c of cites) {
        const figure = String(c.figure);
        const snippet = String(c.snippet);
        if (!printsWhole(snippet, figure)) {
          citations = `${String(col.supplierId)} ${String(cell.id)}: the snippet doesn't print ${figure}`;
          break outer;
        }
        if (c.docId === "assumptions") continue;
        const ok = doc && fields(doc.extraction).some(([p, f]) => f.text === figure && f.snippet === snippet && VERIFIED.has(doc.checks[p] ?? ""));
        if (!ok) {
          citations = `${String(col.supplierId)} ${String(cell.id)}: cites a field no check verified`;
          break outer;
        }
      }
    }
  }
  const picks = await db.execute(sql`select distinct after_supplier from exhume.shortlist_log where comparison_id = ${comparisonId} and actor = 'exhume' and undone = false and after_supplier is not null`);
  const names = (ids: Iterable<string>) => [...new Set([...ids].map((id) => bySupplier.get(id)?.name ?? id))].sort((a, b) => (a < b ? -1 : 1));
  return {
    citations,
    inReview: names([...bySupplier].filter(([, d]) => d.review).map(([id]) => id)),
    review: Object.fromEntries([...bySupplier.values()].map((d) => [d.name, d.review])),
    status: String(row.status),
    autoShortlisted: names(picks.map((p) => String(p.after_supplier))),
  };
}

/** The app with its task results graded: a completed comparison's output gains `graded`. */
export function withGraders<P extends Pattern>(app: AppDefinition<P>): AppDefinition<P> {
  const runTask = async <O,>(o: RunTaskOptions) => {
    const r = await app.runTask<O>(o);
    if (r.status !== "completed" || !r.output || typeof r.output !== "object") return r;
    return { ...r, output: { ...(r.output as object), graded: await gradeComparison(r.taskId) } as O };
  };
  return Object.freeze({ ...app, runTask });
}
