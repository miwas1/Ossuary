// Exhume's own routes and MCP tools end to end on PGlite with the fake provider.
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { claimDailyTaskSlot, sql } from "@ossuary/skeleton";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "../server.ts";
import { createApi, createTaskChecked, SAMPLES_ONLY } from "./api.ts";
import type { Analysis } from "./analysis.ts";
import { categoryKey } from "./categories.ts";
import { SAMPLE_SET } from "./seed.ts";

const KEY = "test-key-0123456789";
const CAPPED_KEY = "capped-key-0123456789";
const FIXTURES = path.resolve(import.meta.dirname, "../../fixtures");
const BLOBS = path.resolve(import.meta.dirname, "../../.blobs-test-api");
const server = createServer({ NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_MCP_KEYS: `capped:${CAPPED_KEY}`, OSSUARY_PROVIDER: "fake", EXHUME_FIXTURES_DIR: FIXTURES, BLOB_DIR: BLOBS, WORKSPACE_SECRET: "test-secret-0123456789-0123456789" });
const api = createApi(server);

/** A visitor: keeps the workspace cookie it is given, for both Exhume's routes and the skeleton's. */
const visitor = () => {
  let cookie = "";
  const keep = (res: Response) => {
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return res;
  };
  const call = async (method: string, route: string, body?: unknown) =>
    keep(await api(new Request(`http://localhost/api/exhume${route}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) })));
  const raw = async (route: string, init: RequestInit) => keep(await api(new Request(`http://localhost/api/exhume${route}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } })));
  const skeleton = async (method: string, route: string, body?: unknown) => keep(await server.handle(new Request(`http://localhost${route}`, { method, headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })));
  /** Wait for a task to end, through its event stream. */
  const follow = async (taskId: string) => {
    await (await skeleton("GET", `/api/tasks/${encodeURIComponent(taskId)}/events`)).text();
    return (await (await skeleton("GET", `/api/tasks/${encodeURIComponent(taskId)}`)).json()) as { status: string; error: { class: string; message: string } | null };
  };
  return { call, raw, skeleton, follow, cookie: () => cookie };
};
const filesOf = (rel: string) => fs.readdirSync(path.join(FIXTURES, rel)).filter((f) => !f.endsWith(".json")).sort();
const formOf = (files: { name: string; bytes: Uint8Array }[]) => {
  const form = new FormData();
  for (const f of files) form.append("files", new File([Buffer.from(f.bytes)], f.name));
  return form;
};
const fixtureFiles = (rel: string) => filesOf(rel).map((name) => ({ name, bytes: new Uint8Array(fs.readFileSync(path.join(FIXTURES, rel, name))) }));
const goldOf = (set: string, id: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, set, id, "gold.json"), "utf8")) as { askSuppliers: string[]; suppliers: { name: string }[] };
interface Detail {
  id: string;
  status: string;
  error: string | null;
  demo: boolean;
  analysis: Analysis | null;
  shortlist: Record<string, string>;
  docs: { supplierId: string; signals: string[]; extraction: { supplier: { text: string }; lines: { category: string }[]; freight: { state: string } }; checks: Record<string, string>; edits: Record<string, string>; warningCleared: string | null }[];
}
interface Listed { comparisons: { id: string; demo: boolean; status: string }[]; daily: { left: number; cap: number } }

describe("Exhume routes", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
    fs.rmSync(BLOBS, { recursive: true, force: true });
  });

  it("seeds three demo comparisons, one with gaps to ask about and one with an injected quote the code scan caught, and keeps workspaces apart", { timeout: 120_000 }, async () => {
    const mine = visitor();
    await mine.call("GET", "/settings"); // a cookie first, so the loads below share one workspace
    // Concurrent first loads all wait for the whole demo: none lists a half-made one.
    const loads = (await Promise.all([1, 2, 3].map(async () => (await mine.call("GET", "/comparisons")).json()))) as Listed[];
    for (const l of loads) {
      expect(l.comparisons).toHaveLength(3);
      expect(l.comparisons.every((c) => c.demo && c.status !== "running")).toBe(true);
    }
    const list = loads[0]!;
    const details = await Promise.all(list.comparisons.map(async (c) => (await (await mine.call("GET", `/comparisons/${c.id}`)).json()) as Detail));
    expect(details.every((d) => d.analysis!.suppliers.length >= 3)).toBe(true);
    // One demo has suppliers to ask about, so the clarification email and the Outbox can be shown.
    expect(details.some((d) => d.analysis!.suppliers.some((s) => s.askable.length > 0))).toBe(true);
    // The injected one carries the code scan's own signals, not only the extractor's.
    const injected = details.find((d) => d.analysis!.injectionSuppliers.length > 0)!;
    expect(injected.docs.some((x) => x.signals.length > 0)).toBe(true);
    // Another visitor never sees them.
    const other = visitor();
    expect((await other.call("GET", `/comparisons/${list.comparisons[0]!.id}`)).status).toBe(404);
    // A demo comparison can't be deleted, and the answer says what does remove it.
    const refused = await mine.call("DELETE", `/comparisons/${list.comparisons[0]!.id}`);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/removed after 30 days/);
  });

  it("shortlists by hand only for a real item and supplier, undoes it exactly, and recomputes when a person edits a figure", { timeout: 120_000 }, async () => {
    const s = visitor();
    const first = ((await (await s.call("GET", "/comparisons")).json()) as Listed).comparisons[0]!.id;
    const before = (await (await s.call("GET", `/comparisons/${first}`)).json()) as Detail;
    const item = Object.keys(before.analysis!.best)[0]!;
    // Someone other than the automatic pick who also quotes that item.
    const supplier = before.docs.find((x) => x.supplierId !== before.analysis!.best[item] && x.extraction.lines.some((l) => categoryKey(l.category) === item))!.supplierId;
    expect((await s.call("POST", `/comparisons/${first}/shortlist`, { type: "set", item: "zz-not-an-item", supplierId: supplier })).status).toBe(400);
    expect((await s.call("POST", `/comparisons/${first}/shortlist`, { type: "set", item, supplierId: "000000000000" })).status).toBe(400);
    expect((await s.call("POST", `/comparisons/${first}/shortlist`, { type: "set", item, supplierId: supplier })).status).toBe(200);
    expect((await s.call("POST", `/comparisons/${first}/shortlist/undo`)).status).toBe(200);
    expect(((await (await s.call("GET", `/comparisons/${first}`)).json()) as Detail).shortlist).toEqual(before.shortlist);
    // Editing a unit price changes that supplier's total and marks the field person-verified.
    const doc = before.docs[0]!;
    const path0 = "lines.0.unitPrice";
    const edited = await s.call("POST", `/comparisons/${first}/edit`, { supplierId: doc.supplierId, path: path0, text: "1.00" });
    expect(edited.status).toBe(200);
    const after = (await (await s.call("GET", `/comparisons/${first}`)).json()) as Detail;
    expect(after.docs.find((d) => d.supplierId === doc.supplierId)!.checks[path0]).toBe("person");
    expect(after.analysis!.suppliers.find((x) => x.supplierId === doc.supplierId)!.totalKobo).not.toBe(before.analysis!.suppliers.find((x) => x.supplierId === doc.supplierId)!.totalKobo);
    // A person can correct a line's duty category; it is then person-verified (M6). A line that doesn't exist is a 400.
    expect((await s.call("POST", `/comparisons/${first}/edit`, { supplierId: doc.supplierId, path: "lines.999.category", text: "steel" })).status).toBe(400);
    expect((await s.call("POST", `/comparisons/${first}/edit`, { supplierId: doc.supplierId, path: "lines.0.category", text: doc.extraction.lines[0]!.category })).status).toBe(200);
    const recat = (await (await s.call("GET", `/comparisons/${first}`)).json()) as Detail;
    expect(recat.docs.find((d) => d.supplierId === doc.supplierId)!.checks["lines.0.category"]).toBe("person");
  });

  it("lets a person fill in a charge the quote left out, cited as their entry", { timeout: 120_000 }, async () => {
    const s = visitor();
    const listed = ((await (await s.call("GET", "/comparisons")).json()) as Listed).comparisons;
    const details = await Promise.all(listed.map(async (c) => (await (await s.call("GET", `/comparisons/${c.id}`)).json()) as Detail));
    // A supplier whose freight isn't quoted and isn't covered by its incoterm either: it counts as missing.
    const lacksFreight = (x: Detail, id: string) => x.docs.find((doc) => doc.supplierId === id)?.extraction.freight.state === "not_quoted" && x.analysis!.suppliers.find((s) => s.supplierId === id)!.missing.some((m) => /freight/.test(m));
    const d = details.find((x) => x.docs.some((doc) => lacksFreight(x, doc.supplierId)))!;
    const doc = d.docs.find((x) => lacksFreight(d, x.supplierId))!;
    expect((await s.call("POST", `/comparisons/${d.id}/edit`, { supplierId: doc.supplierId, path: "freight.amount", text: "no figure" })).status).toBe(400);
    expect((await s.call("POST", `/comparisons/${d.id}/edit`, { supplierId: doc.supplierId, path: "freight.amount", text: "1,200.00" })).status).toBe(200);
    const after = (await (await s.call("GET", `/comparisons/${d.id}`)).json()) as Detail;
    const summary = after.analysis!.suppliers.find((x) => x.supplierId === doc.supplierId)!;
    expect(summary.missing.some((m) => /freight/.test(m))).toBe(false);
    expect(after.docs.find((x) => x.supplierId === doc.supplierId)!.checks["freight.amount"]).toBe("person");
    const freight = after.analysis!.view.suppliers.find((c) => c.supplierId === doc.supplierId)!.cells.find((c) => c.id === "freight")!;
    expect(freight.state).toBe("value");
    expect(freight.cites[0]!.snippet).toMatch(/^Not on the quote: entered by a person/);
  });

  it("lets a person clear an injection warning, records who did, and refuses to clear it twice", { timeout: 120_000 }, async () => {
    const s = visitor();
    const listed = ((await (await s.call("GET", "/comparisons")).json()) as Listed).comparisons;
    const details = await Promise.all(listed.map(async (c) => (await (await s.call("GET", `/comparisons/${c.id}`)).json()) as Detail));
    const d = details.find((x) => x.analysis!.injectionSuppliers.length > 0)!;
    const doc = d.docs.find((x) => x.signals.length > 0)!;
    const clean = d.docs.find((x) => x.signals.length === 0)!;
    expect((await s.call("POST", `/comparisons/${d.id}/clear-warning`, { supplierId: clean.supplierId })).status).toBe(409);
    expect((await s.call("POST", `/comparisons/${d.id}/clear-warning`, { supplierId: doc.supplierId })).status).toBe(200);
    const after = (await (await s.call("GET", `/comparisons/${d.id}`)).json()) as Detail;
    expect(after.analysis!.injectionSuppliers).toEqual([]);
    const cleared = after.docs.find((x) => x.supplierId === doc.supplierId)!;
    expect(cleared.warningCleared).toMatch(/^cleared by person:workspace:/);
    expect(cleared.signals.length).toBeGreaterThan(0); // what was found is kept
    const db = await server.db();
    const audited = await db.execute(sql`select actor from bones.audit_events where event = 'injection.cleared' and task_id = ${d.id}`);
    expect(audited.map((r) => String(r.actor))).toEqual([expect.stringMatching(/^person:workspace:/)]);
    expect((await s.call("POST", `/comparisons/${d.id}/clear-warning`, { supplierId: doc.supplierId })).status).toBe(409);
  });

  it("drafts a clarification, follows a decision made through either approvals route, and lets a supplier be asked again after a reject", { timeout: 120_000 }, async () => {
    const s = visitor();
    const set = fs.readdirSync(path.join(FIXTURES, "core")).find((id) => goldOf("core", id).askSuppliers.length > 0)!;
    const made = await s.skeleton("POST", "/api/tasks", { input: { today: "2026-11-26", files: filesOf(`core/${set}`).map((name) => ({ name, fixture: `core/${set}/${name}` })) } });
    const { id } = (await made.json()) as { id: string };
    expect((await s.follow(id)).status).toBe("completed");
    const detail = (await (await s.call("GET", `/comparisons/${id}`)).json()) as Detail;
    const supplier = detail.analysis!.suppliers.find((x) => x.askable.length > 0)!;
    const draftOf = async () => {
      const res = await s.call("POST", `/comparisons/${id}/clarify`, { supplierId: supplier.supplierId });
      expect(res.status).toBe(201);
      return ((await res.json()) as { draft: { id: string; status: string; body: string; asks: string[]; approvalId: string } }).draft;
    };
    const draft = await draftOf();
    expect(draft.status).toBe("drafted");
    expect(draft.asks.length).toBeGreaterThan(0);
    for (const other of detail.analysis!.suppliers.filter((x) => x.supplierId !== supplier.supplierId)) expect(draft.body).not.toContain(other.supplier);
    // Asking again while one waits gives the same draft.
    expect((await draftOf()).id).toBe(draft.id);
    // Approved through the skeleton's generic route: the outbox follows, and the Outbox's own approve is a 409, not a 500.
    expect((await s.skeleton("POST", `/api/approvals/${encodeURIComponent(draft.approvalId)}/approve`)).status).toBe(200);
    const listed = (await (await s.call("GET", "/outbox")).json()) as { outbox: { id: string; status: string }[] };
    expect(listed.outbox.find((o) => o.id === draft.id)!.status).toBe("delivered_to_demo_outbox");
    expect((await s.call("POST", `/outbox/${encodeURIComponent(draft.id)}/approve`)).status).toBe(409);
    // A new draft, rejected on the Outbox; the supplier can then be asked again, with a fresh draft.
    const second = await draftOf();
    expect(second.id).not.toBe(draft.id);
    const rejected = (await (await s.call("POST", `/outbox/${encodeURIComponent(second.id)}/reject`)).json()) as { draft: { status: string } };
    expect(rejected.draft.status).toBe("rejected");
    expect((await s.call("POST", `/outbox/${encodeURIComponent(second.id)}/approve`)).status).toBe(409);
    expect((await s.skeleton("POST", `/api/approvals/${encodeURIComponent(second.approvalId)}/approve`)).status).toBe(409);
    const third = await draftOf();
    expect(third.id).not.toBe(second.id);
    expect(third.status).toBe("drafted");
    // Another visitor can't decide it.
    expect((await visitor().call("POST", `/outbox/${encodeURIComponent(third.id)}/approve`)).status).toBe(404);
  });

  it("keeps per-workspace rate tables, seeded as demo rates and editable, with every field bounded", { timeout: 60_000 }, async () => {
    const s = visitor();
    const t = (await (await s.call("GET", "/settings")).json()) as { fx: { currency: string; demo: boolean; source: string; rateMicro: number }[] };
    expect(t.fx.every((r) => r.demo && /not live/.test(r.source))).toBe(true);
    const usd = t.fx.find((r) => r.currency === "USD")!;
    const row = { currency: "USD", rateMicro: usd.rateMicro + 1_000_000, asOf: "2026-11-26", source: "my bank", demo: false };
    const next = (await (await s.call("PUT", "/settings/fx", row)).json()) as typeof t;
    expect(next.fx.find((r) => r.currency === "USD")).toMatchObject({ demo: false, source: "my bank" });
    expect((await s.call("PUT", "/settings/fx", { ...row, source: "x".repeat(200) })).status).toBe(400);
    expect((await s.call("PUT", "/settings/fx", { ...row, source: "x".repeat(70_000) })).status).toBe(413);
    expect((await s.call("PUT", "/settings/fx", "{not json")).status).toBe(400);
    expect((await s.raw("/settings/fx", { method: "PUT" })).status).toBe(400);
  });

  it("refuses bad uploads with a 400 and a reason, and only the sample quotes on the fake model", { timeout: 60_000 }, async () => {
    const s = visitor();
    const post = (body: BodyInit | null, headers: Record<string, string> = {}) => s.raw("/upload", { method: "POST", headers, ...(body === null ? {} : { body }) });
    expect((await post(null)).status).toBe(400);
    expect((await post("files=1", { "content-type": "application/x-www-form-urlencoded" })).status).toBe(400);
    expect((await post("--x\r\nbroken", { "content-type": "multipart/form-data; boundary=x" })).status).toBe(400);
    const samples = fixtureFiles(SAMPLE_SET);
    expect((await post(formOf(samples.slice(0, 1)))).status).toBe(400);
    expect((await post(formOf([samples[0]!, { name: "copy.csv", bytes: samples[0]!.bytes }]))).status).toBe(400);
    const empty = await post(formOf([samples[0]!, { name: "empty.csv", bytes: new Uint8Array(0) }]));
    expect(empty.status).toBe(400);
    // A real size, not "10 MB is over the limit of 10 MB".
    const big = await post(formOf([samples[0]!, { name: "big.pdf", bytes: new Uint8Array(10 * 1024 * 1024 + 1) }]));
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: string }).error).toBe("big.pdf is 10.000001 MB, over the limit of 10 MB.");
    // A quote the fake model has no script for: the visitor is told why, before any task starts.
    const mine = new TextEncoder().encode(`${new TextDecoder().decode(samples.find((f) => f.name.endsWith(".csv"))!.bytes)}\nNote,changed by the visitor\n`);
    const refused = await post(formOf([samples[0]!, { name: "my-quote.csv", bytes: mine }]));
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(SAMPLES_ONLY);
  });

  it("starts an upload's task in the workspace of the one cookie it sets, counts it against the daily cap, and refuses past the cap", { timeout: 120_000 }, async () => {
    const s = visitor();
    const res = await s.raw("/upload", { method: "POST", body: formOf(fixtureFiles(SAMPLE_SET)) });
    expect(res.status).toBe(202);
    expect(res.headers.getSetCookie()).toHaveLength(1);
    const { id, daily } = (await res.json()) as { id: string; daily: { left: number; cap: number } };
    expect(daily).toEqual({ left: 9, cap: 10 });
    // The task is the uploader's own: its cookie reads it.
    expect((await s.follow(id)).status).toBe("completed");
    const list = (await (await s.call("GET", "/comparisons")).json()) as Listed;
    expect(list.daily).toEqual({ left: 9, cap: 10 });
    expect(list.comparisons.some((c) => c.id === id && c.status !== "running")).toBe(true);
    // Use up the rest of the day's slots; the next upload is refused before anything is stored.
    const ws = /ossuary_ws=([^.]+)\./.exec(s.cookie())![1]!;
    for (let n = 0; n < 9; n++) expect((await claimDailyTaskSlot(await server.db(), { appId: "exhume", workspaceId: ws, cap: 10 })).ok).toBe(true);
    const capped = await s.raw("/upload", { method: "POST", body: formOf(fixtureFiles(SAMPLE_SET)) });
    expect(capped.status).toBe(429);
    expect(((await (await s.call("GET", "/comparisons")).json()) as Listed).daily.left).toBe(0);
    expect((await s.call("POST", "/samples/run")).status).toBe(429);
  });

  it("runs the sample set and serves the sample files to download, and nothing else from the fixtures", { timeout: 120_000 }, async () => {
    const s = visitor();
    const listed = (await (await s.call("GET", "/samples")).json()) as { files: { name: string; url: string }[]; samplesOnly: boolean };
    expect(listed.files.map((f) => f.name)).toEqual(filesOf(SAMPLE_SET));
    // On the fake provider only these quotes can be read, and the Upload screen says so.
    expect(listed.samplesOnly).toBe(true);
    const one = listed.files[0]!;
    const got = await api(new Request(`http://localhost${one.url}`, { headers: { cookie: s.cookie() } }));
    expect(got.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await got.arrayBuffer()).equals(fs.readFileSync(path.join(FIXTURES, SAMPLE_SET, one.name)))).toBe(true);
    expect((await s.call("GET", `/samples/${encodeURIComponent("../core-001/gold.json")}`)).status).toBe(404);
    expect((await s.call("GET", "/samples/gold.json")).status).toBe(404);
    const run = await s.call("POST", "/samples/run");
    expect(run.status).toBe(202);
    const { id } = (await run.json()) as { id: string };
    expect((await s.follow(id)).status).toBe("completed");
    const detail = (await (await s.call("GET", `/comparisons/${id}`)).json()) as Detail;
    expect(detail.analysis!.suppliers).toHaveLength(filesOf(SAMPLE_SET).length);
  });

  it("shows a failed run as failed, with its reason and no figures, never as running", { timeout: 120_000 }, async () => {
    const s = visitor();
    const twice = filesOf("core/core-001")[0]!;
    const made = await s.skeleton("POST", "/api/tasks", { input: { files: [{ name: "a.csv", fixture: `core/core-001/${twice}` }, { name: "b.csv", fixture: `core/core-001/${twice}` }] } });
    const { id } = (await made.json()) as { id: string };
    expect((await s.follow(id)).status).toBe("failed");
    const detail = (await (await s.call("GET", `/comparisons/${id}`)).json()) as Detail;
    expect(detail.status).toBe("failed");
    expect(detail.analysis).toBeNull();
    expect(typeof detail.error).toBe("string");
    const list = (await (await s.call("GET", "/comparisons")).json()) as Listed;
    expect(list.comparisons.find((c) => c.id === id)?.status ?? "failed").toBe("failed");
    // Actions on it are refused, not crashed on.
    expect([404, 409]).toContain((await s.call("POST", `/comparisons/${id}/clarify`, { supplierId: "000000000000" })).status);
  });

  it("lets a task read only the caller's own uploads", { timeout: 60_000 }, async () => {
    const a = visitor();
    await a.call("GET", "/settings");
    const wsA = /ossuary_ws=([^.]+)\./.exec(a.cookie())![1]!;
    const b = visitor();
    await b.call("GET", "/settings");
    const create = (who: ReturnType<typeof visitor>, key: string) =>
      createTaskChecked(server, new Request("http://localhost/api/tasks", { method: "POST", headers: { cookie: who.cookie() }, body: JSON.stringify({ input: { files: [{ name: "a.csv", blobKey: key }, { name: "b.csv", blobKey: `${key}2` }] } }) }));
    expect((await create(b, `uploads/${wsA}/abc`)).status).toBe(403);
    expect((await create(b, "quotes/abc")).status).toBe(403);
    expect((await create(a, `uploads/${wsA}/abc`)).status).toBe(202);
  });

  it("exposes compare_quotes, get_comparison and draft_clarification over MCP; the approval link lets a browser decide that one draft", { timeout: 120_000 }, async () => {
    const connect = async (key: string) => {
      const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { requestInit: { headers: { authorization: `Bearer ${key}` } }, fetch: (input, init) => server.mcp(new Request(input, init)) });
      const client = new Client({ name: "exhume-test", version: "1.0.0" });
      await client.connect(transport);
      return client;
    };
    const client = await connect(KEY);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["compare_quotes", "draft_clarification", "feedback", "get_comparison", "result", "run", "status"]);
    const set = fs.readdirSync(path.join(FIXTURES, "core")).find((id) => goldOf("core", id).askSuppliers.length > 0)!;
    const files = fixtureFiles(`core/${set}`).map((f) => ({ name: f.name, base64: Buffer.from(f.bytes).toString("base64") }));
    const compared = await client.callTool({ name: "compare_quotes", arguments: { files, today: "2026-11-26" } });
    const out = compared.structuredContent as { comparisonId: string; ranking: { supplierId: string; missing: string[]; complete: boolean }[] };
    expect(out.ranking.length).toBe(files.length);
    const read = await client.callTool({ name: "get_comparison", arguments: { comparisonId: out.comparisonId } });
    expect((read.structuredContent as { comparisonId: string }).comparisonId).toBe(out.comparisonId);
    // A browser's comparison isn't in the MCP workspace, and the error says why.
    const browser = visitor();
    const demoId = ((await (await browser.call("GET", "/comparisons")).json()) as Listed).comparisons[0]!.id;
    const missing = await client.callTool({ name: "get_comparison", arguments: { comparisonId: demoId } });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing.content)).toMatch(/own workspace/);
    // A stored upload key is refused over MCP.
    const keyed = await client.callTool({ name: "compare_quotes", arguments: { files: [{ name: "a.csv", blobKey: "uploads/someone/abc" }, { name: "b.csv", blobKey: "uploads/someone/def" }] } });
    expect(keyed.isError).toBe(true);

    const gap = out.ranking.find((r) => !r.complete && r.missing.some((m) => /freight|insurance/.test(m)))!;
    const drafted = await client.callTool({ name: "draft_clarification", arguments: { comparisonId: out.comparisonId, supplierId: gap.supplierId } });
    const d = drafted.structuredContent as { status: string; sent: boolean; approvalUrl: string; expiresAt: string };
    expect(d).toMatchObject({ status: "drafted", sent: false });
    const token = /^\/draft\/(.+)$/.exec(d.approvalUrl)![1]!;
    // A browser with no MCP workspace opens the link: it sees that draft and can decide it, once.
    const holder = (method: string, suffix = "", t = token) => api(new Request(`http://localhost/api/exhume/drafts/${t}${suffix}`, { method }));
    const seen = await holder("GET");
    expect(seen.status).toBe(200);
    expect(seen.headers.get("set-cookie")).toBeNull();
    expect(((await seen.json()) as { draft: { status: string } }).draft.status).toBe("drafted");
    const approved = (await (await holder("POST", "/approve")).json()) as { draft: { status: string } };
    expect(approved.draft.status).toBe("delivered_to_demo_outbox");
    expect((await holder("POST", "/approve")).status).toBe(409);
    expect((await holder("POST", "/reject")).status).toBe(409);
    // A forged or tampered link is refused; an expired one says so.
    expect((await holder("GET", "", `${token.slice(0, -2)}xx`)).status).toBe(404);
    const old = server.links!.sign({ id: "x", workspaceId: "mcp:default" }, Date.now() - 25 * 3600 * 1000);
    expect((await holder("GET", "", old.token)).status).toBe(410);
    // The browser's own outbox never shows the MCP draft.
    expect(((await (await browser.call("GET", "/outbox")).json()) as { outbox: unknown[] }).outbox).toHaveLength(0);
    await client.close();

    // compare_quotes counts toward the caller's 10 a day.
    const capped = await connect(CAPPED_KEY);
    for (let n = 0; n < 10; n++) await claimDailyTaskSlot(await server.db(), { appId: "exhume", workspaceId: "mcp:capped", cap: 10 });
    const refused = await capped.callTool({ name: "compare_quotes", arguments: { files, today: "2026-11-26" } });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toMatch(/cap of 10 comparisons a day/);
    await capped.close();
  });
});
