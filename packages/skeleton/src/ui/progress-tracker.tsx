// Progress for anything longer than a few seconds: each step and where it stands (UX-07).
import { StateNotice, type ViewState } from "./state-notice.tsx";

export interface ProgressStep {
  name: string;
  status: "pending" | "running" | "done" | "failed";
}

const WORD = { pending: "Waiting", running: "Running", done: "Done", failed: "Failed" } as const;
const MARK = { pending: "○", running: "◐", done: "●", failed: "✕" } as const;

export function ProgressTracker({ steps, state = "ready", label = "Progress" }: { steps: readonly ProgressStep[]; state?: ViewState; label?: string }) {
  if (state !== "ready") return <StateNotice state={state} />;
  if (steps.length === 0) return <StateNotice state="empty">No steps yet.</StateNotice>;
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <section className="bone-card" data-bone="progress-tracker" aria-label={label}>
      <p>
        <progress max={steps.length} value={done} aria-label={`${done} of ${steps.length} steps done`} /> {done} of {steps.length} steps done
      </p>
      <ol className="bone-progress" aria-live="polite">
        {steps.map((s) => (
          <li key={s.name} data-status={s.status}>
            <span aria-hidden="true">{MARK[s.status]}</span>
            <span>
              {s.name}: {WORD[s.status]}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
