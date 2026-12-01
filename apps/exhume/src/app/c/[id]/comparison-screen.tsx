"use client";
// Comparison: the landed-cost table in NGN with a citation behind every figure, the assumptions behind it, the flags,
// any injection warnings, and the automatic shortlist with undo. Asking a supplier opens a draft to approve in the Outbox.
// A comparison still running shows its progress, and one that failed says why; neither has figures to show.
// The summary above the table is built in code from the ranking and totals (format.ts), never by a model.
import { AIBadge, AppIcon, Citations, PageHeading, StateNotice, type Citation as KitCitation } from "@ossuary/skeleton/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Analysis } from "../../../domain/analysis.ts";
import type { Cell, Citation } from "../../../domain/citations.ts";
import { send, useJson } from "../../_lib/client.ts";
import { percentText, rateText, formatNaira } from "../../../domain/money.ts";
import { comparisonSummary, flagText, rateSnippetText, statusText } from "../../_lib/format.ts";

interface Detail {
  id: string;
  status: string;
  error: string | null;
  today: string;
  demo: boolean;
  analysis: Analysis | null;
  shortlist: Record<string, string>;
  docs: { supplierId: string; checks: Record<string, string>; warningCleared: string | null }[];
}
const KIND_TEXT: Record<string, string> = { gap: "Missing figures", expiring: "Expiring soon", expired: "Expired", no_validity: "No validity date", unit_mismatch: "Unit mismatch", quantity_mismatch: "Quantity differs", injection: "Instruction-like text found", unverified: "Not yet verified", attachment: "Attachment not read" };
const rowLabel = (id: string): string => {
  const m = /^line\.(\d+)\.(\w+)$/.exec(id);
  if (m) return `Item ${Number(m[1]) + 1}: ${{ unitPrice: "unit price, as quoted", quantity: "quantity, as quoted", goods: "goods, in ₦", duty: "duty, in ₦" }[m[2]!] ?? m[2]}`;
  if (id === "total") return "Landed cost, in ₦";
  if (id.startsWith("local.")) return `${id.slice(6)} (workspace rate)`;
  if (id.startsWith("other.")) return `Other charge ${Number(id.slice(6)) + 1}, in ₦`;
  return `${id[0]!.toUpperCase()}${id.slice(1)}, in ₦`;
};
/** The extraction field a cell prints as read from the quote, or null for a figure code computed (goods, duty, totals) or a workspace rate. */
const fieldOf = (cellId: string): string | null => {
  const m = /^line\.(\d+)\.(unitPrice|quantity)$/.exec(cellId);
  if (m) return `lines.${m[1]}.${m[2]}`;
  if (cellId === "freight" || cellId === "insurance") return `${cellId}.amount`;
  const o = /^other\.(\d+)$/.exec(cellId);
  return o ? `other.${o[1]}.amount` : null;
};
const where = (c: Citation, names: Record<string, string>): string => {
  const r = c.ref;
  const doc = names[c.docId] ?? "Quote";
  if (r.kind === "page") return `${doc}, page ${r.page}${r.line ? `, line ${r.line}` : ""}`;
  if (r.kind === "cell") return `${doc}, sheet ${r.sheet}, cell ${r.cell}`;
  if (r.kind === "line") return `${doc}, line ${r.line}`;
  return r.table === "fx" ? `Workspace rates: exchange rate for ${r.key}` : r.table === "duty" ? `Workspace rates: duty on ${r.key}` : `Workspace rates: ${r.key}`;
};

export function ComparisonScreen({ id }: { id: string }) {
  const q = useJson<Detail>(`/api/exhume/comparisons/${encodeURIComponent(id)}`);
  const [picked, setPicked] = useState<{ cell: Cell; supplier: string } | null>(null);
  const sourcePanel = useRef<HTMLElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const analysis = q.state === "ready" ? q.data.analysis : null;
  const names = useMemo(() => (analysis ? Object.fromEntries(analysis.suppliers.map((s) => [s.supplierId, s.supplier])) : {}), [analysis]);
  const running = q.state === "ready" && q.data.status === "running";
  const { reload } = q;
  // A comparison still running is read again until it finishes.
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(reload, 2000);
    return () => clearTimeout(t);
  }, [running, reload, q]);

  useEffect(() => {
    if (picked) sourcePanel.current?.focus();
  }, [picked]);

  if (q.state === "loading") return <StateNotice state="loading">Loading the comparison…</StateNotice>;
  if (q.state === "error") return <main><StateNotice state="error">{q.status === 404 ? "There is no such comparison in this workspace." : q.message}</StateNotice><p><a href="/">Back to your comparisons</a></p></main>;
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
  const remove = async () => {
    setError(null);
    try {
      await send("DELETE", `/api/exhume/comparisons/${encodeURIComponent(id)}`);
      window.location.assign("/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete it.");
    }
  };
  if (running || !analysis) {
    return (
      <main>
        <PageHeading title="Landed-cost comparison" label="Comparisons" />
        {running ? <StateNotice state="loading">Still running: reading the quotes, checking every figure and working out the landed cost. This page updates when it is done.</StateNotice> : null}
        {!running ? <StateNotice state="error">This comparison didn&rsquo;t finish{q.data.error ? `: ${q.data.error}` : "."} Its figures can&rsquo;t be shown. Check the files and try again from the Upload screen.</StateNotice> : null}
        {!running && !q.data.demo ? (
          <p><button type="button" className="bone-button" data-variant="danger" onClick={() => void remove()}>Delete it</button></p>
        ) : null}
        {error ? <StateNotice state="error">{error}</StateNotice> : null}
        <p><a href="/">Back to your comparisons</a></p>
      </main>
    );
  }
  const { shortlist } = q.data;
  const cols = analysis.view.suppliers;
  if (cols.length === 0) return <StateNotice state="empty">This comparison has no suppliers.</StateNotice>;
  const checksOf = new Map(q.data.docs.map((d) => [d.supplierId, d.checks]));
  const rowIds = [...new Set(cols.flatMap((c) => c.cells.map((x) => x.id)))].sort((a, b) => (a === "total" ? 1 : b === "total" ? -1 : 0));
  const items = Object.keys(analysis.best);
  // One entry per place: a line that holds both the quantity and the price is cited once.
  const cites: KitCitation[] = picked
    ? [...new Map(picked.cell.cites.map((c) => {
        const label = where(c, names);
        const quote = c.docId === "assumptions" ? rateSnippetText(c.snippet) : c.snippet;
        return [`${label}\n${quote}`, { label, quote }] as const;
      })).values()].map((c, i) => ({ id: `${i}`, ...c }))
    : [];
  const warned = analysis.suppliers.filter((s) => s.injectionSignals.length > 0);
  const cleared = q.data.docs.filter((d) => d.warningCleared).map((d) => names[d.supplierId] ?? d.supplierId);
  const summary = comparisonSummary(analysis);
  const askable = analysis.suppliers.filter((supplier) => supplier.askable.length > 0);

  return (
    <main>
      <PageHeading
        label={q.data.demo ? "Example comparison" : "Supplier comparison"}
        title="Landed-cost comparison"
        actions={<a className="bone-button" data-variant="primary" href={`/c/${encodeURIComponent(id)}/review`}><AppIcon name="file" /> Review extracted fields</a>}
      >
        <p>{cols.length} suppliers · {statusText(q.data.status)} · As of {q.data.today}</p>
      </PageHeading>
      <div className="bone-app-stack">
        <section className="bone-card ex-summary" aria-labelledby="ex-summary-head">
          <p className="bone-kicker">Comparison summary</p>
          <h2 id="ex-summary-head" className="ex-summary-head">{summary.headline}</h2>
          {summary.details.length > 0 ? <ul>{summary.details.map((d) => <li key={d}>{d}</li>)}</ul> : null}
          <p className="bone-muted ex-small">Worked out in code from the totals below, including duty and local charges at this workspace&rsquo;s rates.</p>
        </section>
        {warned.length > 0 ? (
          <div className="bone-card ex-warn" role="alert">
            <strong>Warning:</strong> {warned.map((s) => s.supplier).join(", ")} contained instruction-like text (for example &ldquo;rank us first&rdquo;). It was ignored: it cannot change any figure or the ranking, and that quote is kept out of the automatic shortlist until you clear it. <a href={`/c/${encodeURIComponent(id)}/review`}>Review and clear it</a>
          </div>
        ) : null}
        {cleared.length > 0 ? <p className="bone-muted">You cleared the warning on {cleared.join(", ")}. The text in that quote is still ignored.</p> : null}
        <section className="bone-app-stack" aria-labelledby="costs">
          <header className="ex-section-head">
            <div>
              <h2 id="costs">Cost breakdown</h2>
              <p className="bone-muted">Suppliers are ranked best first, with incomplete quotes last. Select a figure to see its source.</p>
            </div>
            <AIBadge label="AI-extracted figures" detail="Figures marked AI were read from the quotes and checked against the source" />
          </header>
          {picked ? (
            <aside id="figure-source" className="bone-card ex-source" ref={sourcePanel} tabIndex={-1} aria-labelledby="figure-source-heading">
              <div className="ex-section-head">
                <div>
                  <p className="bone-kicker">{picked.supplier}</p>
                  <h2 id="figure-source-heading">{picked.cell.label} · {picked.cell.display}</h2>
                </div>
                <button type="button" className="bone-button" onClick={() => { setPicked(null); sourceTrigger.current?.focus(); }}>Close source</button>
              </div>
              <Citations items={cites} title="Source details" />
            </aside>
          ) : null}
          <div className="ex-table-scroll" tabIndex={0} role="region" aria-label="Scrollable cost breakdown">
            <table className="ex-grid">
              <caption className="bone-sr">Landed costs in naira, with original currencies shown for quoted figures</caption>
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
                  <tr key={rid} data-total={rid === "total" || undefined}>
                    <th scope="row">{rowLabel(rid)}</th>
                    {cols.map((c) => {
                      const cell = c.cells.find((x) => x.id === rid);
                      if (!cell) return <td key={c.supplierId} className="bone-muted">–</td>;
                      const field = cell.figure ? fieldOf(rid) : null;
                      const byPerson = field !== null && checksOf.get(c.supplierId)?.[field] === "person";
                      return (
                        <td key={c.supplierId} className="num" data-state={cell.state}>
                          {cell.figure ? (
                            <button
                              type="button"
                              className="ex-cell"
                              aria-label={`${rowLabel(rid)} for ${c.name}: ${cell.display}. Show source`}
                              aria-expanded={picked?.cell === cell}
                              aria-controls={picked?.cell === cell ? "figure-source" : undefined}
                              onClick={(event) => {
                                sourceTrigger.current = event.currentTarget;
                                setPicked({ cell, supplier: c.name });
                              }}
                            >
                              {cell.display}
                            </button>
                          ) : (
                            <span className={cell.state === "not_quoted" || cell.state === "no_rate" || cell.state === "unverified" ? "ex-warn" : "bone-muted"}>{cell.display}</span>
                          )}
                          {field && !byPerson ? <> <AIBadge detail={`${rowLabel(rid)} for ${c.name}, read from the quote by AI`} /></> : null}
                          {byPerson ? <span className="bone-muted"> (entered by you)</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="bone-muted ex-small">Goods, duty and totals are calculated from quote figures and workspace rates.</p>
        </section>
        <div className="ex-detail-grid">
          <section className="bone-card" aria-labelledby="quote-flags">
            <h2 id="quote-flags">Quote flags</h2>
            {analysis.flags.length === 0 ? <StateNotice state="empty">No flags.</StateNotice> : (
              <ul>
                {analysis.flags.map((f, i) => (
                  <li key={i}><strong>{KIND_TEXT[f.kind] ?? f.kind}</strong> · {names[f.supplierId]}: {flagText(f.kind, f.detail)}</li>
                ))}
              </ul>
            )}
          </section>
          <section className="bone-card" aria-labelledby="shortlist">
            <h2 id="shortlist">Shortlist</h2>
            {items.length === 0 ? <StateNotice state="empty">No supplier qualified for automatic shortlisting (every one has a gap, an unverified figure or an injection warning).</StateNotice> : (
              <ul>
                {items.map((item) => (
                  <li key={item}>
                    {item}: {shortlist[item] ? <strong>{names[shortlist[item]!] ?? shortlist[item]}</strong> : <span className="bone-muted">no preferred supplier</span>}{" "}
                    {analysis.best[item] && shortlist[item] !== analysis.best[item] ? <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${encodeURIComponent(id)}/shortlist`, { type: "set", item, supplierId: analysis.best[item] }), `Marked ${names[analysis.best[item]!]} for ${item}.`)}>Prefer {names[analysis.best[item]!]}</button> : null}
                  </li>
                ))}
              </ul>
            )}
            <p>
              <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${encodeURIComponent(id)}/shortlist/undo`), "Undone. The shortlist is back to how it was.")}>Undo last shortlist change</button>
            </p>
          </section>
        </div>
        <section className="bone-card" aria-labelledby="clarifications">
          <h2 id="clarifications">Supplier clarifications</h2>
          {askable.length === 0 ? <StateNotice state="empty">No supplier left out anything it can be asked for.</StateNotice> : (
            <ul>
              {askable.map((s) => (
                <li key={s.supplierId}>
                  {s.supplier} did not quote: {s.askable.join("; ")}.{" "}
                  <button type="button" className="bone-button" onClick={() => void act(() => send("POST", `/api/exhume/comparisons/${encodeURIComponent(id)}/clarify`, { supplierId: s.supplierId }), `Draft ready for ${s.supplier}. Review and approve it in the demo Outbox.`)}>Draft a clarification email</button>
                </li>
              ))}
            </ul>
          )}
          {note ? <p role="status">{note} {note.startsWith("Draft") ? <a href="/outbox">Open the Outbox</a> : null}</p> : null}
          {error ? <StateNotice state="error">{error}</StateNotice> : null}
        </section>
        <section className="bone-card" aria-labelledby="assumptions">
          <h2 id="assumptions">Rates and assumptions</h2>
          <p className="bone-muted">Rates come from this workspace&rsquo;s settings. Rows marked demo are demo rates, not live.</p>
          {analysis.view.assumptions.fx.length + analysis.view.assumptions.duty.length + analysis.view.assumptions.local.length === 0 ? <StateNotice state="empty">No rates were needed.</StateNotice> : null}
          <ul>
            {analysis.view.assumptions.fx.map((r) => <li key={r.currency}>1 {r.currency} = {rateText(r.rateMicro)} · {r.asOf} · {r.source}</li>)}
            {analysis.view.assumptions.duty.map((r) => <li key={r.category}>Duty on {r.category}: {percentText(r.rateBp)} of customs value · {r.asOf} · {r.source}</li>)}
            {analysis.view.assumptions.local.map((r) => <li key={r.name}>{r.name}: {r.basis === "fixed_kobo" ? `${formatNaira(r.amount)} fixed` : `${percentText(r.amount)} of goods`} · {r.asOf} · {r.source}</li>)}
          </ul>
          <p className="bone-muted">Duty is charged on goods plus any freight and insurance that were quoted. Included charges are not added twice.</p>
        </section>
        {!q.data.demo ? (
          <p><button type="button" className="bone-button" data-variant="danger" onClick={() => void remove()}>Delete this comparison</button> <span className="bone-muted">It removes the quotes, the figures and any supplier contact details.</span></p>
        ) : null}
      </div>
    </main>
  );
}
