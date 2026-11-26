"use client";
// useTask: one task from the browser, over the web runtime's routes (D-116, D-123). Start it, follow
// its stream, and approve, reject, stop, undo or rate it. A page with its own layout uses this hook;
// TaskScreen is the ready-made screen built on it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProgressStep } from "./progress-tracker.tsx";

export interface TaskView {
  id: string;
  status: string;
  output: unknown;
  refusal: { kind: string; action?: string; categories?: string[] } | null;
  stop: { kind: string; scope: string } | null;
  error: { class: string; message: string } | null;
  approval: { id: string } | null;
  undoable: boolean;
  steps: number;
  spendMicros: number;
}

export interface PendingApproval {
  id: string;
  taskId: string;
  action: string;
  summary: string;
  reversible: boolean;
  external: boolean;
  preview: unknown;
}

export interface TaskState {
  /** idle, starting, then the task's status: queued, running, waiting, completed, stopped, failed or undone. */
  status: string;
  id: string | null;
  /** Text streamed by the step that is writing now. */
  text: string;
  steps: ProgressStep[];
  view: TaskView | null;
  approval: PendingApproval | null;
  /** A message for the person when a request failed. */
  problem: string | null;
}

const IDLE: TaskState = { status: "idle", id: null, text: "", steps: [], view: null, approval: null, problem: null };
const ACTIVE = new Set(["starting", "queued", "running"]);

async function call<T>(path: string, method = "GET", body?: unknown): Promise<{ ok: boolean; status: number; body: T }> {
  const res = await fetch(path, { method, credentials: "same-origin", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

/** Pure: the steps list after one stream event. A step that starts again (a new round) keeps one row. */
export function nextSteps(steps: readonly ProgressStep[], event: { type: "step"; step: string } | { type: "done"; status: string }): ProgressStep[] {
  if (event.type === "done") {
    const failed = event.status === "failed" || event.status === "stopped";
    return steps.map((s) => (s.status === "running" ? { ...s, status: failed ? "failed" : "done" } : s));
  }
  const settled = steps.map((s): ProgressStep => (s.status === "running" ? { ...s, status: "done" } : s));
  return settled.some((s) => s.name === event.step) ? settled.map((s) => (s.name === event.step ? { ...s, status: "running" } : s)) : [...settled, { name: event.step, status: "running" }];
}

export function useTask(base = "") {
  const [state, setState] = useState<TaskState>(IDLE);
  const source = useRef<EventSource | null>(null);
  const writer = useRef<string | null>(null);
  const close = () => {
    source.current?.close();
    source.current = null;
  };
  useEffect(() => close, []);

  const refresh = useCallback(
    async (id: string) => {
      const task = await call<TaskView>(`${base}/api/tasks/${id}`);
      if (!task.ok) return setState((s) => ({ ...s, status: "failed", problem: "This task can't be found any more." }));
      let approval: PendingApproval | null = null;
      if (task.body.approval) {
        const list = await call<{ approvals?: PendingApproval[] }>(`${base}/api/approvals`);
        approval = list.body.approvals?.find((a) => a.id === task.body.approval!.id) ?? null;
      }
      setState((s) => ({ ...s, status: task.body.status, view: task.body, approval }));
    },
    [base],
  );

  const follow = useCallback(
    (id: string) => {
      close();
      const es = new EventSource(`${base}/api/tasks/${id}/events`);
      source.current = es;
      es.addEventListener("status", (e) => {
        const { status } = JSON.parse((e as MessageEvent<string>).data) as { status: string };
        setState((s) => ({ ...s, status }));
      });
      es.addEventListener("step", (e) => {
        const { step } = JSON.parse((e as MessageEvent<string>).data) as { step: string };
        // A step that writes again (a new round) starts its text again.
        const again = writer.current === step;
        setState((s) => ({ ...s, steps: nextSteps(s.steps, { type: "step", step }), text: again ? "" : s.text }));
      });
      es.addEventListener("delta", (e) => {
        const { step, text } = JSON.parse((e as MessageEvent<string>).data) as { step: string; text: string };
        writer.current = step;
        setState((s) => ({ ...s, text: s.text + text }));
      });
      es.addEventListener("done", (e) => {
        const { status } = JSON.parse((e as MessageEvent<string>).data) as { status: string };
        close();
        setState((s) => ({ ...s, steps: nextSteps(s.steps, { type: "done", status }) }));
        void refresh(id);
      });
      es.onerror = () => {
        // The stream dropped: the task row still has the answer.
        close();
        void refresh(id);
      };
    },
    [base, refresh],
  );

  const start = useCallback(
    async (input: unknown) => {
      close();
      writer.current = null;
      setState({ ...IDLE, status: "starting" });
      const made = await call<{ id?: string; error?: string; issues?: string[] }>(`${base}/api/tasks`, "POST", { input });
      if (!made.ok || !made.body.id) return setState({ ...IDLE, problem: made.body.issues?.join("; ") ?? made.body.error ?? "The task couldn't be started." });
      setState((s) => ({ ...s, id: made.body.id!, status: "queued" }));
      follow(made.body.id);
    },
    [base, follow],
  );

  const decide = useCallback(
    async (decision: "approve" | "reject", reason?: string) => {
      const { id, approval } = state;
      if (!id || !approval) return;
      setState((s) => ({ ...s, approval: null, status: "queued" }));
      const res = await call(`${base}/api/approvals/${encodeURIComponent(approval.id)}/${decision}`, "POST", reason ? { reason } : {});
      if (!res.ok) return void refresh(id);
      follow(id);
    },
    [base, follow, refresh, state],
  );

  const act = useCallback(
    async (action: "stop" | "undo" | "feedback", body?: unknown) => {
      if (!state.id) return;
      await call(`${base}/api/tasks/${state.id}/${action}`, "POST", body ?? {});
      if (action === "undo") await refresh(state.id);
    },
    [base, refresh, state.id],
  );

  return {
    ...state,
    busy: ACTIVE.has(state.status),
    start,
    approve: () => decide("approve"),
    reject: (reason: string) => decide("reject", reason),
    stop: () => act("stop"),
    undo: () => act("undo"),
    feedback: (rating: 1 | -1, note?: string) => act("feedback", { rating, ...(note ? { note } : {}) }),
    reset: () => {
      close();
      setState(IDLE);
    },
  };
}
