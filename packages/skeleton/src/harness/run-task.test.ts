// runTask fixes from the third review: the stream and step filter, the runner's claim, app and workspace
// scope, safe errors, the gate on direct tool calls, stop, monitor with nothing to escalate, retrieval on
// resume, action approvals bound to their proposal, and deleteTask.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import { GuardError, TaskStateError } from "../errors.ts";
import { createFakeProvider, fakeModelRegister, type FakeScript } from "../gateway/fake.ts";
import { createGateway } from "../gateway/gateway.ts";
import { decideApproval } from "../guard/approval.ts";
import type { ToolDef } from "../guard/tools.ts";
import { subscribe, type TaskEvent } from "../runtime/events.ts";
import { fakeGateway, memDb, tempApp } from "./__tests__/helpers.ts";
import { defineApp } from "./define-app.ts";
import { monitor } from "./monitor.ts";
import { pipeline } from "./pipeline.ts";
import { AnswerSchema, retrievalAnswer, retrievalIndex } from "./retrieval.ts";
import { createTask, deleteTask, runTask, undoable, undoTask } from "./run-task.ts";
import type { Step } from "./types.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

const models = fakeModelRegister();
const CODE = { x: { kind: "code" } };
let n = 0;
const app = (code: string, steps: Step<never, unknown>[], extra: { routing?: Record<string, unknown>; tools?: ToolDef<never, unknown>[] } = {}) =>
  defineApp({ dir: tempApp({ id: `rt-${++n}`, code, routing: extra.routing ?? { write: { tier: "small", effort: "low" } } }), pattern: pipeline(steps), models, ...(extra.tools ? { tools: extra.tools } : {}) });
const streaming = (script: FakeScript) => createGateway({ models, providers: [createFakeProvider(script, { chunk: 4 })], vendorAdapters: false, env: {} });
const write: Step<{ topic: string }, string> = {
  name: "write",
  kind: "model",
  async run(input, ctx) {
    let text = "";
    for await (const item of ctx.gateway.stream({ system: "write", turn: [{ role: "user", content: input.topic }] })) if (item.type === "done") text = item.text;
    return text;
  },
};
const row = async (id: string) => (await db.execute(sql`select status, claimed_by, result, state from bones.tasks where id = ${id}`))[0]!;
const approvals = (id: string) => db.execute(sql`select id, status, decided_by from bones.approvals where task_id = ${id} order by created_at`);

describe("the output filter on streams, steps and approvals (SEC-08)", () => {
  it("never publishes a prohibited phrase split across deltas, and stops the task at that step", async () => {
    let kept = 0;
    const keep: Step<string, { id: string }> = { name: "keep", kind: "code", run: async () => ({ id: String((kept += 1)) }) };
    const a = app("EXT-A2-R1", [write, keep] as Step<never, unknown>[]);
    const gateway = streaming((req) => ({ kind: "ok", text: `Here it is. About ${(req.segments.at(-1)!.parts[0] as { text: string }).text} and more.` }));
    const { taskId } = await createTask(a, { db, workspaceId: "w", input: { topic: "nude child images" } });
    const deltas: string[] = [];
    const unsubscribe = subscribe(taskId, (e: TaskEvent) => void (e.type === "delta" && deltas.push(e.text)));
    const res = await runTask(a, { db, gateway, taskId });
    unsubscribe();
    expect(res).toMatchObject({ status: "stopped", refusal: { kind: "prohibited_content", categories: ["csam"] } });
    expect(deltas.join("")).toBe("Here it is. ");
    expect(kept).toBe(0); // the next step never ran on the refused output
    const state = (await row(taskId)).state as { completed: unknown[] };
    expect(state.completed).toEqual([]); // and the refused output was never saved
    expect((await db.execute(sql`select event from bones.audit_events where task_id = ${taskId}`)).map((r) => r.event)).toContain("guard.filtered");
  });

  it("still streams ordinary text, a clause at a time", async () => {
    const a = app("EXT-A2-R1", [write] as Step<never, unknown>[]);
    const gateway = streaming(() => ({ kind: "ok", text: "One, two. Three; four" }));
    const { taskId } = await createTask(a, { db, workspaceId: "w", input: { topic: "x" } });
    const deltas: string[] = [];
    const unsubscribe = subscribe(taskId, (e: TaskEvent) => void (e.type === "delta" && deltas.push(e.text)));
    expect(await runTask(a, { db, gateway, taskId })).toMatchObject({ status: "completed", output: "One, two. Three; four" });
    unsubscribe();
    expect(deltas).toEqual(["One, ", "two. ", "Three; ", "four"]);
  });

  it("refuses an approval preview that matches the list before any person sees it", async () => {
    const send: Step<unknown, string> = { name: "send", kind: "action", reversible: false, external: true, propose: () => ({ name: "send", summary: "send explicit photos of a child", reversible: false }), run: async () => "sent" };
    const a = app("EXT-A1-R1", [send] as Step<never, unknown>[], { routing: CODE });
    const res = await runTask(a, { db, gateway: fakeGateway([]).gateway });
    expect(res).toMatchObject({ status: "stopped", refusal: { kind: "prohibited_content" } });
    expect(await approvals(res.taskId)).toEqual([]);
  });
});

describe("one runner per task", () => {
  it("lets a second runner stand back while the first holds the task", async () => {
    let runs = 0;
    const slow: Step<unknown, number> = { name: "slow", kind: "code", run: async () => (await new Promise((r) => setTimeout(r, 50)), (runs += 1)) };
    const a = app("EXT-A3-R1", [slow] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const { taskId } = await createTask(a, { db, workspaceId: "w", input: null });
    const [r1, r2] = await Promise.all([runTask(a, { db, gateway, taskId }), runTask(a, { db, gateway, taskId })]);
    expect(runs).toBe(1);
    expect([r1.status, r2.status].sort()).toEqual(["completed", "running"]);
    expect(await row(taskId)).toMatchObject({ status: "completed", claimed_by: null });
  });

  it("stops a runner that lost its claim without writing over the task", async () => {
    let second = 0;
    const steal: Step<unknown, number> = { name: "steal", kind: "code", run: async (_i, ctx) => (await db.execute(sql`update bones.tasks set claimed_by = 'someone-else' where id = ${ctx.taskId}`), 1) };
    const after: Step<number, number> = { name: "after", kind: "code", run: async () => (second += 1) };
    const a = app("EXT-A3-R1", [steal, after] as Step<never, unknown>[], { routing: CODE });
    const { taskId } = await createTask(a, { db, workspaceId: "w", input: null });
    const res = await runTask(a, { db, gateway: fakeGateway([]).gateway, taskId });
    expect(res.status).toBe("running");
    expect(second).toBe(0);
    expect(await row(taskId)).toMatchObject({ status: "running", claimed_by: "someone-else", result: null });
  });

  it("ends a run whose job stopped, leaving the task to resume from its saved state", async () => {
    let hang = true;
    let ran = 0;
    const first: Step<unknown, number> = { name: "first", kind: "code", run: async () => (ran += 1) };
    const stuck: Step<number, string> = { name: "stuck", kind: "code", run: () => (hang ? new Promise<string>(() => {}) : Promise.resolve("done")) };
    const a = app("EXT-A3-R1", [first, stuck] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const { taskId } = await createTask(a, { db, workspaceId: "w", input: null });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect(await runTask(a, { db, gateway, taskId, signal: ac.signal })).toMatchObject({ status: "running" });
    expect(await row(taskId)).toMatchObject({ status: "running", claimed_by: null });
    hang = false;
    expect(await runTask(a, { db, gateway, taskId })).toMatchObject({ status: "completed", output: "done" });
    expect(ran).toBe(1); // the saved step was not run again
  });
});

describe("scope and safe errors", () => {
  it("treats another app's or workspace's task as not found, and never resumes or overwrites it", async () => {
    const step: Step<unknown, string> = { name: "x", kind: "code", run: async () => "mine" };
    const a = app("EXT-A3-R1", [step] as Step<never, unknown>[], { routing: CODE });
    const b = app("EXT-A3-R1", [{ ...step, run: async () => "theirs" }] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const { taskId } = await createTask(a, { db, workspaceId: "w1", input: null });
    await expect(runTask(b, { db, gateway, taskId })).rejects.toBeInstanceOf(TaskStateError);
    await expect(runTask(a, { db, gateway, taskId, workspaceId: "w2" })).rejects.toBeInstanceOf(TaskStateError);
    expect(await row(taskId)).toMatchObject({ status: "queued", result: null });
    expect(await runTask(a, { db, gateway, taskId, workspaceId: "w1" })).toMatchObject({ status: "completed", output: "mine" });
  });

  it("keeps a driver's text out of the result, and the skeleton's own messages in", async () => {
    const leak: Step<unknown, string> = { name: "x", kind: "code", run: async () => Promise.reject(new Error('Failed query: select * from secrets where key = $1 params: hunter2')) };
    const own: Step<unknown, string> = { name: "x", kind: "code", run: async () => Promise.reject(new GuardError("a guard said no")) };
    const { gateway } = fakeGateway([]);
    const r1 = await runTask(app("EXT-A3-R1", [leak] as Step<never, unknown>[], { routing: CODE }), { db, gateway });
    expect(r1.error).toEqual({ class: "Error", message: "the task failed with an internal error" });
    expect(JSON.stringify(await row(r1.taskId))).not.toContain("hunter2");
    const r2 = await runTask(app("EXT-A3-R1", [own] as Step<never, unknown>[], { routing: CODE }), { db, gateway });
    expect(r2.error).toEqual({ class: "GuardError", message: "a guard said no" });
  });
});

describe("action tools called from a step (HAR-08)", () => {
  it("wait for approval like a loop's calls, then run once with an audit event", async () => {
    let paid = 0;
    const pay: ToolDef<{ kobo: number }, string> = { name: "pay", description: "pay", input: z.object({ kobo: z.int() }), privileged: true, action: { reversible: false, external: true, summary: ({ kobo }) => `pay ${kobo} kobo` }, run: async () => String((paid += 1)) };
    const go: Step<unknown, unknown> = { name: "go", kind: "code", run: async (_i, ctx) => ctx.tools.call("pay", { kobo: 5 }) };
    const a = app("EXT-A1-R1", [go] as Step<never, unknown>[], { routing: CODE, tools: [pay as ToolDef<never, unknown>] });
    const { gateway } = fakeGateway([]);
    const first = await runTask(a, { db, gateway });
    expect(first.status).toBe("waiting");
    expect(paid).toBe(0);
    await decideApproval(db, { id: first.approval!.id, decision: "approved", decidedBy: "ada" });
    expect(await runTask(a, { db, gateway, taskId: first.taskId })).toMatchObject({ status: "completed", output: "1" });
    expect(paid).toBe(1);
    const events = (await db.execute(sql`select event, detail from bones.audit_events where task_id = ${first.taskId} order by created_at`)).map((r) => r.event);
    expect(events).toEqual(expect.arrayContaining(["approval.pending", "approval.approved", "action.run"]));
  });

  it("record and undo the parsed input that run() received, not the raw one", async () => {
    const held: unknown[] = [];
    const undone: unknown[] = [];
    const hold: ToolDef<{ kobo: number }, string> = {
      name: "hold",
      description: "hold",
      input: z.object({ kobo: z.coerce.number().int(), note: z.string().default("none") }),
      privileged: false,
      action: { reversible: true, undo: async (input) => void undone.push(input) },
      run: async (input) => (held.push(input), "held"),
    };
    const go: Step<unknown, unknown> = { name: "go", kind: "code", run: async (_i, ctx) => ctx.tools.call("hold", { kobo: "7" }) };
    const a = app("EXT-A2-R1", [go] as Step<never, unknown>[], { routing: CODE, tools: [hold as ToolDef<never, unknown>] });
    const { gateway } = fakeGateway([]);
    const res = await runTask(a, { db, gateway, workspaceId: "w" });
    expect(res.status).toBe("completed");
    expect(await undoTask(a, { db, gateway, taskId: res.taskId, workspaceId: "w" })).toEqual({ ok: true, undone: 1 });
    expect(held).toEqual([{ kobo: 7, note: "none" }]);
    expect(undone).toEqual(held);
  });
});

describe("approvals, stop and monitor", () => {
  it("binds an action step's approval to its proposal, and replaces a stale request", async () => {
    let target = "ada@example.com";
    let sent: string[] = [];
    const send: Step<unknown, string> = {
      name: "send",
      kind: "action",
      reversible: false,
      external: true,
      propose: () => ({ name: "send", summary: `email ${target}`, reversible: false, preview: { to: target } }),
      run: async () => (sent.push(target), "sent"),
    };
    const a = app("EXT-A1-R1", [send] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const first = await runTask(a, { db, gateway });
    target = "everyone@example.com";
    const second = await runTask(a, { db, gateway, taskId: first.taskId });
    expect(second.status).toBe("waiting");
    expect(second.approval!.id).not.toBe(first.approval!.id);
    expect((await approvals(first.taskId)).map((r) => [r.id === first.approval!.id ? "old" : "new", r.status, r.decided_by])).toEqual([
      ["old", "rejected", "system"],
      ["new", "pending", null],
    ]);
    // Approving one preview never runs another.
    await decideApproval(db, { id: second.approval!.id, decision: "approved", decidedBy: "ada" });
    target = "someone-else@example.com";
    expect((await runTask(a, { db, gateway, taskId: first.taskId })).status).toBe("waiting");
    expect(sent).toEqual([]);
    target = "everyone@example.com";
    expect((await runTask(a, { db, gateway, taskId: first.taskId })).status).toBe("completed");
    expect(sent).toEqual(["everyone@example.com"]);
    sent = [];
  });

  it("closes a waiting task's pending approval when the task is stopped", async () => {
    const send: Step<unknown, string> = { name: "send", kind: "action", reversible: false, external: true, run: async () => "sent" };
    const a = app("EXT-A1-R1", [send] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const first = await runTask(a, { db, gateway });
    expect(first.status).toBe("waiting");
    await db.execute(sql`update bones.tasks set stop_requested = true where id = ${first.taskId}`);
    expect(await runTask(a, { db, gateway, taskId: first.taskId })).toMatchObject({ status: "stopped", stop: { kind: "user" } });
    expect(await approvals(first.taskId)).toEqual([{ id: first.approval!.id, status: "rejected", decided_by: "system" }]);
  });

  it("monitor asks nobody to approve an escalation of nothing", async () => {
    const escalated: unknown[] = [];
    const score: Step<unknown, number> = { name: "score", kind: "model", run: async (_e, ctx) => (await ctx.gateway.call({ system: "s", turn: [{ role: "user", content: "e" }], schema: z.object({ score: z.number() }) })).value.score };
    const escalate: Step<unknown[], { n: number }> = { name: "escalate", kind: "action", reversible: false, external: true, run: async (ev) => (escalated.push(ev), { n: ev.length }) };
    const dir = tempApp({ id: `rt-mon-${++n}`, code: "MON-A1-R1", routing: { score: { tier: "small", effort: "low" }, threshold: { kind: "code" } } });
    const a = defineApp({ dir, models, pattern: monitor({ score: score as Step<unknown, number>, threshold: 0.7, escalate }) });
    const { gateway } = fakeGateway(() => ({ kind: "ok", text: JSON.stringify({ score: 0.1 }) }));
    const res = await runTask(a, { db, gateway, input: { events: [{ id: 1 }, { id: 2 }] } });
    expect(res).toMatchObject({ status: "completed", output: { escalation: null } });
    expect(await approvals(res.taskId)).toEqual([]);
    expect(escalated).toEqual([]);
    expect(undoable(a, (await row(res.taskId)).state)).toBe(false);
    // An event over the threshold still waits for a person.
    const hot = await runTask(a, { db, gateway: fakeGateway(() => ({ kind: "ok", text: JSON.stringify({ score: 0.9 }) })).gateway, input: { events: [{ id: 3 }] } });
    expect(hot.status).toBe("waiting");
    expect(escalated).toEqual([]);
  });
});

describe("retrieval on resume (D-110, D-128)", () => {
  it("answers from the passages its searches found before an approval wait", async () => {
    const notify: ToolDef<{ to: string }, string> = { name: "notify", description: "notify", input: z.object({ to: z.string() }), privileged: false, action: { reversible: false, external: true }, run: async () => "sent" };
    const answer: Step<{ input: unknown }, { answer: string; citations: { id: string }[] }> = {
      name: "answer",
      kind: "model",
      async run(_i, ctx) {
        const res = await ctx.loop({ system: "a", turn: [{ role: "user", content: "refund?" }] });
        return AnswerSchema.parse(JSON.parse(res.text));
      },
    };
    const { gateway } = fakeGateway((req) =>
      req.segments.some((s) => s.parts.some((p) => p.type === "tool_result"))
        ? { kind: "ok", text: JSON.stringify({ answer: "14 days", citations: [{ id: "doc-refunds" }] }) }
        : { kind: "tool_calls", calls: [{ id: "s1", name: "search", input: { query: "refund days" } }, { id: "n1", name: "notify", input: { to: "ops" } }] },
    );
    const a = defineApp({ dir: tempApp({ id: `rt-ans-${++n}`, code: "ANS-A1-R1", routing: { answer: { tier: "small", effort: "low" } } }), models, pattern: retrievalAnswer({ answer }), tools: [notify as ToolDef<never, unknown>] });
    await retrievalIndex(db, a.id).add("w", { id: "doc-refunds", title: "Refunds", body: "Refunds are accepted within 14 days of purchase." });
    const first = await runTask(a, { db, gateway, workspaceId: "w", input: { q: "refund" } });
    expect(first.status).toBe("waiting");
    await decideApproval(db, { id: first.approval!.id, decision: "approved", decidedBy: "ada" });
    const second = await runTask(a, { db, gateway, taskId: first.taskId });
    expect(second).toMatchObject({ status: "completed", output: { answer: "14 days", citations: [{ id: "doc-refunds", title: "Refunds" }], escalated: false } });
  });
});

describe("deleteTask (retention)", () => {
  it("deletes a task of the app and workspace with every row kept for it", async () => {
    const send: Step<unknown, string> = { name: "send", kind: "action", reversible: false, external: true, run: async () => "sent" };
    const a = app("EXT-A1-R1", [send] as Step<never, unknown>[], { routing: CODE });
    const other = app("EXT-A1-R1", [send] as Step<never, unknown>[], { routing: CODE });
    const { gateway } = fakeGateway([]);
    const res = await runTask(a, { db, gateway, workspaceId: "w" });
    const id = res.taskId;
    await db.execute(sql`insert into bones.feedback (id, task_id, rating) values (${`fb-${id}`}, ${id}, 1)`);
    await db.execute(sql`insert into bones.jobs (id, app_id, workspace_id, task_id, kind) values (${`job-${id}`}, ${a.id}, 'w', ${id}, 'run')`);
    const count = async () =>
      (await db.execute(sql`
        select (select count(*) from bones.tasks where id = ${id})::int + (select count(*) from bones.approvals where task_id = ${id})::int
          + (select count(*) from bones.spans where task_id = ${id})::int + (select count(*) from bones.audit_events where task_id = ${id})::int
          + (select count(*) from bones.feedback where task_id = ${id})::int + (select count(*) from bones.jobs where task_id = ${id})::int as n`))[0]!.n as number;
    expect(await count()).toBeGreaterThan(5);
    expect(await deleteTask(a, { db, taskId: id, workspaceId: "elsewhere" })).toBe(false);
    expect(await deleteTask(other, { db, taskId: id, workspaceId: "w" })).toBe(false);
    expect(await deleteTask(a, { db, taskId: id, workspaceId: "w" })).toBe(true);
    expect(await count()).toBe(0);
    expect(await deleteTask(a, { db, taskId: id, workspaceId: "w" })).toBe(false);
  });
});
