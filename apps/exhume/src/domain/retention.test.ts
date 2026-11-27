// Retention (requirement 19, task 5.2): deleting a comparison, or the purge by age, removes every copy of its
// supplier data: Exhume's rows, the task and its approval previews, the uploads, and the quote files no other
// comparison uses. PGlite and the fake provider.
import fs from "node:fs";
import path from "node:path";
import { sql } from "@ossuary/skeleton";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "../server.ts";
import { createApi } from "./api.ts";
import { deps } from "./deps.ts";
import { purgeExpired } from "./retention.ts";
import { SAMPLE_SET } from "./seed.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../../fixtures");
const BLOBS = path.resolve(import.meta.dirname, "../../.blobs-test-retention");
const server = createServer({ NODE_ENV: "test", OSSUARY_PROVIDER: "fake", EXHUME_FIXTURES_DIR: FIXTURES, BLOB_DIR: BLOBS, WORKSPACE_SECRET: "retention-secret-0123456789-0123456789" });
const api = createApi(server);

const visitor = () => {
  let cookie = "";
  const keep = (res: Response) => ((cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie), res);
  return {
    call: async (method: string, route: string, body?: BodyInit) => keep(await api(new Request(`http://localhost/api/exhume${route}`, { method, headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { body }) }))),
    follow: async (id: string) => void (await (await server.handle(new Request(`http://localhost/api/tasks/${id}/events`, { headers: { cookie } }))).text()),
    task: async (id: string) => (await server.handle(new Request(`http://localhost/api/tasks/${id}`, { headers: { cookie } }))).status,
    workspace: () => /ossuary_ws=([^.]+)\./.exec(cookie)![1]!,
  };
};
/** Upload the sample quotes, wait for the run, and return the comparison's ID. */
async function compareSamples(v: ReturnType<typeof visitor>): Promise<string> {
  const form = new FormData();
  for (const name of fs.readdirSync(path.join(FIXTURES, SAMPLE_SET)).filter((f) => !f.endsWith(".json"))) form.append("files", new File([fs.readFileSync(path.join(FIXTURES, SAMPLE_SET, name))], name));
  const res = await v.call("POST", "/upload", form);
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await v.follow(id);
  return id;
}
const blobExists = async (key: string) => (await (await deps()).blobs.get(key)) !== null;
const count = async (q: ReturnType<typeof sql>) => Number((await (await server.db()).execute(q))[0]?.n ?? 0);

describe("retention", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
    fs.rmSync(BLOBS, { recursive: true, force: true });
  });

  it("deletes a comparison with its task, approval previews and uploads, and keeps quote files another comparison still uses", { timeout: 180_000 }, async () => {
    const a = visitor();
    const b = visitor();
    const idA = await compareSamples(a);
    const idB = await compareSamples(b);
    const docs = await (await server.db()).execute(sql`select sha256, blob_key from exhume.documents where comparison_id = ${idA}`);
    expect(docs.length).toBeGreaterThan(1);
    // A draft leaves an approval whose preview holds the supplier's address.
    const detail = (await (await a.call("GET", `/comparisons/${idA}`)).json()) as { analysis: { suppliers: { supplierId: string; askable: string[] }[] } };
    const ask = detail.analysis.suppliers.find((s) => s.askable.length > 0)!;
    expect((await a.call("POST", `/comparisons/${idA}/clarify`, JSON.stringify({ supplierId: ask.supplierId }))).status).toBe(201);
    expect(await count(sql`select count(*)::int as n from bones.approvals where task_id = ${idA} and action = 'clarify'`)).toBe(1);

    expect((await a.call("DELETE", `/comparisons/${idA}`)).status).toBe(200);
    expect(await count(sql`select count(*)::int as n from exhume.comparisons where id = ${idA}`)).toBe(0);
    expect(await count(sql`select count(*)::int as n from exhume.documents where comparison_id = ${idA}`)).toBe(0);
    expect(await count(sql`select count(*)::int as n from exhume.outbox where comparison_id = ${idA}`)).toBe(0);
    expect(await count(sql`select count(*)::int as n from bones.tasks where id = ${idA}`)).toBe(0);
    expect(await count(sql`select count(*)::int as n from bones.approvals where task_id = ${idA}`)).toBe(0);
    expect(await a.task(idA)).toBe(404);
    for (const d of docs) {
      expect(await blobExists(`uploads/${a.workspace()}/${String(d.sha256)}`)).toBe(false);
      // The same quotes are in visitor B's comparison: those files stay.
      expect(await blobExists(String(d.blob_key))).toBe(true);
    }
    // Deleting the last comparison that uses them removes them too.
    expect((await b.call("DELETE", `/comparisons/${idB}`)).status).toBe(200);
    for (const d of docs) expect(await blobExists(String(d.blob_key))).toBe(false);
    // Someone else's comparison can't be deleted.
    expect((await b.call("DELETE", `/comparisons/${idA}`)).status).toBe(404);
  });

  it("never removes the demo quote files every workspace shares", { timeout: 120_000 }, async () => {
    const a = visitor();
    const b = visitor();
    const demo = ((await (await a.call("GET", "/comparisons")).json()) as { comparisons: { id: string }[] }).comparisons[0]!.id;
    await b.call("GET", "/comparisons");
    const keys = (await (await server.db()).execute(sql`select blob_key from exhume.documents where comparison_id = ${demo}`)).map((r) => String(r.blob_key));
    await purgeExpired(server, { days: 30 }); // nothing is old enough
    for (const k of keys) expect(await blobExists(k)).toBe(true);
  });

  it("purges comparisons and failed runs older than the limit, demo ones included, with their data", { timeout: 180_000 }, async () => {
    const v = visitor();
    const id = await compareSamples(v);
    const demos = ((await (await v.call("GET", "/comparisons")).json()) as { comparisons: { id: string; demo: boolean }[] }).comparisons.filter((c) => c.demo).map((c) => c.id);
    // A run that failed before writing a comparison: its task holds the input, and its upload is still stored.
    const one = fs.readdirSync(path.join(FIXTURES, SAMPLE_SET)).find((f) => !f.endsWith(".json"))!;
    const bytes = fs.readFileSync(path.join(FIXTURES, SAMPLE_SET, one));
    const db = await server.db();
    const ws = v.workspace();
    const upload = `uploads/${ws}/${"0".repeat(64)}`;
    await (await deps()).blobs.put(upload, new Uint8Array(bytes), "text/csv");
    await db.execute(sql`insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state)
      values ('failed-run-1', 'exhume', ${ws}, 'EXT-A2-R2', 'trace-failed-run-1', 'failed', ${JSON.stringify({ files: [{ name: one, blobKey: upload }, { name: "x.csv", blobKey: "quotes/not-mine" }] })}::jsonb, '{}'::jsonb)`);
    // Make everything of this workspace 31 days old.
    await db.execute(sql`update exhume.comparisons set created_at = now() - interval '31 days' where workspace_id = ${ws}`);
    await db.execute(sql`update bones.tasks set created_at = now() - interval '31 days' where workspace_id = ${ws}`);
    const shas = (await db.execute(sql`select sha256 from exhume.documents where comparison_id = ${id}`)).map((r) => String(r.sha256));
    const done = await purgeExpired(server);
    expect(done.comparisons).toBeGreaterThanOrEqual(1 + demos.length);
    expect(done.runs).toBeGreaterThanOrEqual(1);
    expect(await count(sql`select count(*)::int as n from exhume.comparisons where workspace_id = ${ws}`)).toBe(0);
    expect(await count(sql`select count(*)::int as n from bones.tasks where workspace_id = ${ws}`)).toBe(0);
    expect(await blobExists(upload)).toBe(false);
    for (const s of shas) expect(await blobExists(`uploads/${ws}/${s}`)).toBe(false);
    // Coming back later gives fresh demo comparisons.
    const again = ((await (await v.call("GET", "/comparisons")).json()) as { comparisons: { demo: boolean }[] }).comparisons;
    expect(again.filter((c) => c.demo)).toHaveLength(3);
  });
});
