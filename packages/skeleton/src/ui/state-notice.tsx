// One way to show loading, empty and error states across the kit (UX-07).
import type { ReactNode } from "react";

export type ViewState = "loading" | "empty" | "error" | "ready";

export function StateNotice({ state, children }: { state: Exclude<ViewState, "ready">; children?: ReactNode }) {
  const text = children ?? (state === "loading" ? "Loading…" : state === "empty" ? "Nothing here yet." : "Something went wrong. Try again.");
  return (
    <div className="bone-state" data-bone="state-notice" data-state={state} role={state === "error" ? "alert" : "status"} aria-live="polite">
      {state === "loading" ? <span className="bone-spinner" aria-hidden="true" /> : null}
      <span>{text}</span>
    </div>
  );
}
