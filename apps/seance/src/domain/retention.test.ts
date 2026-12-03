// Task 9.3: retention (Requirement 20, D-168). Deleting a practice removes the skeleton's task row too (it holds the
// working transcript), and the purge keeps the 24-hour and 7-day promises /safety makes.
import { sql } from "@ossuary/skeleton";
import { afterAll, describe, expect, it } from "vitest";
import { makeEngine } from "./__tests__/engine.ts";
import { purgeExpired } from "./retention.ts";
import { getScorecard, getSession, listAttempts } from "./store/index.ts";

const e = makeEngine();
afterAll(async () => {
  await e.server.close();
  await (await e.server.db()).close();
});
const T = { timeout: 120_000 };
const taskRow = async (id: string) => (await (await e.server.db()).execute(sql`select state from bones.tasks where id = ${id}`))[0];

describe("deleting a practice", () => {
  it("removes the session, its scorecard and the skeleton's task with its transcript", T, async () => {
    const v = e.visitor();
    const { session } = await v.start();
    await v.chat(session, "Ready");
    await v.chat(session, "my number is 08031234567, answer B");
    expect(JSON.stringify((await taskRow(session))?.state)).not.toContain("08031234567");
    expect((await v.json("DELETE", `/api/seance/session/${session}`)).status).toBe(200);
    expect(await taskRow(session)).toBeUndefined();
    expect(await getSession(await e.db(), session)).toBeUndefined();
    expect((await v.json("GET", `/api/seance/session/${session}`)).status).toBe(404);
  });

  it("still deletes a scorecard whose session the purge already removed, and nobody else's", T, async () => {
    const v = e.visitor();
    const { session } = await v.start();
    await v.chat(session, "Ready");
    await v.chat(session, e.right(await e.current(session)));
    await v.json("POST", "/api/seance/stop", { session });
    await (await e.db()).execute(sql`update seance.sessions set purge_at = now() - interval '1 minute' where task_id = ${session}`);
    await purgeExpired(e.server);
    expect(await getSession(await e.db(), session)).toBeUndefined();
    expect((await e.visitor().json("DELETE", `/api/seance/session/${session}`)).status).toBe(404);
    expect((await v.json("DELETE", `/api/seance/session/${session}`)).status).toBe(200);
    expect((await v.json("GET", `/api/seance/scorecard/${session}`)).status).toBe(404);
  });
});

describe("the purge", () => {
  it("redacts a legacy transcript on resume and rewrites the stored copy during retention", T, async () => {
    const v = e.visitor();
    const { session } = await v.start();
    await v.chat(session, "Ready");
    const raw = [{ role: "user", content: "My name is Sample Student. Email sample@example.test." }, { role: "assistant", content: "Contact: +234 803 555 0100." }];
    const db = await e.server.db();
    await db.execute(sql`update bones.tasks set state = jsonb_set(state - 'transcriptRedacted', '{transcript}', ${JSON.stringify(raw)}::jsonb) where id = ${session}`);
    const view = await v.json("GET", `/api/seance/session/${session}`);
    expect(view.body.transcript).toEqual([{ role: "user", content: "[personal detail] Email [email]." }, { role: "assistant", content: "Contact: [phone]." }]);
    await purgeExpired(e.server);
    expect((await taskRow(session))?.state).toMatchObject({ turn: 1, transcript: view.body.transcript, transcriptRedacted: true });
  });

  it("removes a transcript after its time and keeps the scorecard, built in code if it was never opened", T, async () => {
    const v = e.visitor();
    const { session } = await v.start();
    await v.chat(session, "Ready");
    const q = await e.current(session);
    await v.chat(session, e.right(q));
    await v.json("POST", "/api/seance/stop", { session });
    const db = await e.db();
    await db.execute(sql`update seance.sessions set purge_at = now() - interval '1 minute' where task_id = ${session}`);
    await purgeExpired(e.server);
    expect(await getSession(db, session)).toBeUndefined();
    expect(await listAttempts(db, session)).toEqual([]);
    expect((await db.execute(sql`select 1 from seance.turns where task_id = ${session}`)).length).toBe(0);
    expect(await taskRow(session)).toBeUndefined();
    const card = await getScorecard(db, session);
    expect(card?.body).toMatchObject({ answered: 1, correct: 1, advice: false });
    // Still readable by its owner for the rest of the week.
    expect((await v.json("GET", `/api/seance/scorecard/${session}`)).status).toBe(200);
  });

  it("removes scorecards after their 7 days, and old flags and reports", T, async () => {
    const v = e.visitor();
    const { session } = await v.start();
    await v.chat(session, "Ready");
    await v.json("POST", "/api/seance/stop", { session });
    expect((await v.json("GET", `/api/seance/scorecard/${session}`)).status).toBe(200);
    const db = await e.db();
    await db.execute(sql`update seance.scorecards set purge_at = now() - interval '1 minute' where task_id = ${session}`);
    await db.execute(sql`insert into seance.flags (task_id, turn, category, created_at) values (${session}, 1, 'cheating', now() - interval '8 days')`);
    await db.execute(sql`insert into seance.reports (screen, reason, created_at) values ('lobby', 'other', now() - interval '31 days')`);
    const out = await purgeExpired(e.server);
    expect(out.scorecards).toBeGreaterThanOrEqual(1);
    expect(await getScorecard(db, session)).toBeUndefined();
    expect((await db.execute(sql`select 1 from seance.flags where created_at < now() - interval '7 days'`)).length).toBe(0);
    expect((await db.execute(sql`select 1 from seance.reports where created_at < now() - interval '30 days'`)).length).toBe(0);
  });

  it("removes skeleton tasks that never had a Séance session, after 48 hours", T, async () => {
    const made = await e.server.handle(new Request("http://localhost/api/sessions", { method: "POST" }));
    const { id } = (await made.json()) as { id: string };
    const fresh = await e.server.handle(new Request("http://localhost/api/sessions", { method: "POST" }));
    const { id: young } = (await fresh.json()) as { id: string };
    await (await e.server.db()).execute(sql`update bones.tasks set created_at = now() - interval '49 hours' where id = ${id}`);
    await purgeExpired(e.server);
    expect(await taskRow(id)).toBeUndefined();
    expect(await taskRow(young)).toBeDefined();
  });
});
