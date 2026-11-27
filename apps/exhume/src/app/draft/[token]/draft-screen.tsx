"use client";
// An approval link from the MCP tool draft_clarification. It names one drafted email and lets whoever holds it read
// that draft and approve or reject it, and nothing else; it expires. Approving delivers it to the demo outbox only.
import { ActionPreview, StateNotice } from "@ossuary/skeleton/ui";
import { useState } from "react";
import { send, useJson } from "../../_lib/client.ts";

interface Linked { draft: { subject: string; body: string; to: string | null; status: "drafted" | "approved" | "delivered_to_demo_outbox" | "rejected"; createdAt: string }; expiresAt: string }
const STATUS: Record<Linked["draft"]["status"], string> = { drafted: "Waiting for your approval", approved: "Approved", delivered_to_demo_outbox: "Approved and delivered to the demo outbox (nothing was sent)", rejected: "Rejected" };

export function DraftScreen({ token }: { token: string }) {
  const url = `/api/exhume/drafts/${encodeURIComponent(token)}`;
  const q = useJson<Linked>(url);
  const [error, setError] = useState<string | null>(null);
  if (q.state === "loading") return <StateNotice state="loading">Loading the draft…</StateNotice>;
  if (q.state === "error") return <main><h1>Approve a draft</h1><StateNotice state="error">{q.message}</StateNotice></main>;
  const { draft, expiresAt } = q.data;
  const decide = async (what: "approve" | "reject") => {
    setError(null);
    try {
      await send("POST", `${url}/${what}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
    q.reload();
  };
  return (
    <main>
      <h1>Approve a draft <span className="bone-badge">Demo outbox: nothing is sent</span></h1>
      <p className="bone-muted">A tool connected to Exhume over MCP asked for this email to a supplier. This link lets you read it and approve or reject it, and nothing else. It works until {new Date(expiresAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. The draft is written from a template, not by a model.</p>
      <section className="bone-card" aria-label={draft.subject}>
        <h2>{draft.subject}</h2>
        <p className="bone-muted">To: {draft.to ?? "(no address on the quote)"} · {STATUS[draft.status]}</p>
        <pre className="ex-pre">{draft.body}</pre>
        {draft.status === "drafted" ? (
          <>
            <ActionPreview action="Deliver this email to the demo outbox" target={draft.to ?? "the supplier contact"} reversible={false} onConfirm={() => decide("approve")} />
            <button type="button" className="bone-button" data-variant="danger" onClick={() => void decide("reject")}>Reject this draft</button>
          </>
        ) : null}
      </section>
      {error ? <StateNotice state="error">{error}</StateNotice> : null}
    </main>
  );
}
