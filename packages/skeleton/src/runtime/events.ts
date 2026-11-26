// The per-task event channel (D-103, D-116): step starts and streamed deltas, for the SSE route.
// In-process only; the SSE handler also polls the task row, so a task run by another process still
// reports its status. Recent events are kept briefly, so a browser that connects just after a task
// started still sees its first deltas. Stop requests made in this process are kept here too, so the
// gateway can check one before every attempt without a database read.
export type TaskEvent =
  | { type: "status"; status: string }
  | { type: "step"; step: string; round: number }
  | { type: "delta"; step: string; text: string }
  | { type: "done"; status: string };

type Listener = (e: TaskEvent) => void;

interface Channel {
  listeners: Set<Listener>;
  history: TaskEvent[];
}

const STATE = Symbol.for("ossuary.taskEvents");
const MAX_HISTORY = 2_000;
const MAX_CHANNELS = 500;
const KEEP_AFTER_DONE_MS = 60_000;

interface State {
  channels: Map<string, Channel>;
  stops: Set<string>;
}

function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[STATE] ??= { channels: new Map(), stops: new Set() });
}

function channel(taskId: string): Channel {
  const { channels } = state();
  let c = channels.get(taskId);
  if (!c) {
    // The oldest channel goes first, so a busy process can't grow without bound.
    if (channels.size >= MAX_CHANNELS) channels.delete(channels.keys().next().value as string);
    c = { listeners: new Set(), history: [] };
    channels.set(taskId, c);
  }
  return c;
}

export function publish(taskId: string, event: TaskEvent): void {
  const c = channel(taskId);
  if (c.history.length < MAX_HISTORY) c.history.push(event);
  for (const l of c.listeners) {
    try {
      l(event);
    } catch {
      // A listener's failure never reaches the task that published.
    }
  }
  if (event.type === "done") {
    state().stops.delete(taskId);
    const t = setTimeout(() => {
      if (state().channels.get(taskId) === c && c.listeners.size === 0) state().channels.delete(taskId);
    }, KEEP_AFTER_DONE_MS);
    t.unref?.();
  }
}

/** Listen to a task's events, starting with the ones already published; returns the unsubscribe function. */
export function subscribe(taskId: string, listener: Listener): () => void {
  const c = channel(taskId);
  for (const e of [...c.history]) listener(e);
  c.listeners.add(listener);
  return () => void c.listeners.delete(listener);
}

/** A new run of a task starts a new stream: what an earlier run published is dropped. */
export function resetEvents(taskId: string): void {
  const c = state().channels.get(taskId);
  if (c) c.history = [];
}

export function requestStop(taskId: string): void {
  state().stops.add(taskId);
}

export function stopRequested(taskId: string): boolean {
  return state().stops.has(taskId);
}
