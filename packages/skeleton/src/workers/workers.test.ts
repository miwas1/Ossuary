// The Cloudflare Workers platform layer (D-173): bundled files, the platform context, drains and the cron route,
// the R2 store, the migration reader and the Worker entry. Workers itself is simulated: `navigator.userAgent` says
// Cloudflare-Workers and the entry's waitUntil is a list the test awaits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppServer } from "../app-server.ts";
import { createBlobStore, r2BlobStore, type R2BucketLike } from "../blob/index.ts";
import { readMigrations } from "../db/client.ts";
import { createFakeProvider } from "../gateway/fake.ts";
import { memDb } from "../harness/__tests__/helpers.ts";
import { mcpTestApp, shout } from "../mcp/__tests__/app.ts";
import { clearBundledFiles, files, registerBundledFiles } from "../runtime/files.ts";
import { claimJob, createWorker, enqueue, onEnqueued } from "../runtime/jobs.ts";
import { background, binding, onWorkers, platform, withPlatform } from "../runtime/platform.ts";
import { collectFiles, renderModule } from "./bundle-files.ts";
import { createWorkerEntry } from "./index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SKELETON_SRC = path.join(ROOT, "packages/skeleton/src");
const echo = () => createFakeProvider((req) => ({ kind: "ok", text: `echo ${(req.segments.at(-1)!.parts[0] as { text: string }).text}` }));

afterEach(() => {
  clearBundledFiles();
  vi.unstubAllGlobals();
});

describe("bundled files", () => {
  it("answers reads under the repository root from the bundle, and anything else from disk", () => {
    registerBundledFiles({ "apps/demo/data/a.json": { text: '{"a":1}' }, "apps/demo/data/sub/b.bin": { base64: Buffer.from([1, 2, 3]).toString("base64") } });
    const data = path.join(ROOT, "apps/demo/data");
    expect(files.existsSync(path.join(data, "a.json"))).toBe(true);
    expect(files.existsSync(data)).toBe(true);
    expect(files.existsSync(path.join(data, "missing.json"))).toBe(false);
    expect(JSON.parse(files.readFileSync(path.join(data, "a.json"), "utf8"))).toEqual({ a: 1 });
    expect([...files.readFileSync(path.join(data, "sub/b.bin"))]).toEqual([1, 2, 3]);
    expect(files.readdirSync(data)).toEqual(["a.json", "sub"]);
    expect(files.readdirSync(data, { withFileTypes: true }).map((e) => [e.name, e.isFile(), e.isDirectory()])).toEqual([
      ["a.json", true, false],
      ["sub", false, true],
    ]);
    // Not in the bundle: the disk, as before.
    expect(files.readFileSync(path.join(ROOT, "models.yaml"), "utf8")).toContain("tiers:");
  });

  it("refuses a key that could climb out of the root", () => {
    expect(() => registerBundledFiles({ "../etc/passwd": { text: "" } })).toThrow(/plain relative path/);
  });

  it("collects what next.config lists, less what it excludes, as text or base64, keyed from the root", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-bundle-"));
    const app = path.join(repo, "apps/demo");
    fs.mkdirSync(path.join(app, "data/held-out"), { recursive: true });
    fs.writeFileSync(path.join(repo, "models.yaml"), "tiers: {}\n");
    fs.writeFileSync(path.join(app, "product.yaml"), "id: demo\n");
    fs.writeFileSync(path.join(app, "data/q.json"), "[]\n");
    fs.writeFileSync(path.join(app, "data/quote.pdf"), Buffer.from([0x25, 0x50, 0x44, 0x46]));
    fs.writeFileSync(path.join(app, "data/held-out/gold.json"), "{}\n");
    const out = collectFiles(app, repo, ["../../models.yaml", "./product.yaml", "./data/**/*"], ["./data/held-out/**"]);
    expect(Object.keys(out)).toEqual(["apps/demo/data/q.json", "apps/demo/data/quote.pdf", "apps/demo/product.yaml", "models.yaml"]);
    expect(out["apps/demo/product.yaml"]).toEqual({ text: "id: demo\n" });
    expect(out["apps/demo/data/quote.pdf"]).toEqual({ base64: "JVBERg==" });
    expect(renderModule(out)).toContain('import type { BundledFile } from "@ossuary/skeleton/workers";');
  });
});

describe("migrations through the file layer", () => {
  it("reads the same migrations, with the same hashes, as drizzle's own reader", () => {
    const folder = path.join(SKELETON_SRC, "db/migrations");
    expect(readMigrations(folder)).toEqual(readMigrationFiles({ migrationsFolder: folder }));
  });

  it("migrates from bundled files alone", { timeout: 60_000 }, async () => {
    const folder = path.join(SKELETON_SRC, "db/migrations");
    const bundle: Record<string, { text: string }> = {};
    for (const f of fs.readdirSync(folder, { recursive: true }) as string[]) {
      const p = path.join(folder, f);
      if (fs.statSync(p).isFile()) bundle[path.relative(ROOT, p).split(path.sep).join("/")] = { text: fs.readFileSync(p, "utf8") };
    }
    registerBundledFiles(bundle);
    const spy = vi.spyOn(fs, "readFileSync");
    const db = await memDb();
    expect(spy.mock.calls.filter(([p]) => String(p).includes("migrations"))).toEqual([]);
    expect((await db.execute(sql`select count(*)::int as n from bones.jobs`))[0]).toEqual({ n: 0 });
    spy.mockRestore();
    await db.close();
  });
});

describe("the platform context", () => {
  it("hands background work to waitUntil inside a context, and to nobody outside one", async () => {
    expect(background(Promise.resolve())).toBe(false);
    const held: Promise<unknown>[] = [];
    await withPlatform({ waitUntil: (w) => held.push(w), bindings: { BLOBS: "bucket" } }, async () => {
      await Promise.resolve();
      expect(platform()?.bindings).toEqual({ BLOBS: "bucket" });
      expect(binding("BLOBS")).toBe("bucket");
      expect(background(Promise.reject(new Error("boom")))).toBe(true);
    });
    expect(held).toHaveLength(1);
    await expect(held[0]).resolves.toBeUndefined();
    expect(binding("BLOBS")).toBeUndefined();
  });

  it("knows a Worker by its user agent", () => {
    expect(onWorkers()).toBe(false);
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    expect(onWorkers()).toBe(true);
  });
});

describe("drains (Workers have no worker loop)", () => {
  it("claims only untried jobs when asked, keeps looking for one queued a moment later, and tells listeners", { timeout: 60_000 }, async () => {
    const db = await memDb();
    const ran: string[] = [];
    const worker = createWorker({ db: async () => db, appId: "drain", handlers: { run: async (j) => void ran.push(String((j.payload as { n: number }).n)) }, pollMs: 20 });
    const heard: string[] = [];
    const stop = onEnqueued("drain", () => heard.push("queued"));
    await enqueue(db, { appId: "drain", workspaceId: "w", kind: "run", payload: { n: 1 } });
    const retry = await enqueue(db, { appId: "drain", workspaceId: "w", kind: "run", payload: { n: 2 } });
    await db.execute(sql`update bones.jobs set attempts = 1 where id = ${retry}`);
    stop();
    expect(heard).toEqual(["queued", "queued"]);

    expect(await worker.drain({ maxMs: 5_000, freshOnly: true })).toBe(1);
    expect(ran).toEqual(["1"]);
    const late = setTimeout(() => void enqueue(db, { appId: "drain", workspaceId: "w", kind: "run", payload: { n: 3 } }), 50);
    expect(await worker.drain({ maxMs: 5_000, freshOnly: true, idleMs: 400 })).toBe(1);
    clearTimeout(late);
    expect(ran).toEqual(["1", "3"]);
    // The retry is the cron run's.
    expect(await worker.drain({ maxMs: 5_000 })).toBe(1);
    expect(ran).toEqual(["1", "3", "2"]);
    expect(await claimJob(db, "drain")).toBeUndefined();
    await db.close();
  });

  it("serves the jobs route only to the cron trigger, and drains there", { timeout: 60_000 }, async () => {
    const server = createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env: {}, autoStart: false });
    const db = await server.db();
    const post = () => new Request("https://x/api/jobs", { method: "POST" });
    expect((await server.jobs(post())).status).toBe(404);
    expect((await withPlatform({}, () => server.jobs(post()))).status).toBe(404);
    expect((await withPlatform({ trigger: "cron" }, () => server.jobs(new Request("https://x/api/jobs")))).status).toBe(404);
    await enqueue(db, { appId: server.app.id, workspaceId: "w", kind: "plan", payload: {} });
    const res = await withPlatform({ trigger: "cron" }, () => server.jobs(post()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ran: 1 });
    await server.close();
  });

  it("on a Worker, starts no loop and drains a job queued during a request under its waitUntil", { timeout: 60_000 }, async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const server = createAppServer({ app: () => mcpTestApp(), fakeProvider: echo, tools: { shout }, env: {} });
    const db = await server.db();
    const held: Promise<unknown>[] = [];
    const id = await withPlatform({ waitUntil: (w) => held.push(w) }, () => enqueue(db, { appId: server.app.id, workspaceId: "w", kind: "plan", payload: {} }));
    expect(held).toHaveLength(1);
    await Promise.all(held);
    expect((await db.execute(sql`select status from bones.jobs where id = ${id}`))[0]).toEqual({ status: "done" });
    await server.close();
  });
});

describe("blobs on R2", () => {
  const bucket = (): R2BucketLike & { data: Map<string, { bytes: Uint8Array; type: string }> } => {
    const data = new Map<string, { bytes: Uint8Array; type: string }>();
    return {
      data,
      put: async (k, v, o) => void data.set(k, { bytes: v, type: o?.httpMetadata?.contentType ?? "" }),
      get: async (k) => {
        const e = data.get(k);
        return e ? { arrayBuffer: async () => e.bytes.slice().buffer, httpMetadata: { contentType: e.type } } : null;
      },
      delete: async (k) => void data.delete(k),
    };
  };

  it("puts, gets and deletes through the binding, checking keys and size", async () => {
    const b = bucket();
    const store = r2BlobStore(() => b, { maxBytes: 4 });
    await store.put("quotes/a", new Uint8Array([1, 2]), "application/pdf");
    expect(await store.get("quotes/a")).toEqual({ bytes: new Uint8Array([1, 2]), contentType: "application/pdf" });
    await expect(store.put("../x", new Uint8Array([1]), "x")).rejects.toThrow(/not allowed/);
    await expect(store.put("big", new Uint8Array(5), "x")).rejects.toThrow(/over the store's limit/);
    await store.delete("quotes/a");
    expect(await store.get("quotes/a")).toBeNull();
  });

  it("finds the bucket in the Worker's bindings for BLOB_DRIVER=r2, and says so outside a Worker", async () => {
    const b = bucket();
    const store = createBlobStore({ BLOB_DRIVER: "r2" });
    await withPlatform({ bindings: { BLOBS: b } }, () => store.put("k", new Uint8Array([7]), "text/plain"));
    expect(b.data.get("k")?.bytes).toEqual(new Uint8Array([7]));
    await expect(store.get("k")).rejects.toThrow(/needs the R2 binding BLOBS/);
  });
});

describe("the Worker entry", () => {
  it("registers the files, sets DATABASE_URL from Hyperdrive, and gives each request its platform", async () => {
    const seen: unknown[] = [];
    const handler = {
      fetch: async (req: Request) => {
        seen.push({ url: new URL(req.url).pathname, method: req.method, trigger: platform()?.trigger ?? null, bound: binding("HYPERDRIVE") !== undefined });
        return new Response("ok");
      },
    };
    const entry = createWorkerEntry({ handler, files: { "apps/x/product.yaml": { text: "id: x\n" } } });
    expect(files.readFileSync(path.join(ROOT, "apps/x/product.yaml"), "utf8")).toBe("id: x\n");
    const env = { HYPERDRIVE: { connectionString: "postgres://hd.example/db" } };
    const before = process.env.DATABASE_URL;
    try {
      const held: Promise<unknown>[] = [];
      const ctx = { waitUntil: (w: Promise<unknown>) => void held.push(w) };
      expect(await (await entry.fetch(new Request("https://app.example/page"), env, ctx)).text()).toBe("ok");
      expect(process.env.DATABASE_URL).toBe("postgres://hd.example/db");
      await entry.scheduled({}, env, ctx);
      expect(seen).toEqual([
        { url: "/page", method: "GET", trigger: null, bound: true },
        { url: "/api/jobs", method: "POST", trigger: "cron", bound: true },
      ]);
    } finally {
      if (before === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = before;
    }
  });
});
