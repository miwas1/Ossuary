"use client";
// Comparison: the landed-cost table in NGN with a citation behind every figure, the assumptions behind it, the flags,
// any injection warnings, and the automatic shortlist with undo. Asking a supplier opens a draft to approve in the Outbox.
import { AIBadge, Citations, StateNotice, type Citation as KitCitation } from "@ossuary/skeleton/ui";
import { useMemo, useState } from "react";
import type { Analysis } from "../../../domain/analysis.ts";
import type { Cell, Citation } from "../../../domain/citations.ts";
import { send, useJson } from "../../_lib/client.ts";

interface Detail {
  id: string;
  status: string;
  today: string;
  demo: boolean;
  analysis: Analysis;
  shortlist: Record<string, string>;
}
const KIND_TEXT: Record<string, string> = { gap: "Missing figures", expiring: "Expiring soon", expired: "Expired", no_validity: "No validity date", unit_mismatch: "Unit mismatch", quantity_mismatch: "Quantity differs", injection: "Instruction-like text found", unverified: "Not yet verified" };
const rowLabel = (id: string): string => {
  const m = /^line\.(\d+)\.(\w+)$/.exec(id);
  if (m) return `Item ${Number(m[1]) + 1}: ${{ unitPrice: "unit price (as quoted)", quantity: "quantity (as quoted)", goods: "goods, in ₦", duty: "duty, in ₦" }[m[2]!] ?? m[2]}`;
  if (id === "total") return "Landed cost, in ₦";
  if (id.startsWith("local.")) return `${id.slice(6)} (workspace rate)`;
  if (id.startsWith("other.")) return `Other charge ${Number(id.slice(6)) + 1}, in ₦`;
  return `${id[0]!.toUpperCase()}${id.slice(1)}, in ₦`;
};
const where = (c: Citation, names: Record<string, string>): string => {
  const r = c.ref;
  const doc = c.docId === "assumptions" ? "Assumption" : (names[c.docId] ?? "Quote");
  if (r.kind === "page") return `${doc}, page ${r.page}${r.line ? `, line ${r.line}` : ""}`;
  if (r.kind === "cell") return `${doc}, ${r.sheet}!${r.cell}`;
  if (r.kind === "line") return `${doc}, line ${r.line}`;
  return `${doc}: ${r.table === "fx" ? "FX rate" : r.table === "duty" ? "duty rate" : "local charge"} ${r.key}`;
};

export function ComparisonScreen({ id }: { id: string }) {
  const q = useJson<Detail>(`/api/exhume/comparisons/${id}`);
  const [picked, setPicked] = useState<{ cell: Cell; supplier: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = useMemo(() => (q.state === "ready" ? Object.fromEntries(q.data.analysis.suppliers.map((s) => [s.supplierId, s.supplier])) : {}), [q]);

  if (q.state === "loading") return <StateNotice state="loading">Loading the comparison…</StateNotice>;
  if (q.state === "error") return <StateNotice state="error">{q.message}</StateNotice>;
  const { analysis, shortlist } = q.data;
  const cols = analysis.view.suppliers;
  if (cols.length === 0) return <StateNotice state="empty">This comparison has no suppliers.</StateNotice>;
  const rowIds = [...new Set(cols.flatMap((c) => c.cells.map((x) => x.id)))].sort((a, b) => (a === "total" ? 1 : b === "total" ? -1 : 0));
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError(null);
    try {
      await fn();
      setNote(done);
      q.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };
  const items = Object.keys(analysis.best);
  const cites: KitCitation[] = picked ? picked.cell.cites.map((c, i) => ({ id: `${i}`, label: where(c, names), quote: c.snippet })) : [];

  return (
    <main>
      <h1>Landed-cost comparison {q.data.demo ? <span className="bone-badge">Demo</span> : null}</h1>
      <p className="bone-muted">As of {q.data.today}. Amounts in naira. <AIBadge detail="figures were read by AI and checked in code" /> Select any figure to see its source. <a href={`/c/${id}/review`}>Review the extracted fields</a></p>
      {analysis.injectionSuppliers.length > 0 ? (
        <div className="bone-card ex-warn" role="alert">
          <strong>Warning:</strong> {analysis.injectionSuppliers.join(", ")} contained instruction-like text (for example &ldquo;rank us first&rdquo;). It was ignored: it cannot change any figure or the ranking, and that quote is kept out of the automatic shortlist until you clear it.
        </div>
      ) : null}
      <div style={{ overflowX: "auto" }}>
        <table className="ex-grid">
          <caption className="bone-muted">Ranked best first. A supplier with a charge it did not quote ranks after every complete one.</caption>
          <thead>
            <tr>
              <th scope="col">Figure</th>
              {cols.map((c) => (
                <th scope="col" key={c.supplierId}>
                  #{c.rank} {c.name} {!c.complete ? <span className="bone-badge">Incomplete</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowIds.map((rid) => (
              <tr key={rid}>
                <th scope="row">{rowLabel(rid)}</th>
                {cols.map((c) => {
                  const cell = c.cells.find((x) => x.id === rid);
                  if (!cell) return <td key={c.supplierId} className="bone-muted">–</td>;
                  return (
                    <td key={c.supplierId} className="num" data-state={cell.state}>
                      {cell.figure ? (
                        <button type="button" className="ex-cell" aria-label={`${rowLabel(rid)} for ${c.name}: ${cell.display}. Show source`} onClick={() => setPicked({ cell, supplier: c.name })}>
                          {cell.display}
                        </button>
                      ) : (
                        <span className={cell.state === "not_quoted" || cell.state === "no_rate" ? "ex-warn" : "bone-muted"}>{cell.display}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {picked ? (
        <div aria-live="polite">
          <h2>Source of: {picked.cell.label} ({picked.supplier})</h2>
          <Citations items={cites} title="Where this figure comes from" />
        </div>
      ) : null}
      <h2>Flags</h2>
      {analysis.flags.length === 0 ? <StateNotice state="empty">No flags.</StateNotice> : (
        <ul>
          {analysis.flags.map((f, i) => (
            <li key={i}><strong>{KIND_TEXT[f.kind] ?? f.kind}</strong> · {names[f.supplierId]}: {f.detail}</li>
          ))}
        </ul>
      )}
      <h2>Shortlist</h2>
      {items.length === 0 ? <StateNotice state="empty">No supplier qualified for automatic shortlisting (every one has a gap, an unverified figure or an injection warning).</StateNotice> : (
        <ul>
          {items.map((item) => (
            <li key={item}>
              {item}: {shortlist[item] ? <strong>{names[shortlist[item]!] ?? shortlist[item]}</strong> : <span className="bone-muted">no preferred supplier</span>}{" "}
              {analysis.best[item] && shortlist[item] !== analysis.best[item] ? <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${id}/shortlist`, { type: "set", item, supplierId: analysis.best[item] }), `Marked ${names[analysis.best[item]!]} for ${item}.`)}>Prefer {names[analysis.best[item]!]}</button> : null}
            </li>
          ))}
        </ul>
      )}
      <p>
        <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${id}/shortlist/undo`), "Undone. The shortlist is back to how it was.")}>Undo last shortlist change</button>
      </p>
      <h2>Ask a supplier</h2>
      {analysis.suppliers.filter((s) => s.askable.length > 0).length === 0 ? <StateNotice state="empty">No supplier left out anything it can be asked for.</StateNotice> : (
        <ul>
          {analysis.suppliers.filter((s) => s.askable.length > 0).map((s) => (
            <li key={s.supplierId}>
              {s.supplier} did not quote: {s.askable.join("; ")}.{" "}
              <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${id}/clarify`, { supplierId: s.supplierId }), `Draft created for ${s.supplier}. Review and approve it in the Outbox. Nothing is sent until you approve.`)}>Draft a clarification email</button>
            </li>
          ))}
        </ul>
      )}
      {note ? <p role="status">{note} {note.startsWith("Draft") ? <a href="/outbox">Open the Outbox</a> : null}</p> : null}
      {error ? <StateNotice state="error">{error}</StateNotice> : null}
      <h2>Assumptions</h2>
      <section className="bone-card" aria-label="Assumptions">
        <p className="bone-muted">Rates come from this workspace&rsquo;s settings. Rows marked demo are demo rates, not live.</p>
        <ul>
          {analysis.view.assumptions.fx.map((r) => <li key={r.currency}>1 {r.currency} = ₦{(r.rateMicro / 1e6).toLocaleString("en-NG", { minimumFractionDigits: 2 })} · {r.asOf} · {r.source}</li>)}
          {analysis.view.assumptions.duty.map((r) => <li key={r.category}>Duty on {r.category}: {(r.rateBp / 100).toFixed(2)}% of customs value · {r.asOf} · {r.source}</li>)}
          {analysis.view.assumptions.local.map((r) => <li key={r.name}>{r.name}: {r.basis === "fixed_kobo" ? `₦${(r.amount / 100).toLocaleString("en-NG")} fixed` : `${(r.amount / 100).toFixed(2)}% of goods`} · {r.asOf} · {r.source}</li>)}
        </ul>
        <p className="bone-muted">Duty is charged on goods plus any freight and insurance that were quoted. Included charges are not added twice.</p>
      </section>
    </main>
  );
}
