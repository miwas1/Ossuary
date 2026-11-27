"use client";
// useTask: one task from the browser, over the web runtime's routes (D-116, D-123). Start it, follow
// its stream, and approve, reject, stop, undo or rate it. A page with its own layout uses this hook;
// TaskScreen is the ready-made screen built on it. The work is done by createTaskClient, which has no
// React in it, so its reconnects and its handling of stale responses can be tested on their own.
import { useEffect, useMemo, useState } from "react";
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

/** Pure: the steps list after one stream event. A step that starts again (a new round) keeps one row. */
export function nextSteps(steps: readonly ProgressStep[], event: { type: "step"; step: string } | { type: "done"; status: string }): ProgressStep[] {
  if (event.type === "done") {
    const failed = event.status === "failed" || event.status === "stopped";
    return steps.map((s) => (s.status === "running" ? { ...s, status: failed ? "failed" : "done" } : s));
  }
  const settled = steps.map((s): ProgressStep => (s.status === "running" ? { ...s, status: "done" } : s));
  return settled.some((s) => s.name === event.step) ? settled.map((s) => (s.name === event.step ? { ...s, status: "running" } : s)) : [...settled, { name: event.step, status: "running" }];
}

/** The part of EventSource the client uses. */
export interface EventSourceLike {
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void): void;
  close(): void;
}

export interface TaskClientDeps {
  fetch: typeof fetch;
  eventSource(url: string): EventSourceLike;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The first wait before a dropped stream is opened again; each failure doubles it, up to RETRY_MAX_MS. */
export const RETRY_MS = 1_000;
export const RETRY_MAX_MS = 15_000;

type Update = (fn: (s: TaskState) => TaskState) => void;

/**
 * One task's client, without React: `update` receives every state change. Only the task it follows now
 * (`current`) may change the state; an answer that arrives for an earlier task is dropped.
 */
export function createTaskClient(base: string, update: Update, deps: Partial<TaskClientDeps> = {}) {
  const d: TaskClientDeps = {
    fetch: (input, init) => fetch(input, init),
    eventSource: (url) => new EventSource(url) as unknown as EventSourceLike,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    ...deps,
  };
  let current: string | null = null;
  let starts = 0;
  let source: EventSourceLike | null = null;
  let retry: unknown;
  let failures = 0;
  let writer: string | null = null;

  async function call<T>(path: string, method = "GET", body?: unknown): Promise<{ ok: boolean; status: number; body: T }> {
    try {
      const res = await d.fetch(path, { method, credentials: "same-origin", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
      return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as T };
    } catch {
      return { ok: false, status: 0, body: {} as T }; // offline or the server is restarting
    }
  }

  function close() {
    source?.close();
    source = null;
    if (retry !== undefined) d.clearTimeout(retry);
    retry = undefined;
  }

  /** Read the task row. Returns its status, or undefined when it couldn't be read or the task is no longer current. */
  async function refresh(id: string): Promise<string | undefined> {
    const task = await call<TaskView>(`${base}/api/tasks/${id}`);
    if (current !== id) return undefined;
    if (task.status === 404) {
      update((s) => ({ ...s, status: "failed", problem: "This task can't be found any more." }));
      return "failed";
    }
    if (!task.ok) return undefined;
    let approval: PendingApproval | null = null;
    if (task.body.approval) {
      const list = await call<{ approvals?: PendingApproval[] }>(`${base}/api/approvals`);
      if (current !== id) return undefined;
      approval = list.body.approvals?.find((a) => a.id === task.body.approval!.id) ?? null;
    }
    update((s) => ({ ...s, status: task.body.status, view: task.body, approval }));
    return task.body.status;
  }

  function follow(id: string) {
    close();
    const es = d.eventSource(`${base}/api/tasks/${id}/events`);
    source = es;
    const mine = () => source === es && current === id;
    const data = <T>(e: MessageEvent<string>) => JSON.parse(e.data) as T;
    es.addEventListener("status", (e) => {
      if (!mine()) return;
      const { status } = data<{ status: string }>(e);
      update((s) => ({ ...s, status }));
    });
    es.addEventListener("step", (e) => {
      if (!mine()) return;
      failures = 0;
      const { step } = data<{ step: string }>(e);
      // A step that writes again (a new round) starts its text again.
      const again = writer === step;
      update((s) => ({ ...s, steps: nextSteps(s.steps, { type: "step", step }), text: again ? "" : s.text }));
    });
    es.addEventListener("delta", (e) => {
      if (!mine()) return;
      failures = 0;
      const { step, text } = data<{ step: string; text: string }>(e);
      writer = step;
      update((s) => ({ ...s, text: s.text + text }));
    });
    es.addEventListener("done", (e) => {
      if (!mine()) return;
      const { status } = data<{ status: string }>(e);
      close();
      update((s) => ({ ...s, steps: nextSteps(s.steps, { type: "done", status }) }));
      void refresh(id);
    });
    es.addEventListener("error", () => {
      if (!mine()) return;
      // The stream dropped. The task row says where the task is; while it is still going, the stream is
      // opened again after a wait that doubles with each failure, so a lasting outage polls the row slowly.
      close();
      void refresh(id).then((status) => {
        if (current !== id || source !== null || retry !== undefined) return;
        if (status !== undefined && !ACTIVE.has(status)) return;
        const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures++);
        retry = d.setTimeout(() => {
          retry = undefined;
          if (current === id && source === null) follow(id);
        }, wait);
      });
    });
  }

  return {
    async start(input: unknown) {
      const ticket = ++starts;
      close();
      current = null;
      writer = null;
      failures = 0;
      update(() => ({ ...IDLE, status: "starting" }));
      const made = await call<{ id?: string; error?: string; issues?: string[] }>(`${base}/api/tasks`, "POST", { input });
      if (ticket !== starts) return; // another start, or a reset, came after this one
      if (!made.ok || !made.body.id) return update(() => ({ ...IDLE, problem: made.body.issues?.join("; ") ?? made.body.error ?? "The task couldn't be started." }));
      const id = made.body.id;
      current = id;
      update((s) => ({ ...s, id, status: "queued" }));
      follow(id);
    },
    async decide(approvalId: string, decision: "approve" | "reject", reason?: string) {
      const id = current;
      if (!id) return;
      update((s) => ({ ...s, approval: null, status: "queued" }));
      const res = await call(`${base}/api/approvals/${encodeURIComponent(approvalId)}/${decision}`, "POST", reason ? { reason } : {});
      if (current !== id) return;
      if (!res.ok) return void refresh(id);
      failures = 0;
      follow(id);
    },
    async act(action: "stop" | "undo" | "feedback", body?: unknown) {
      const id = current;
      if (!id) return;
      await call(`${base}/api/tasks/${id}/${action}`, "POST", body ?? {});
      if (action === "undo") await refresh(id);
    },
    reset() {
      starts++;
      close();
      current = null;
      update(() => IDLE);
    },
    /** Let go of the stream and any timer, as on unmount; the client can still start again. */
    close,
  };
}

export function useTask(base = "") {
  const [state, setState] = useState<TaskState>(IDLE);
  const client = useMemo(() => createTaskClient(base, setState), [base]);
  useEffect(() => () => client.close(), [client]);
  const decide = (decision: "approve" | "reject", reason?: string) => (state.approval ? client.decide(state.approval.id, decision, reason) : Promise.resolve());

  return {
    ...state,
    busy: ACTIVE.has(state.status),
    start: client.start,
    approve: () => decide("approve"),
    reject: (reason: string) => decide("reject", reason),
    stop: () => client.act("stop"),
    undo: () => client.act("undo"),
    feedback: (rating: 1 | -1, note?: string) => client.act("feedback", { rating, ...(note ? { note } : {}) }),
    reset: client.reset,
  };
}
