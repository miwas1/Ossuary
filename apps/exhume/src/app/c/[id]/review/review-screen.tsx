"use client";
// Review: each extracted field beside the source text it was read from, editable. An edit is saved as feedback, the
// field becomes person-verified, and the comparison is recomputed. A charge the quote left out can be filled in, and
// an injection warning can be cleared by a person, who is recorded.
import { AIBadge, PageHeading, StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import { categoryCodeCheck, categoryPath } from "../../../../domain/categories.ts";
import { fieldsOf, type Check, type QuoteExtraction } from "../../../../domain/schemas.ts";
import { send, useJson } from "../../../_lib/client.ts";
import { fieldLabel } from "../../../_lib/format.ts";

interface Doc { supplierId: string; filename: string; kind: string; signals: string[]; extraction: QuoteExtraction; checks: Record<string, Check>; warningCleared: string | null }
interface Detail {
  status: string;
  error: string | null;
  analysis: { suppliers: { supplierId: string; missing: string[] }[] } | null;
  docs: Doc[];
}
const CHECK_TEXT: Record<Check, string> = { code: "Checked in code", judge: "Checked by a second model", person: "Verified by you", unverified: "Not verified: check it" };
const refText = (r: ReturnType<typeof fieldsOf>[number][1]["ref"]) => (r.kind === "page" ? `page ${r.page}${r.line ? `, line ${r.line}` : ""}` : r.kind === "cell" ? `sheet ${r.sheet}, cell ${r.cell}` : `line ${r.line}`);
const save = (comparisonId: string, supplierId: string, path: string, text: string) => send("POST", `/api/exhume/comparisons/${encodeURIComponent(comparisonId)}/edit`, { supplierId, path, text });

function FieldRow({ comparisonId, supplierId, path, field, check, onSaved }: { comparisonId: string; supplierId: string; path: string; field: ReturnType<typeof fieldsOf>[number][1]; check: Check; onSaved: () => void }) {
  const [text, setText] = useState(field.text);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [msg, setMsg] = useState("");
  return (
    <div className="ex-row" role="group" aria-label={fieldLabel(path)}>
      <div>
        <label htmlFor={`${supplierId}-${path}`}><strong>{fieldLabel(path)}</strong></label>{" "}
        {check === "person" ? null : <AIBadge detail={`${fieldLabel(path)}, read from the quote by AI`} />}{" "}
        <div className="ex-edit"><input id={`${supplierId}-${path}`} className="ex-input" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />{" "}
        <button type="button" className="bone-button" disabled={state === "saving" || text === field.text || !text.trim()} onClick={() => {
          setState("saving");
          save(comparisonId, supplierId, path, text).then(() => (setState("idle"), onSaved()), (e: unknown) => (setState("error"), setMsg(e instanceof Error ? e.message : "Couldn't save.")));
        }}>Save</button></div>
        <div className={check === "unverified" ? "ex-warn" : "bone-muted"}>{CHECK_TEXT[check]}</div>
        {state === "error" ? <StateNotice state="error">{msg}</StateNotice> : null}
      </div>
      <blockquote className="bone-muted" style={{ margin: 0 }}>
        <span className="ex-pre">{field.snippet}</span>
        <div>Source: {refText(field.ref)}</div>
      </blockquote>
    </div>
  );
}

/** A line's duty category: it sets the duty rate, so it is checked like a figure, and a person can correct it (M6). */
function CategoryRow({ comparisonId, supplierId, line, category, check, onSaved }: { comparisonId: string; supplierId: string; line: number; category: string; check: Check; onSaved: () => void }) {
  const [text, setText] = useState(category);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [msg, setMsg] = useState("");
  const path = categoryPath(line);
  const id = `${supplierId}-${path}`;
  return (
    <div className="ex-row" role="group" aria-label={fieldLabel(path)}>
      <div>
        <label htmlFor={id}><strong>{fieldLabel(path)}</strong></label>{" "}
        {check === "person" ? null : <AIBadge detail={`${fieldLabel(path)}, chosen by AI from the item's description`} />}{" "}
        <div className="ex-edit"><input id={id} className="ex-input" value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />{" "}
        <button type="button" className="bone-button" disabled={state === "saving" || text === category || !text.trim()} onClick={() => {
          setState("saving");
          save(comparisonId, supplierId, path, text.trim()).then(() => (setState("idle"), onSaved()), (e: unknown) => (setState("error"), setMsg(e instanceof Error ? e.message : "Couldn't save.")));
        }}>Save</button></div>
        <div className={check === "unverified" ? "ex-warn" : "bone-muted"}>{CHECK_TEXT[check]}</div>
        {state === "error" ? <StateNotice state="error">{msg}</StateNotice> : null}
      </div>
      <p className="bone-muted" style={{ margin: 0 }}>The category picks the duty rate from your duty table. If it isn&rsquo;t verified, the duty counts as unknown.</p>
    </div>
  );
}

/** A charge the quote didn't state: shown as not quoted, and a person can fill it in (in the quote's currency). */
function MissingCharge({ comparisonId, supplierId, charge, currency, onSaved }: { comparisonId: string; supplierId: string; charge: "freight" | "insurance"; currency: string; onSaved: () => void }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [msg, setMsg] = useState("");
  const id = `${supplierId}-${charge}-fill`;
  return (
    <div className="ex-row" role="group" aria-label={`${fieldLabel(`${charge}.amount`)}, not quoted`}>
      <div>
        <label htmlFor={id}><strong>{fieldLabel(`${charge}.amount`)}</strong></label> <span className="ex-warn-text">Not quoted</span>{" "}
        <div className="ex-edit"><input id={id} className="ex-input" value={text} maxLength={300} inputMode="decimal" placeholder={`amount in ${currency}`} onChange={(e) => setText(e.target.value)} />{" "}
        <button type="button" className="bone-button" disabled={state === "saving" || !/\d/.test(text)} onClick={() => {
          setState("saving");
          save(comparisonId, supplierId, `${charge}.amount`, text.trim()).then(() => (setState("idle"), onSaved()), (e: unknown) => (setState("error"), setMsg(e instanceof Error ? e.message : "Couldn't save.")));
        }}>Fill in</button></div>
        {state === "error" ? <StateNotice state="error">{msg}</StateNotice> : null}
      </div>
      <p className="bone-muted" style={{ margin: 0 }}>The quote doesn&rsquo;t state {charge}, so it counts as missing, never as zero. If the supplier tells you the figure, enter it here in {currency}; it is marked as entered by you.</p>
    </div>
  );
}

/** The injection warning on one quote, and the person's way to clear it (requirement 16). */
function Warning({ comparisonId, doc, onCleared }: { comparisonId: string; doc: Doc; onCleared: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = [...new Set([...doc.signals, ...doc.extraction.injection_signals])];
  if (found.length === 0) return null;
  if (doc.warningCleared) {
    const at = /at (\S+)$/.exec(doc.warningCleared)?.[1];
    return <p className="bone-muted">Warning cleared by you{at ? ` on ${new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}` : ""}. The instruction-like text is still ignored: {found.join("; ")}</p>;
  }
  const clear = async () => {
    setError(null);
    try {
      await send("POST", `/api/exhume/comparisons/${encodeURIComponent(comparisonId)}/clear-warning`, { supplierId: doc.supplierId });
      onCleared();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't clear it.");
    }
  };
  return (
    <div className="ex-warn" role="alert">
      <p>This quote contains instruction-like text. It was ignored, and the quote is kept out of the automatic shortlist until you clear this warning: {found.join("; ")}</p>
      {confirming ? (
        <p>
          Clear it only if you have read the quote and it is genuine. The text stays ignored either way.{" "}
          <button type="button" className="bone-button" data-variant="danger" onClick={() => void clear()}>Yes, clear the warning</button>{" "}
          <button type="button" className="bone-button" onClick={() => setConfirming(false)}>Cancel</button>
        </p>
      ) : (
        <p><button type="button" className="bone-button" onClick={() => setConfirming(true)}>Clear this warning</button></p>
      )}
      {error ? <StateNotice state="error">{error}</StateNotice> : null}
    </div>
  );
}

export function ReviewScreen({ id }: { id: string }) {
  const q = useJson<Detail>(`/api/exhume/comparisons/${encodeURIComponent(id)}`);
  if (q.state === "loading") return <StateNotice state="loading">Loading the extracted fields…</StateNotice>;
  if (q.state === "error") return <main><StateNotice state="error">{q.status === 404 ? "There is no such comparison in this workspace." : q.message}</StateNotice><p><a href="/">Back to your comparisons</a></p></main>;
  if (q.data.status === "running") return <main><StateNotice state="loading">This comparison is still running. Its fields can be reviewed when it finishes.</StateNotice><p><a href={`/c/${encodeURIComponent(id)}`}>Follow it on the comparison page</a></p></main>;
  if (!q.data.analysis) return <main><StateNotice state="error">This comparison didn&rsquo;t finish{q.data.error ? `: ${q.data.error}` : "."} There is nothing to review.</StateNotice><p><a href="/">Back to your comparisons</a></p></main>;
  if (q.data.docs.length === 0) return <StateNotice state="empty">No quotes to review.</StateNotice>;
  const { analysis } = q.data;
  // A charge counts as missing only when the incoterm doesn't cover it; only those can be filled in.
  const missingOf = (supplierId: string) => analysis.suppliers.find((s) => s.supplierId === supplierId)?.missing ?? [];
  return (
    <main>
      <PageHeading
        label="Supplier comparison"
        title="Review extracted fields"
        actions={<a className="bone-button" href={`/c/${encodeURIComponent(id)}`}>Back to comparison</a>}
      >
        <p>Check each field against its source. Saving a correction updates the comparison. <AIBadge detail="marks a field read from the quote by AI" /></p>
      </PageHeading>
      {q.data.docs.length > 1 ? (
        <nav className="ex-actions ex-review-links" aria-label="Jump to supplier">
          {q.data.docs.map((doc) => <a key={doc.supplierId} className="bone-button" href={`#quote-${doc.supplierId}`}>{doc.extraction.supplier.text}</a>)}
        </nav>
      ) : null}
      <div className="bone-app-stack">
        {q.data.docs.map((d) => (
          <section key={d.supplierId} id={`quote-${d.supplierId}`} className="bone-card ex-review-quote" aria-label={d.filename}>
            <header className="ex-review-header"><h2>{d.extraction.supplier.text}</h2><span className="bone-muted">{d.filename}</span></header>
            <Warning comparisonId={id} doc={d} onCleared={q.reload} />
            {fieldsOf(d.extraction).map(([path, field]) => (
              <FieldRow key={`${path}-${field.text}`} comparisonId={id} supplierId={d.supplierId} path={path} field={field} check={d.checks[path] ?? "unverified"} onSaved={q.reload} />
            ))}
            {d.extraction.lines.map((l, i) => (
              <CategoryRow key={`${categoryPath(i)}-${l.category}`} comparisonId={id} supplierId={d.supplierId} line={i} category={l.category} check={d.checks[categoryPath(i)] ?? categoryCodeCheck(l.category, l.description.text, d.checks[`lines.${i}.description`])} onSaved={q.reload} />
            ))}
            {(["freight", "insurance"] as const).filter((k) => d.extraction[k].state === "not_quoted" && missingOf(d.supplierId).some((m) => m.toLowerCase().startsWith(k))).map((k) => (
              <MissingCharge key={k} comparisonId={id} supplierId={d.supplierId} charge={k} currency={d.extraction.currency.text} onSaved={q.reload} />
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}
