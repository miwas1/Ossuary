// useTask's client (D-116, D-123): it follows a task to its end when the stream drops, and an answer for
// an earlier task never changes the screen. No DOM: the client takes fetch, EventSource and timers.
import { describe, expect, it } from "vitest";
import { createTaskClient, RETRY_MAX_MS, RETRY_MS, type EventSourceLike, type TaskState } from "./use-task.ts";

class FakeStream implements EventSourceLike {
  listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  closed = false;
  constructor(readonly url: string) {}
  addEventListener(type: string, l: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), l]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown = {}) {
    for (const l of this.listeners.get(type) ?? []) l({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
}

const view = (id: string, status: string) => ({ id, status, output: null, refusal: null, stop: null, error: null, approval: null, undoable: false, steps: 1, spendMicros: 0 });
const tick = () => new Promise((r) => setTimeout(r, 0));

function harness() {
  let state: TaskState | undefined;
  const streams: FakeStream[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const routes = new Map<string, () => Promise<Response> | Response>();
  const client = createTaskClient("", (fn) => void (state = fn(state ?? ({} as TaskState))), {
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(input)}`;
      const route = routes.get(key);
      if (!route) return Response.json({ error: "not found" }, { status: 404 });
      return route();
    }) as typeof fetch,
    eventSource: (url) => {
      const s = new FakeStream(url);
      streams.push(s);
      return s;
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: () => {},
  });
  return { client, streams, timers, routes, state: () => state! };
}

describe("useTask's client", () => {
  it("reopens a dropped stream with a growing wait until the task ends", async () => {
    const h = harness();
    h.routes.set("POST /api/tasks", () => Response.json({ id: "a" }, { status: 202 }));
    let status = "running";
    h.routes.set("GET /api/tasks/a", () => Response.json(view("a", status)));
    await h.client.start({ topic: "x" });
    expect(h.streams.map((s) => s.url)).toEqual(["/api/tasks/a/events"]);

    h.streams[0]!.emit("error");
    await tick();
    expect(h.streams[0]!.closed).toBe(true);
    expect(h.state().status).toBe("running");
    expect(h.timers.map((t) => t.ms)).toEqual([RETRY_MS]);
    h.timers[0]!.fn();
    expect(h.streams).toHaveLength(2);

    // It drops again before any progress: the wait doubles, and is capped.
    h.streams[1]!.emit("error");
    await tick();
    expect(h.timers.map((t) => t.ms)).toEqual([RETRY_MS, 2 * RETRY_MS]);
    for (let i = 0; i < 8; i++) {
      h.timers.at(-1)!.fn();
      h.streams.at(-1)!.emit("error");
      await tick();
    }
    expect(h.timers.at(-1)!.ms).toBe(RETRY_MAX_MS);

    // The task finishes while the stream is down: the row says so, and nothing reopens.
    status = "completed";
    const before = h.timers.length;
    h.timers.at(-1)!.fn();
    h.streams.at(-1)!.emit("error");
    await tick();
    expect(h.state()).toMatchObject({ status: "completed", view: { id: "a", status: "completed" } });
    expect(h.timers).toHaveLength(before);
  });

  it("ignores the answer for a task that is no longer the current one", async () => {
    const h = harness();
    let made = 0;
    h.routes.set("POST /api/tasks", () => Response.json({ id: ++made === 1 ? "a" : "b" }, { status: 202 }));
    let releaseA = () => {};
    h.routes.set("GET /api/tasks/a", () => new Promise<Response>((r) => (releaseA = () => r(Response.json(view("a", "completed"))))));
    h.routes.set("GET /api/tasks/b", () => Response.json(view("b", "running")));

    await h.client.start({ topic: "a" });
    h.streams[0]!.emit("done", { status: "completed" }); // A's refresh is now in flight
    await tick();
    await h.client.start({ topic: "b" });
    releaseA();
    await tick();
    expect(h.state()).toMatchObject({ id: "b", status: "queued", view: null });

    // A's old stream can't write into B's screen either.
    h.streams[0]!.emit("delta", { step: "write", text: "from a" });
    h.streams[1]!.emit("delta", { step: "write", text: "from b" });
    expect(h.state().text).toBe("from b");
  });

  it("drops a start that a newer start or a reset replaced", async () => {
    const h = harness();
    let answer = (_: Response) => {};
    h.routes.set("POST /api/tasks", () => new Promise<Response>((r) => (answer = r)));
    const first = h.client.start({ topic: "slow" });
    h.client.reset();
    answer(Response.json({ id: "late" }, { status: 202 }));
    await first;
    expect(h.state()).toMatchObject({ status: "idle", id: null });
    expect(h.streams).toHaveLength(0);
  });
});
