// The per-task event channel (D-103, D-116): status changes, step starts and streamed deltas, for the
// SSE route. In-process only; the SSE handler also polls the task row, so a task run by another
// process still reports its status.
export type TaskEvent =
  | { type: "status"; status: string }
  | { type: "step"; step: string; round: number }
  | { type: "delta"; step: string; text: string }
  | { type: "done"; status: string };

type Listener = (e: TaskEvent) => void;

const CHANNELS = Symbol.for("ossuary.taskEvents");
type Channels = Map<string, Set<Listener>>;

function channels(): Channels {
  const g = globalThis as unknown as Record<symbol, Channels | undefined>;
  return (g[CHANNELS] ??= new Map());
}

export function publish(taskId: string, event: TaskEvent): void {
  for (const l of channels().get(taskId) ?? []) {
    try {
      l(event);
    } catch {
      // A listener's failure never reaches the task that published.
    }
  }
}

/** Listen to a task's events; returns the unsubscribe function. */
export function subscribe(taskId: string, listener: Listener): () => void {
  const map = channels();
  const set = map.get(taskId) ?? new Set<Listener>();
  set.add(listener);
  map.set(taskId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) map.delete(taskId);
  };
}
