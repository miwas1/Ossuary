// 03-skeleton-hardening Requirements 13, 14, 16 and 17: the web runtime, through createAppServer.
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createAppServer } from "../app-server.ts";
import { createFakeProvider, fakeModelRegister } from "../gateway/fake.ts";
import { createApp as realtimeApp, fake as realtimeScript } from "../../test-apps/realtime-split/app.ts";
import { safeTaskError } from "./web.ts";
import { signWorkspace, verifyWorkspace, WORKSPACE_COOKIE } from "./workspace.ts";
import { browser, echoProvider, InputSchema, kept, webApp } from "./__tests__/app.ts";

function serve(opts: Parameters<typeof webApp>[0] = {}, env: NodeJS.ProcessEnv = {}) {
  const app = webApp(opts);
  const server = createAppServer({ app: () => app, fakeProvider: echoProvider, input: InputSchema, env, autoStart: false });
  return { app, server, drain: async () => { while (await server.worker().tick()); } };
}

// One server for the tests that use the default app: each new app opens and migrates its own database.
let common: ReturnType<typeof serve> | undefined;
const shared = () => (common ??= serve({}, { WORKSPACE_SECRET: "a-long-test-secret" }));

/** Read a finished event stream into its events. */
async function readEvents(res: Response): Promise<{ event: string; data: Record<string, unknown> }[]> {
  return (await res.text())
    .split("\n\n")
    .filter(Boolean)
    .map((block) => ({ event: /^event: (.*)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Record<string, unknown> }));
}

describe("web runtime (03 Requirements 13 and 14)", { timeout: 60_000 }, () => {
  it("starts a task, streams it, waits for approval, resumes, takes feedback and undoes it", async () => {
    const { server, drain } = shared();
    const me = browser(server.handle);

    const created = await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "owls" } });
    expect(created.status).toBe(202);
    expect(me.cookies()).toMatch(new RegExp(`^${WORKSPACE_COOKIE}=`));
    const id = created.body.id;
    expect((await me.json("GET", `/api/tasks/${id}`)).body).toMatchObject({ id, status: "queued" });

    // The stream opens before the worker runs, and ends when the task waits for approval.
    const stream = me.request("GET", `/api/tasks/${id}/events`);
    await drain();
    const events = await readEvents(await stream);
    expect(events.filter((e) => e.event === "delta").map((e) => e.data.text).join("")).toBe("about owls");
    expect(events.find((e) => e.event === "step")?.data).toMatchObject({ step: "write" });
    expect(events.at(-1)).toEqual({ event: "done", data: { status: "waiting" } });

    const waiting = (await me.json<{ status: string; approval: { id: string } }>("GET", `/api/tasks/${id}`)).body;
    expect(waiting.status).toBe("waiting");
    const list = (await me.json<{ approvals: { id: string; taskId: string; summary: string; reversible: boolean; preview: unknown }[] }>("GET", "/api/approvals")).body.approvals;
    expect(list).toEqual([expect.objectContaining({ id: waiting.approval.id, taskId: id, summary: 'keep "about owls"', reversible: true, preview: { text: "about owls" } })]);
    expect(kept.has(id)).toBe(false);

    const approve = await me.json("POST", `/api/approvals/${encodeURIComponent(waiting.approval.id)}/approve`);
    expect(approve).toMatchObject({ status: 200, body: { status: "approved", taskId: id } });
    expect((await me.json("POST", `/api/approvals/${encodeURIComponent(waiting.approval.id)}/approve`)).status).toBe(409);
    await drain();
    expect((await me.json("GET", `/api/tasks/${id}`)).body).toMatchObject({ status: "completed", output: { id }, steps: 2 });
    expect(kept.get(id)).toBe("about owls");
    const db = await server.db();
    expect((await db.execute(sql`select decided_by from bones.approvals where id = ${waiting.approval.id}`))[0]?.decided_by).toMatch(/^workspace:/);

    expect((await me.json("POST", `/api/tasks/${id}/feedback`, { rating: 2 })).status).toBe(400);
    expect((await me.json("POST", `/api/tasks/${id}/feedback`, { rating: 1, note: "good" })).status).toBe(201);
    expect((await db.execute(sql`select rating, note from bones.feedback where task_id = ${id}`))[0]).toEqual({ rating: 1, note: "good" });

    expect(await me.json("POST", `/api/tasks/${id}/undo`)).toMatchObject({ status: 200, body: { status: "undone", undone: 1 } });
    expect(kept.has(id)).toBe(false);
    expect((await me.json("GET", `/api/tasks/${id}`)).body).toMatchObject({ status: "undone" });
    expect((await me.json("POST", `/api/tasks/${id}/undo`)).status).toBe(409);
    expect((await db.execute(sql`select event from bones.audit_events where task_id = ${id} and event = 'action.undone'`)).length).toBe(1);
  });

  it("refuses to undo a task whose action has no undo, or one that isn't completed", async () => {
    const { server, drain } = serve({ code: "EXT-A3-R1", undo: false });
    const me = browser(server.handle);
    const { id } = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "x" } })).body;
    expect((await me.json("POST", `/api/tasks/${id}/undo`)).status).toBe(409); // still queued
    await drain();
    expect((await me.json("GET", `/api/tasks/${id}`)).body).toMatchObject({ status: "completed" });
    expect((await me.json("POST", `/api/tasks/${id}/undo`)).status).toBe(409);
    expect(kept.has(id)).toBe(true);
  });

  it("stops a queued task before it runs, and a rejected approval ends the task with a refusal", async () => {
    const { server, drain } = shared();
    const me = browser(server.handle);
    const a = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "a" } })).body.id;
    expect((await me.json("POST", `/api/tasks/${a}/stop`)).status).toBe(202);
    await drain();
    expect((await me.json("GET", `/api/tasks/${a}`)).body).toMatchObject({ status: "stopped", stop: { kind: "user" }, steps: 0 });

    const b = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "b" } })).body.id;
    await drain();
    const approval = (await me.json<{ approval: { id: string } }>("GET", `/api/tasks/${b}`)).body.approval.id;
    expect((await me.json("POST", `/api/approvals/${encodeURIComponent(approval)}/reject`, { reason: "no" })).status).toBe(200);
    await drain();
    expect((await me.json("GET", `/api/tasks/${b}`)).body).toMatchObject({ status: "stopped", refusal: { kind: "rejected", action: "keep" } });

    // A waiting task that is stopped ends too, without running its action.
    const c = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "c" } })).body.id;
    await drain();
    await me.json("POST", `/api/tasks/${c}/stop`);
    await drain();
    expect((await me.json("GET", `/api/tasks/${c}`)).body).toMatchObject({ status: "stopped", stop: { kind: "user" } });
    expect(kept.has(c)).toBe(false);
  });

  it("validates input, answers 404 for unknown paths and caps a workspace's tasks per day (Requirement 17)", async () => {
    const { server } = serve({ limits: { max_tasks_per_workspace_per_day: 2 } });
    const me = browser(server.handle);
    const bad = await me.json<{ issues: string[] }>("POST", "/api/tasks", { input: { topic: "" } });
    expect(bad.status).toBe(400);
    expect(bad.body.issues[0]).toMatch(/^topic:/);
    expect((await me.request("POST", "/api/tasks", "not json")).status).toBe(400);
    expect((await me.json("GET", "/api/nothing/here")).status).toBe(404);
    expect((await me.json("POST", "/api/tasks", { input: { topic: "1" } })).status).toBe(202);
    expect((await me.json("POST", "/api/tasks", { input: { topic: "2" } })).status).toBe(202);
    const third = await me.json<{ cap: number }>("POST", "/api/tasks", { input: { topic: "3" } });
    expect(third).toMatchObject({ status: 429, body: { cap: 2 } });
    const db = await server.db();
    expect(Number((await db.execute(sql`select count(*)::int as n from bones.tasks where app_id = ${server.app.id}`))[0]!.n)).toBe(2);
    // Another visitor has their own cap.
    expect((await browser(server.handle).json("POST", "/api/tasks", { input: { topic: "1" } })).status).toBe(202);
  });

  it("holds the daily cap under 10 concurrent requests from one workspace (Requirement 17.2)", async () => {
    const { server } = serve({ limits: { max_tasks_per_workspace_per_day: 2 } });
    const me = browser(server.handle);
    await me.json("GET", "/api/approvals"); // takes the workspace cookie first, so all ten share it
    const statuses = (await Promise.all(Array.from({ length: 10 }, (_, i) => me.json("POST", "/api/tasks", { input: { topic: `t${i}` } })))).map((r) => r.status);
    expect(statuses.filter((s) => s === 202)).toHaveLength(2);
    expect(statuses.filter((s) => s === 429)).toHaveLength(8);
    const db = await server.db();
    expect(Number((await db.execute(sql`select count(*)::int as n from bones.tasks where app_id = ${server.app.id}`))[0]!.n)).toBe(2);
  });

  it("refuses a body over 1 MB while reading it, declared or not", async () => {
    const { server } = shared();
    const big = JSON.stringify({ input: { topic: "x".repeat(1_100_000) } });
    const declared = await server.handle(new Request("http://localhost/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: big }));
    expect(declared.status).toBe(413);
    // A streamed body has no Content-Length: the read stops once it passes the limit.
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        if (pulled > 100) return c.close();
        c.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
    });
    const streamed = await server.handle(new Request("http://localhost/api/tasks", { method: "POST", body: stream, duplex: "half" } as RequestInit));
    expect(streamed.status).toBe(413);
    expect(pulled).toBeLessThan(40);
  });

  it("shows a failed task's class and a fixed sentence, never the exception's text (SEC-03)", async () => {
    const { server } = shared();
    const me = browser(server.handle);
    const { id } = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "fails" } })).body;
    const db = await server.db();
    const raw = { class: "DrizzleQueryError", message: "Failed query: insert into bones.tasks (id) values ($1) params: ada@example.com" };
    await db.execute(sql`update bones.tasks set status = 'failed', result = ${JSON.stringify({ error: raw })}::jsonb where id = ${id}`);
    const view = (await me.json<{ error: { class: string; message: string } }>("GET", `/api/tasks/${id}`)).body;
    expect(view.error).toEqual({ class: "DrizzleQueryError", message: "Something went wrong while running this task." });
    expect(safeTaskError({ class: "GatewayError", message: "fake:small: server" })).toEqual({ class: "GatewayError", message: "The model service didn't answer. Try again in a minute." });
    expect(safeTaskError({ class: "<script>", message: "x" })?.class).toBe("Error");
    expect(safeTaskError(null)).toBeNull();
    expect(safeTaskError({ class: "UnsupportedFileError", message: "a .exe file can't be read" }, ["UnsupportedFileError"])).toEqual({ class: "UnsupportedFileError", message: "a .exe file can't be read" });
  });

  it("decides an approval once when two requests race, and queues one run (D-85)", async () => {
    const { server, drain } = shared();
    const me = browser(server.handle);
    const { id } = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "race" } })).body;
    await drain();
    const approval = (await me.json<{ approval: { id: string } }>("GET", `/api/tasks/${id}`)).body.approval.id;
    const path = `/api/approvals/${encodeURIComponent(approval)}/approve`;
    const statuses = (await Promise.all([me.json("POST", path), me.json("POST", path), me.json("POST", path)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409]);
    const db = await server.db();
    expect(Number((await db.execute(sql`select count(*)::int as n from bones.jobs where task_id = ${id} and status = 'queued'`))[0]!.n)).toBe(1);
    expect((await db.execute(sql`select status from bones.tasks where id = ${id}`))[0]!.status).toBe("queued");
    await drain();
  });

  it("doesn't list the approval of a task that was stopped", async () => {
    const { server, drain } = shared();
    const me = browser(server.handle);
    const { id } = (await me.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "dropped" } })).body;
    await drain();
    expect((await me.json<{ approvals: { taskId: string }[] }>("GET", "/api/approvals")).body.approvals.map((a) => a.taskId)).toEqual([id]);
    await me.json("POST", `/api/tasks/${id}/stop`);
    await drain();
    expect((await me.json<{ approvals: unknown[] }>("GET", "/api/approvals")).body.approvals).toEqual([]);
  });

  it("stops a voice session by flagging it, without queuing a run (Requirement 13.4)", async () => {
    const server = createAppServer({ app: () => realtimeApp(fakeModelRegister()), fakeProvider: () => createFakeProvider(realtimeScript), env: { WORKSPACE_SECRET: "a-long-test-secret" }, autoStart: false });
    const me = browser(server.handle);
    const made = await me.json<{ id: string }>("POST", "/api/sessions");
    expect(made.status).toBe(201);
    expect((await me.json("POST", `/api/tasks/${made.body.id}/stop`)).status).toBe(202);
    const db = await server.db();
    expect((await db.execute(sql`select status, stop_requested from bones.tasks where id = ${made.body.id}`))[0]).toEqual({ status: "open", stop_requested: true });
    expect((await db.execute(sql`select id from bones.jobs where task_id = ${made.body.id}`)).length).toBe(0);
    expect((await browser(server.handle).json("POST", `/api/tasks/${made.body.id}/stop`)).status).toBe(404);
  });
});

describe("anonymous workspaces (03 Requirement 16)", { timeout: 60_000 }, () => {
  it("signs and verifies the cookie, and rejects a changed or foreign one", () => {
    const value = signWorkspace("abcdefghijklmnop", "secret-one");
    expect(verifyWorkspace(value, "secret-one")).toBe("abcdefghijklmnop");
    expect(verifyWorkspace(value, "secret-two")).toBeUndefined();
    expect(verifyWorkspace(value.replace("abcdefgh", "abcdefgX"), "secret-one")).toBeUndefined();
    expect(verifyWorkspace(`${value}x`, "secret-one")).toBeUndefined();
    expect(verifyWorkspace("no-dot", "secret-one")).toBeUndefined();
    expect(verifyWorkspace(undefined, "secret-one")).toBeUndefined();
  });

  it("sets an HttpOnly cookie once, keeps the workspace across requests, and hides other workspaces' tasks", async () => {
    const { server } = shared();
    const first = await server.handle(new Request("https://app.example/api/approvals"));
    const set = first.headers.get("set-cookie")!;
    expect(set).toMatch(/^ossuary_ws=[\w-]+\.[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    const again = await server.handle(new Request("https://app.example/api/approvals", { headers: { cookie: set.split(";")[0]! } }));
    expect(again.headers.get("set-cookie")).toBeNull();

    const ada = browser(server.handle);
    const bola = browser(server.handle);
    const { id } = (await ada.json<{ id: string }>("POST", "/api/tasks", { input: { topic: "private" } })).body;
    for (const path of [`/api/tasks/${id}`, `/api/tasks/${id}/events`]) expect((await bola.request("GET", path)).status).toBe(404);
    for (const action of ["stop", "undo", "feedback"]) expect((await bola.request("POST", `/api/tasks/${id}/${action}`, { rating: 1 })).status).toBe(404);
    // A forged cookie naming Ada's workspace is not accepted: the visitor gets a new workspace.
    const adaId = ada.cookies().split("=")[1]!.split(".")[0]!;
    const forged = await server.handle(new Request(`http://localhost/api/tasks/${id}`, { headers: { cookie: `${WORKSPACE_COOKIE}=${adaId}.AAAA` } }));
    expect(forged.status).toBe(404);
    expect(forged.headers.get("set-cookie")).toMatch(/^ossuary_ws=/);
  });

  it("answers 503 on every route in live mode without WORKSPACE_SECRET", async () => {
    const app = webApp();
    const server = createAppServer({ app: () => app, fakeProvider: echoProvider, env: { OSSUARY_PROVIDER: "live", DAILY_SPEND_CAP_USD: "5" }, autoStart: false });
    const res = await server.handle(new Request("http://localhost/api/tasks", { method: "POST", body: "{}" }));
    expect(res.status).toBe(503);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(server.workspace(new Request("http://localhost/"))).toBeUndefined();
  });

  it("answers 503 in live mode without DAILY_SPEND_CAP_USD, and serves once it is set (D-121)", async () => {
    const app = webApp();
    const without = createAppServer({ app: () => app, fakeProvider: echoProvider, env: { OSSUARY_PROVIDER: "live", WORKSPACE_SECRET: "a-long-test-secret" }, autoStart: false });
    const res = await without.handle(new Request("http://localhost/api/approvals"));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/DAILY_SPEND_CAP_USD is not set/);
    expect(without.workspace(new Request("http://localhost/"))).toBeUndefined();
    // No vendor key is set here, so nothing is served live; the missing-setting refusal is gone, though.
    const withCap = createAppServer({ app: () => app, fakeProvider: echoProvider, env: { OSSUARY_PROVIDER: "live", WORKSPACE_SECRET: "a-long-test-secret", DAILY_SPEND_CAP_USD: "5" }, autoStart: false });
    expect(withCap.unavailable()).toBeUndefined();
    expect(withCap.workspace(new Request("http://localhost/"))?.id).toMatch(/^[\w-]{16,}$/);
  });
});
