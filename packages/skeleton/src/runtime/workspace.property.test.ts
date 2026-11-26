import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAppServer } from "../app-server.ts";
import { browser, echoProvider, InputSchema, webApp } from "./__tests__/app.ts";

// What a visitor can do. `target` picks any task or approval made so far, their own or someone else's.
const op = fc.record({
  who: fc.nat({ max: 2 }),
  target: fc.nat(),
  type: fc.constantFrom("create", "read", "events", "approvals", "approve", "reject", "undo", "stop", "feedback", "work"),
});

describe("workspace isolation", { timeout: 600_000 }, () => {
  // Feature: 03-skeleton-hardening, Property P3-6: A workspace never sees another workspace's tasks or approvals
  it("P3-6: no response to one workspace names a task or approval of another", async () => {
    const app = webApp();
    const server = createAppServer({ app: () => app, fakeProvider: echoProvider, input: InputSchema, env: { WORKSPACE_SECRET: "a-long-test-secret" }, autoStart: false });
    const visitors = [browser(server.handle), browser(server.handle), browser(server.handle)];
    // Everything made so far, across runs: later runs probe earlier runs' tasks too.
    const tasks: { id: string; owner: number }[] = [];
    const approvals: { id: string; owner: number }[] = [];

    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 10 }), async (ops) => {
        for (const o of ops) {
          const me = visitors[o.who]!;
          const task = tasks.length ? tasks[o.target % tasks.length] : undefined;
          const approval = approvals.length ? approvals[o.target % approvals.length] : undefined;
          let res: Response | undefined;
          let expectOwner: number | undefined;
          if (o.type === "create") {
            const made = await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: `secret of visitor ${o.who}` } });
            if (made.status === 202) tasks.push({ id: made.body.id, owner: o.who });
            continue;
          } else if (o.type === "work") {
            while (await server.worker().tick());
            for (const [who, v] of visitors.entries()) {
              const list = (await v.json<{ approvals: { id: string }[] }>("GET", "/api/approvals")).body.approvals;
              for (const a of list) if (!approvals.some((x) => x.id === a.id)) approvals.push({ id: a.id, owner: who });
            }
            continue;
          } else if (o.type === "approvals") {
            res = await me.request("GET", "/api/approvals");
          } else if (o.type === "approve" || o.type === "reject") {
            if (!approval) continue;
            expectOwner = approval.owner;
            res = await me.request("POST", `/api/approvals/${encodeURIComponent(approval.id)}/${o.type}`);
          } else {
            if (!task) continue;
            expectOwner = task.owner;
            const path = `/api/tasks/${task.id}${o.type === "read" ? "" : `/${o.type}`}`;
            res = await me.request(o.type === "read" || o.type === "events" ? "GET" : "POST", path, o.type === "feedback" ? { rating: 1 } : undefined);
          }
          // Someone else's task or approval is a 404, exactly as if it didn't exist.
          if (expectOwner !== undefined && expectOwner !== o.who) expect(res.status).toBe(404);
          const body = res.headers.get("content-type")?.includes("event-stream") ? await readSome(res) : await res.text();
          for (const t of tasks) if (t.owner !== o.who) expect(body).not.toContain(t.id);
          for (const a of approvals) if (a.owner !== o.who) expect(body).not.toContain(a.id);
          for (const other of [0, 1, 2]) if (other !== o.who) expect(body).not.toContain(`secret of visitor ${other}`);
        }
      }),
      { numRuns: 100 },
    );
    await server.close();
  });
});

/** The first part of an event stream, without waiting for a task that may never run. */
async function readSome(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const first = await Promise.race([reader.read(), new Promise<{ value?: Uint8Array }>((r) => setTimeout(() => r({}), 50))]);
  await reader.cancel();
  return first.value ? new TextDecoder().decode(first.value) : "";
}
