// Exhume's own routes and MCP tools end to end on PGlite with the fake provider.
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "../server.ts";
import { createApi } from "./api.ts";
import type { Analysis } from "./analysis.ts";

const KEY = "test-key-0123456789";
const FIXTURES = path.resolve(import.meta.dirname, "../../fixtures");
const BLOBS = path.resolve(import.meta.dirname, "../../.blobs-test-api");
const server = createServer({ NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake", EXHUME_FIXTURES_DIR: FIXTURES, BLOB_DIR: BLOBS });
const api = createApi(server);

const session = () => {
  let cookie = "";
  return async (method: string, route: string, body?: unknown) => {
    const res = await api(new Request(`http://localhost/api/exhume${route}`, { method, headers: cookie ? { cookie } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return res;
  };
};
const goldOf = (set: string, id: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, set, id, "gold.json"), "utf8")) as { askSuppliers: string[]; suppliers: { name: string }[] };
interface Detail {
  id: string;
  status: string;
  analysis: Analysis;
  shortlist: Record<string, string>;
  docs: { supplierId: string; extraction: { supplier: { text: string } }; checks: Record<string, string>; edits: Record<string, string> }[];
}

describe("Exhume routes", () => {
  afterAll(async () => {
    await server.close();
    await (await server.db()).close();
    fs.rmSync(BLOBS, { recursive: true, force: true });
  });

  it("seeds three demo comparisons, one with an injected quote, and keeps workspaces apart", { timeout: 120_000 }, async () => {
    const mine = session();
    const list = (await (await mine("GET", "/comparisons")).json()) as { comparisons: { id: string; demo: boolean }[] };
    expect(list.comparisons).toHaveLength(3);
    expect(list.comparisons.every((c) => c.demo)).toBe(true);
    const details = await Promise.all(list.comparisons.map(async (c) => (await (await mine("GET", `/comparisons/${c.id}`)).json()) as Detail));
    expect(details.some((d) => d.analysis.injectionSuppliers.length > 0)).toBe(true);
    expect(details.every((d) => d.analysis.suppliers.length >= 3)).toBe(true);
    // Another visitor never sees them.
    const other = session();
    expect((await other("GET", `/comparisons/${list.comparisons[0]!.id}`)).status).toBe(404);
    // A demo comparison can't be deleted.
    expect((await mine("DELETE", `/comparisons/${list.comparisons[0]!.id}`)).status).toBe(409);
  });

  it("shortlists by hand, undoes it exactly, and recomputes when a person edits a figure", { timeout: 120_000 }, async () => {
    const s = session();
    const first = ((await (await s("GET", "/comparisons")).json()) as { comparisons: { id: string }[] }).comparisons[0]!.id;
    const before = (await (await s("GET", `/comparisons/${first}`)).json()) as Detail;
    const supplier = before.analysis.suppliers[1]!.supplierId;
    expect((await s("POST", `/comparisons/${first}/shortlist`, { type: "set", item: "zz-test-item", supplierId: supplier })).status).toBe(200);
    expect((await s("POST", `/comparisons/${first}/shortlist/undo`)).status).toBe(200);
    expect(((await (await s("GET", `/comparisons/${first}`)).json()) as Detail).shortlist).toEqual(before.shortlist);
    // Editing a unit price changes that supplier's total and marks the field person-verified.
    const doc = before.docs[0]!;
    const path0 = "lines.0.unitPrice";
    const edited = await s("POST", `/comparisons/${first}/edit`, { supplierId: doc.supplierId, path: path0, text: "1.00" });
    expect(edited.status).toBe(200);
    const after = (await (await s("GET", `/comparisons/${first}`)).json()) as Detail;
    expect(after.docs.find((d) => d.supplierId === doc.supplierId)!.checks[path0]).toBe("person");
    expect(after.analysis.suppliers.find((x) => x.supplierId === doc.supplierId)!.totalKobo).not.toBe(before.analysis.suppliers.find((x) => x.supplierId === doc.supplierId)!.totalKobo);
  });

  it("drafts a clarification for one supplier, sends nothing until approved, then lands in the demo outbox", { timeout: 120_000 }, async () => {
    const s = session();
    const set = fs.readdirSync(path.join(FIXTURES, "core")).find((id) => goldOf("core", id).askSuppliers.length > 0)!;
    const dir = path.join(FIXTURES, "core", set);
    const files = fs.readdirSync(dir).filter((f) => !f.endsWith(".json"));
    const cookie = { cookie: "" };
    const made = await server.handle(new Request("http://localhost/api/tasks", { method: "POST", body: JSON.stringify({ input: { today: "2026-11-26", files: files.map((name) => ({ name, fixture: `core/${set}/${name}` })) } }) }));
    cookie.cookie = made.headers.get("set-cookie")?.split(";")[0] ?? "";
    const { id } = (await made.json()) as { id: string };
    await (await server.handle(new Request(`http://localhost/api/tasks/${id}/events`, { headers: cookie }))).text();
    // The same visitor calls the app's own routes.
    const call = async (method: string, route: string, body?: unknown) => api(new Request(`http://localhost/api/exhume${route}`, { method, headers: cookie, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    void s;
    const detail = (await (await call("GET", `/comparisons/${id}`)).json()) as Detail;
    const supplier = detail.analysis.suppliers.find((x) => x.askable.length > 0)!;
    const res = await call("POST", `/comparisons/${id}/clarify`, { supplierId: supplier.supplierId });
    expect(res.status).toBe(201);
    const { draft } = (await res.json()) as { draft: { id: string; status: string; body: string; asks: string[] } };
    expect(draft.status).toBe("drafted");
    expect(draft.asks.length).toBeGreaterThan(0);
    for (const other of detail.analysis.suppliers.filter((x) => x.supplierId !== supplier.supplierId)) expect(draft.body).not.toContain(other.supplier);
    const listed = (await (await call("GET", "/outbox")).json()) as { outbox: { id: string; status: string }[] };
    expect(listed.outbox.find((o) => o.id === draft.id)!.status).toBe("drafted");
    const approved = (await (await call("POST", `/outbox/${encodeURIComponent(draft.id)}/approve`)).json()) as { draft: { status: string } };
    expect(approved.draft.status).toBe("delivered_to_demo_outbox");
    expect((await call("POST", `/outbox/${encodeURIComponent(draft.id)}/approve`)).status).toBe(409);
  });

  it("keeps per-workspace rate tables, seeded as demo rates and editable", { timeout: 60_000 }, async () => {
    const s = session();
    const t = (await (await s("GET", "/settings")).json()) as { fx: { currency: string; demo: boolean; source: string; rateMicro: number }[] };
    expect(t.fx.every((r) => r.demo && /not live/.test(r.source))).toBe(true);
    const usd = t.fx.find((r) => r.currency === "USD")!;
    const put = await s("PUT", "/settings/fx", { currency: "USD", rateMicro: usd.rateMicro + 1_000_000, asOf: "2026-11-26", source: "my bank", demo: false });
    const next = (await put.json()) as typeof t;
    expect(next.fx.find((r) => r.currency === "USD")).toMatchObject({ demo: false, source: "my bank" });
  });

  it("exposes compare_quotes, get_comparison and draft_clarification over MCP, and draft_clarification never sends", { timeout: 120_000 }, async () => {
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { requestInit: { headers: { authorization: `Bearer ${KEY}` } }, fetch: (input, init) => server.mcp(new Request(input, init)) });
    const client = new Client({ name: "exhume-test", version: "1.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["compare_quotes", "draft_clarification", "feedback", "get_comparison", "result", "run", "status"]);
    const set = fs.readdirSync(path.join(FIXTURES, "core")).find((id) => goldOf("core", id).askSuppliers.length > 0)!;
    const dir = path.join(FIXTURES, "core", set);
    const files = fs.readdirSync(dir).filter((f) => !f.endsWith(".json")).map((name) => ({ name, base64: fs.readFileSync(path.join(dir, name)).toString("base64") }));
    const compared = await client.callTool({ name: "compare_quotes", arguments: { files, today: "2026-11-26" } });
    const out = compared.structuredContent as { comparisonId: string; ranking: { supplierId: string; missing: string[]; complete: boolean }[] };
    expect(out.ranking.length).toBe(files.length);
    const read = await client.callTool({ name: "get_comparison", arguments: { comparisonId: out.comparisonId } });
    expect((read.structuredContent as { comparisonId: string }).comparisonId).toBe(out.comparisonId);
    const gap = out.ranking.find((r) => !r.complete && r.missing.some((m) => /freight|insurance/.test(m)))!;
    const drafted = await client.callTool({ name: "draft_clarification", arguments: { comparisonId: out.comparisonId, supplierId: gap.supplierId } });
    expect(drafted.structuredContent).toMatchObject({ status: "drafted", sent: false });
    await client.close();
  });
});
