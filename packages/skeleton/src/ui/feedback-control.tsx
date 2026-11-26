"use client";
// Feedback in one click, on every surface (UX-09, OPS-07).
import { useState } from "react";

export function FeedbackControl({ onFeedback, question = "Was this useful?" }: { onFeedback?: (rating: 1 | -1) => void | Promise<void>; question?: string }) {
  const [sent, setSent] = useState<1 | -1 | null>(null);
  const send = (rating: 1 | -1) => {
    setSent(rating);
    void onFeedback?.(rating);
  };
  return (
    <div className="bone-actions" data-bone="feedback-control" role="group" aria-label={question}>
      <span>{question}</span>
      {sent === null ? (
        <>
          <button type="button" className="bone-button" aria-label="Yes, this was useful" onClick={() => send(1)}>
            <span aria-hidden="true">👍</span> Yes
          </button>
          <button type="button" className="bone-button" aria-label="No, this was not useful" onClick={() => send(-1)}>
            <span aria-hidden="true">👎</span> No
          </button>
        </>
      ) : (
        <span role="status">Thanks, your feedback was recorded.</span>
      )}
    </div>
  );
}
