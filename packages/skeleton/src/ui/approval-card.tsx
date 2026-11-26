"use client";
// A person approves or rejects a proposed action; a rejection asks why (HAR-08, framework §11 A1).
import { useId, useState } from "react";

export interface ApprovalCardProps {
  title: string;
  summary: string;
  reversible: boolean;
  onApprove?: () => void | Promise<void>;
  onReject?: (reason: string) => void | Promise<void>;
}

export function ApprovalCard({ title, summary, reversible, onApprove, onReject }: ApprovalCardProps) {
  const [phase, setPhase] = useState<"open" | "rejecting" | "approved" | "rejected">("open");
  const [reason, setReason] = useState("");
  const reasonId = useId();
  return (
    <section className="bone-card" data-bone="approval-card" aria-label={`Approval needed: ${title}`}>
      <h3>{title}</h3>
      <p>{summary}</p>
      <p className="bone-muted">{reversible ? "This can be undone." : "This can't be undone."}</p>
      {phase === "approved" ? <p role="status">Approved.</p> : null}
      {phase === "rejected" ? <p role="status">Rejected: {reason}</p> : null}
      {phase === "rejecting" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason.trim()) return;
            setPhase("rejected");
            void onReject?.(reason.trim());
          }}
        >
          <label className="bone-label" htmlFor={reasonId}>
            Why are you rejecting it?
          </label>
          <input id={reasonId} className="bone-input" value={reason} onChange={(e) => setReason(e.target.value)} required />
          <div className="bone-actions">
            <button type="submit" className="bone-button" data-variant="danger">
              Reject with reason
            </button>
            <button type="button" className="bone-button" onClick={() => setPhase("open")}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {phase === "open" ? (
        <div className="bone-actions">
          <button
            type="button"
            className="bone-button"
            data-variant="primary"
            onClick={() => {
              setPhase("approved");
              void onApprove?.();
            }}
          >
            Approve
          </button>
          <button type="button" className="bone-button" data-variant="danger" onClick={() => setPhase("rejecting")}>
            Reject…
          </button>
        </div>
      ) : null}
    </section>
  );
}
