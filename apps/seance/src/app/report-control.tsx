"use client";
// "Report a problem": on every screen, in the shared layout (Requirement 18). Sends a reason, the screen and an
// optional short note. It never sends what the student typed.
import { useState } from "react";
import { send } from "./_lib/client.ts";

const REASONS = [
  ["wrong_question", "A question or answer looks wrong"],
  ["wrong_mark", "My answer was marked wrongly"],
  ["unsafe_or_upsetting", "Something was unsafe or upsetting"],
  ["personal_details", "It asked for personal details"],
  ["not_working", "Something isn't working"],
  ["other", "Something else"],
] as const;

export function ReportControl() {
  const [reason, setReason] = useState<string>("wrong_question");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("sending");
    // Read at send time: the layout stays mounted as the student moves between screens.
    const path = window.location.pathname;
    const session = /^\/(?:room|scorecard)\/([^/]+)/.exec(path)?.[1];
    try {
      await send("POST", "/api/seance/report", { screen: path.split("/")[1] || "lobby", reason, ...(note.trim() ? { note: note.trim().slice(0, 300) } : {}), ...(session ? { session } : {}) });
      setState("sent");
      setNote("");
    } catch {
      setState("error");
    }
  };
  return (
    <details className="se-report" data-bone="report-problem">
      <summary>Report a problem</summary>
      <form onSubmit={submit} style={{ marginTop: "0.5rem" }}>
        <label className="bone-label" htmlFor="report-reason">What went wrong?</label>
        <select id="report-reason" className="bone-input" value={reason} onChange={(e) => setReason(e.target.value)}>
          {REASONS.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <label className="bone-label" htmlFor="report-note">Tell us more (optional, please don't include your name or contact details)</label>
        <input id="report-note" className="bone-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="bone-actions">
          <button type="submit" className="bone-button" data-variant="primary" disabled={state === "sending"}>Send report</button>
          {state === "sent" ? <span role="status">Thank you. We'll look at it.</span> : null}
          {state === "error" ? <span role="alert" className="bone-flag">The report didn't send. Please try again.</span> : null}
        </div>
      </form>
    </details>
  );
}
