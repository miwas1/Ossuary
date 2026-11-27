"use client";
// Review: each extracted field beside the source text it was read from, editable. An edit is saved as feedback, the
// field becomes person-verified, and the comparison is recomputed.
import { AIBadge, StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import type { Analysis } from "../../../../domain/analysis.ts";
import { fieldsOf, type Check, type QuoteExtraction } from "../../../../domain/schemas.ts";
import { send, useJson } from "../../../_lib/client.ts";

interface Detail {
  analysis: Analysis;
  docs: { supplierId: string; filename: string; kind: string; signals: string[]; extraction: QuoteExtraction; checks: Record<string, Check> }[];
}
const CHECK_TEXT: Record<Check, string> = { code: "Checked in code", judge: "Checked by a second model", person: "Verified by you", unverified: "Not verified: check it" };
const refText = (r: ReturnType<typeof fieldsOf>[number][1]["ref"]) => (r.kind === "page" ? `page ${r.page}${r.line ? `, line ${r.line}` : ""}` : r.kind === "cell" ? `${r.sheet}!${r.cell}` : `line ${r.line}`);

function FieldRow({ comparisonId, supplierId, path, field, check, onSaved }: { comparisonId: string; supplierId: string; path: string; field: ReturnType<typeof fieldsOf>[number][1]; check: Check; onSaved: () => void }) {
  const [text, setText] = useState(field.text);
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [msg, setMsg] = useState("");
  return (
    <div className="ex-row" role="group" aria-label={path}>
      <div>
        <label htmlFor={`${supplierId}-${path}`}><strong>{path}</strong></label>{" "}
        <input id={`${supplierId}-${path}`} className="ex-input" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />{" "}
        <button type="button" className="bone-button" disabled={state === "saving" || text === field.text || !text.trim()} onClick={() => {
          setState("saving");
          send("POST", `/api/exhume/comparisons/${comparisonId}/edit`, { supplierId, path, text }).then(() => (setState("idle"), onSaved()), (e: unknown) => (setState("error"), setMsg(e instanceof Error ? e.message : "Couldn't save.")));
        }}>Save</button>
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

export function ReviewScreen({ id }: { id: string }) {
  const q = useJson<Detail>(`/api/exhume/comparisons/${id}`);
  if (q.state === "loading") return <StateNotice state="loading">Loading the extracted fields…</StateNotice>;
  if (q.state === "error") return <StateNotice state="error">{q.message}</StateNotice>;
  if (q.data.docs.length === 0) return <StateNotice state="empty">No quotes to review.</StateNotice>;
  return (
    <main>
      <h1>Review extracted fields</h1>
      <p className="bone-muted"><AIBadge detail="read by AI" /> Each field is shown beside the text it was read from. Change anything that is wrong and the comparison is recomputed. <a href={`/c/${id}`}>Back to the comparison</a></p>
      {q.data.docs.map((d) => (
        <section key={d.supplierId} className="bone-card" aria-label={d.filename}>
          <h2>{d.extraction.supplier.text} <span className="bone-muted">({d.filename})</span></h2>
          {d.signals.length + d.extraction.injection_signals.length > 0 ? (
            <div className="ex-warn" role="alert">This quote contains instruction-like text. It was ignored, and the quote is kept out of the automatic shortlist: {[...new Set([...d.signals, ...d.extraction.injection_signals])].join("; ")}</div>
          ) : null}
          {fieldsOf(d.extraction).map(([path, field]) => (
            <FieldRow key={`${path}-${field.text}`} comparisonId={id} supplierId={d.supplierId} path={path} field={field} check={d.checks[path] ?? "unverified"} onSaved={q.reload} />
          ))}
        </section>
      ))}
    </main>
  );
}
