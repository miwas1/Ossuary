"use client";
// Outbox: drafted clarification emails wait here for approval. Approved ones land in this demo outbox: nothing is sent.
// The drafts come from a template in code, not from a model, so they carry no AI badge.
import { ActionPreview, PageHeading, StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import { send, useJson } from "../_lib/client.ts";

interface Row { id: string; supplierId: string; to: string | null; subject: string; body: string; status: "drafted" | "approved" | "delivered_to_demo_outbox" | "rejected"; createdAt: string }
const STATUS: Record<Row["status"], string> = { drafted: "Waiting for your approval", approved: "Approved", delivered_to_demo_outbox: "Delivered to the demo outbox (nothing was sent)", rejected: "Rejected" };

export default function OutboxPage() {
  const q = useJson<{ outbox: Row[] }>("/api/exhume/outbox");
  const [error, setError] = useState<string | null>(null);
  const decide = async (id: string, what: "approve" | "reject") => {
    setError(null);
    try {
      await send("POST", `/api/exhume/outbox/${encodeURIComponent(id)}/${what}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
    q.reload(); // a draft decided elsewhere first shows its real state
  };
  return (
    <main>
      <PageHeading label="Supplier correspondence" title="Outbox">
        <p>Review clarification drafts for missing quote figures. Approved drafts stay in this demo outbox. No emails are sent.</p>
      </PageHeading>
      <div className="bone-app-stack">
        {q.state === "loading" ? <StateNotice state="loading" /> : null}
        {q.state === "error" ? <StateNotice state="error">{q.message}</StateNotice> : null}
        {q.state === "ready" && q.data.outbox.length === 0 ? <section className="bone-card"><h2>No drafts yet</h2><p className="bone-muted">Open a comparison and choose “Draft a clarification email” beside a supplier with missing figures.</p><a className="bone-button" href="/#examples">Browse comparisons</a></section> : null}
        {error ? <StateNotice state="error">{error}</StateNotice> : null}
        {q.state === "ready" ? q.data.outbox.map((r) => (
          <section key={r.id} className="bone-card ex-email" aria-label={r.subject}>
            <header className="ex-section-head"><h2>{r.subject}</h2><span className="ex-status" data-status={r.status}>{STATUS[r.status]}</span></header>
            <p className="bone-muted">To: {r.to ?? "(no address on the quote)"}</p>
            <pre className="ex-pre">{r.body}</pre>
            {r.status === "drafted" ? (
              <>
                <ActionPreview action="Deliver this email to the demo outbox" target={r.to ?? "the supplier contact"} reversible={false} onConfirm={() => decide(r.id, "approve")} />
                <button type="button" className="bone-button" data-variant="danger" onClick={() => void decide(r.id, "reject")}>Reject this draft</button>
              </>
            ) : null}
          </section>
        )) : null}
      </div>
    </main>
  );
}
