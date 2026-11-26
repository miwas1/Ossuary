"use client";
// TaskScreen: a working first screen for an app whose input is one piece of text (D-123). Type, start,
// watch the answer arrive, see the second model's check, approve or reject an action, undo it, stop,
// and rate the result. Its props are plain data, so a server page can render it directly.
import { useId, useState, type ReactNode } from "react";
import { AIBadge } from "./ai-badge.tsx";
import { ApprovalCard } from "./approval-card.tsx";
import { FeedbackControl } from "./feedback-control.tsx";
import { ProgressTracker } from "./progress-tracker.tsx";
import { StateNotice } from "./state-notice.tsx";
import { StopButton } from "./stop-button.tsx";
import { useTask, type TaskView } from "./use-task.ts";

export interface TaskScreenProps {
  /** The input field's name in the task input, for example "subject". */
  field: string;
  label: string;
  placeholder?: string;
  submit?: string;
  /** A longer text box, for a pasted document. */
  multiline?: boolean;
  maxLength?: number;
  /** Where the finished text is in the task output, for example "candidate". The whole output is listed when omitted. */
  textPath?: string;
  /** Where a second model's verdict ({ pass, score, feedback }) is in the output, for example "verdict". */
  verdictPath?: string;
  /** Where the task routes are mounted; the site root by default. */
  base?: string;
}

const at = (value: unknown, path: string | undefined): unknown => (path ? path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), value) : undefined);

/** Pure: what to tell the person about a task that ended without a result. */
export function endedMessage(view: Pick<TaskView, "status" | "refusal" | "stop" | "error">): string | null {
  if (view.status === "undone") return "Undone. Nothing was kept.";
  if (view.status === "failed") return "Something went wrong and the task didn't finish. Nothing was changed. Try again.";
  if (view.status !== "stopped") return null;
  if (view.refusal?.kind === "rejected") return "You rejected the action, so nothing was done.";
  if (view.refusal?.kind === "forbidden") return "This app isn't allowed to take that action, so nothing was done.";
  if (view.refusal?.kind === "model_refused") return "The model declined this request.";
  if (view.refusal?.kind === "prohibited_content") return "The result was withheld because it broke the content rules.";
  if (view.stop?.kind === "user") return "Stopped. Nothing more will run.";
  if (view.stop?.scope === "workspace" || view.stop?.scope === "global") return "Today's usage limit has been reached. Try again tomorrow.";
  if (view.stop) return "The task reached its limit before it finished.";
  return "The task stopped.";
}

function Output({ value }: { value: unknown }): ReactNode {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return <p>{String(value)}</p>;
  return (
    <dl className="bone-dl">
      {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{typeof v === "object" && v !== null ? <pre style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(v, null, 2)}</pre> : String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TaskScreen({ field, label, placeholder, submit = "Start", multiline = false, maxLength = 500, textPath, verdictPath, base = "" }: TaskScreenProps) {
  const task = useTask(base);
  const [value, setValue] = useState("");
  const inputId = useId();
  const view = task.view;
  const finished = view?.status === "completed" || view?.status === "undone";
  const finalText = finished ? at(view?.output, textPath) : undefined;
  const text = typeof finalText === "string" ? finalText : task.text;
  const verdict = at(view?.output, verdictPath) as { pass?: boolean; feedback?: string } | undefined;
  const ended = view ? endedMessage(view) : null;

  return (
    <div data-bone="task-screen">
      <form
        className="bone-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim() && !task.busy) void task.start({ [field]: value.trim() });
        }}
      >
        <label className="bone-label" htmlFor={inputId}>
          {label}
        </label>
        {multiline ? (
          <textarea id={inputId} className="bone-input" rows={8} maxLength={maxLength} placeholder={placeholder} value={value} onChange={(e) => setValue(e.target.value)} required />
        ) : (
          <input id={inputId} className="bone-input" maxLength={maxLength} placeholder={placeholder} value={value} onChange={(e) => setValue(e.target.value)} required />
        )}
        <div className="bone-actions">
          <button type="submit" className="bone-button" data-variant="primary" disabled={task.busy || !value.trim()}>
            {submit}
          </button>
          {task.busy ? <StopButton key={task.id ?? "new"} onStop={task.stop} /> : null}
        </div>
      </form>

      {task.problem ? <StateNotice state="error">{task.problem}</StateNotice> : null}
      {task.status === "starting" || (task.busy && task.steps.length === 0) ? <StateNotice state="loading">Starting…</StateNotice> : null}
      {task.steps.length > 0 && !finished ? <ProgressTracker steps={task.steps} /> : null}

      {text ? (
        <section className="bone-card" data-bone="task-output" aria-live="polite" aria-label="Result">
          <p style={{ whiteSpace: "pre-wrap" }}>{text}</p>
          <AIBadge detail="written by a model" />
          {finished && verdict && typeof verdict.pass === "boolean" ? (
            <p className="bone-muted">
              A second model checked this: {verdict.pass ? "it passed" : "it did not pass"}.{verdict.feedback ? ` ${verdict.feedback}` : ""}
            </p>
          ) : null}
        </section>
      ) : null}
      {finished && !textPath ? (
        <section className="bone-card" data-bone="task-output" aria-label="Result">
          <Output value={view?.output} />
          <AIBadge detail="produced by a model" />
        </section>
      ) : null}

      {task.approval ? (
        <ApprovalCard key={task.approval.id} title="Your approval is needed" summary={task.approval.summary} reversible={task.approval.reversible} onApprove={task.approve} onReject={task.reject} />
      ) : null}
      {ended ? <StateNotice state={view?.status === "failed" ? "error" : "empty"}>{ended}</StateNotice> : null}

      {view?.status === "completed" ? (
        <div className="bone-actions">
          {view.undoable ? (
            <button type="button" className="bone-button" onClick={() => void task.undo()}>
              Undo
            </button>
          ) : null}
          <FeedbackControl key={view.id} onFeedback={(rating) => task.feedback(rating)} />
        </div>
      ) : null}
    </div>
  );
}
