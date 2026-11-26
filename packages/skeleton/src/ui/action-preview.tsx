"use client";
// What will happen, to what, and whether it can be undone; Undo once a reversible action is done
// (UX-02, UX-05, framework §11 A2).
import { useState } from "react";

export interface ActionPreviewProps {
  action: string;
  target: string;
  reversible: boolean;
  /** Where the action stands; "done" shows Undo for reversible actions. */
  status?: "proposed" | "done" | "undone";
  onConfirm?: () => void | Promise<void>;
  onUndo?: () => void | Promise<void>;
}

export function ActionPreview({ action, target, reversible, status = "proposed", onConfirm, onUndo }: ActionPreviewProps) {
  const [now, setNow] = useState(status);
  return (
    <section className="bone-card" data-bone="action-preview" aria-label={`Action preview: ${action}`}>
      <dl className="bone-dl">
        <dt>What will happen</dt>
        <dd>{action}</dd>
        <dt>To what</dt>
        <dd>{target}</dd>
        <dt>Can it be undone?</dt>
        <dd>{reversible ? "Yes" : "No: this needs your approval first"}</dd>
      </dl>
      <div className="bone-actions" aria-live="polite">
        {now === "proposed" ? (
          <button
            type="button"
            className="bone-button"
            data-variant="primary"
            onClick={() => {
              setNow("done");
              void onConfirm?.();
            }}
          >
            {reversible ? "Do it" : "Approve and do it"}
          </button>
        ) : null}
        {now === "done" ? <span role="status">Done: {action}, on {target}.</span> : null}
        {now === "done" && reversible ? (
          <button
            type="button"
            className="bone-button"
            onClick={() => {
              setNow("undone");
              void onUndo?.();
            }}
          >
            Undo
          </button>
        ) : null}
        {now === "undone" ? <span role="status">Undone. Nothing changed.</span> : null}
      </div>
    </section>
  );
}
