// The Pack test (03 Requirement 22.3, D-124): build the skeleton, pack it with `pnpm pack`, install the
// tarball into an app outside the workspace, load a product that keeps its own models.yaml, and run one
// task to `completed` on the fake provider and in-memory PGlite. It also typechecks a consumer file
// against the packed declarations.
//
// The install is offline on a dev machine, from pnpm's store and metadata cache. In CI (CI=true) it may
// fetch metadata the cache lacks (--prefer-offline), because `pnpm install --frozen-lockfile` doesn't cache it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const skeleton = path.join(root, "packages/skeleton");
const online = process.env.CI === "true" || process.env.CI === "1";
let work: string;
let project: string;

/** The environment without pnpm's own script variables, model keys or database URLs. */
function cleanEnv(): NodeJS.ProcessEnv {
  const drop = /^(npm_|pnpm_|PNPM_|INIT_CWD$|ANTHROPIC_|OPENAI_|DATABASE_URL$|TEST_DATABASE_URL$|OSSUARY_|ELEVENLABS_)/;
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k)));
}

function run(cmd: string, args: string[], cwd: string): string {
  const r = spawnSync(cmd, args, { cwd, env: cleanEnv(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} (in ${cwd}) exited ${r.status}:\n${r.stdout}\n${r.stderr}`.slice(0, 6000));
  return r.stdout;
}

function write(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
  fs.writeFileSync(path.join(project, rel), text);
}

const FAKE_IDS = ["fake:small", "fake-b:small", "fake:mid", "fake-b:mid", "fake:frontier", "fake-b:frontier"];
const price = { input: 1, cached_input: 0.1, output: 5, currency: "USD", source: "https://example.com/pricing", checked: "2026-11-27" };

beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-pack-"));
  project = path.join(work, "app");
  run("pnpm", ["--filter", "@ossuary/skeleton", "build"], root);
  run("pnpm", ["pack", "--pack-destination", work], skeleton);
  const tarball = fs.readdirSync(work).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error(`pnpm pack wrote no tarball to ${work}`);

  write("package.json", JSON.stringify({ name: "ossuary-pack-test", private: true, type: "module", dependencies: { "@ossuary/skeleton": `file:${path.join(work, tarball)}` } }, null, 2));
  // The product folder holds its own models.yaml; nothing above it is a pnpm workspace (D-124).
  write(
    "product/product.yaml",
    stringify({
      id: "pack-test",
      name: "Pack test",
      code: "EXT-A1-R1",
      users: "the Pack test",
      market: ["NG"],
      north_star: "the packed skeleton runs a task",
      pricing: { model: "per_unit", unit: "task", currency: "USD" },
      routing: "./routing.yaml",
      evals: { dir: "./evals", core_set: "core" },
      limits: { max_steps: 4, max_tokens: 10000, max_seconds: 30, max_spend_usd: 1, max_workspace_spend_usd_per_day: 10 },
    }),
  );
  write("product/routing.yaml", stringify({ steps: { draft: { tier: "small", effort: "low", thinking: "off", max_output_tokens: 100 } } }));
  write(
    "product/models.yaml",
    stringify({
      tiers: Object.fromEntries(["small", "mid", "frontier"].map((t) => [t, { primary: `fake:${t}`, fallback: `fake-b:${t}` }])),
      prices: Object.fromEntries(FAKE_IDS.map((id) => [id, price])),
    }),
  );
  write(
    "run.mjs",
    `import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, createFakeProvider, createGateway, defineApp, loadProduct, pipeline } from "@ossuary/skeleton";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "product");
const loaded = loadProduct(dir);
const draft = {
  name: "draft",
  kind: "model",
  run: async ({ topic }, ctx) => ({ line: (await ctx.gateway.call({ system: "Write one line.", turn: [{ role: "user", content: topic }] })).value }),
};
const app = defineApp({ dir, pattern: pipeline([draft]) });
const db = await createDb("pglite://memory");
await db.migrate();
const gateway = createGateway({ models: app.models, providers: [createFakeProvider([{ kind: "ok", text: "Here lies a packed skeleton." }])], vendorAdapters: false, env: {} });
const result = await app.runTask({ input: { topic: "packaging" }, db, gateway });
await db.close();
console.log(JSON.stringify({ product: loaded.product.id, tiers: Object.keys(loaded.models.tiers), status: result.status, output: result.output, error: result.error ?? null }));
`,
  );
  write(
    "check.ts",
    `import { defineApp, loadProduct, type LoadedProduct, type TaskResult } from "@ossuary/skeleton";
import { AIBadge } from "@ossuary/skeleton/ui";
const load: (dir: string) => Readonly<LoadedProduct> = loadProduct;
export const used = [load, defineApp, AIBadge];
export type Status = TaskResult["status"];
`,
  );
  write("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext", target: "ES2023", strict: true, noEmit: true, skipLibCheck: true, types: [], jsx: "react-jsx" }, files: ["check.ts"] }));

  // The repo's store, named explicitly: on another filesystem pnpm would otherwise start an empty one.
  const store = run("pnpm", ["store", "path"], root).trim();
  run("pnpm", ["install", online ? "--prefer-offline" : "--offline", "--ignore-workspace", "--config.strict-dep-builds=false", "--store-dir", store], project);
}, 600_000);

afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(path.join(skeleton, "dist"), { recursive: true, force: true });
});

describe("the packed skeleton (03 Requirement 22)", () => {
  it("ships dist/ only, with exports, declarations and the assets it reads at run time", () => {
    const installed = path.join(project, "node_modules/@ossuary/skeleton");
    const pkg = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8")) as { exports: Record<string, unknown> };
    expect(pkg.exports).toEqual({
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./ui": { types: "./dist/ui/index.d.ts", default: "./dist/ui/index.js" },
      "./workers": { types: "./dist/workers/index.d.ts", default: "./dist/workers/index.js" },
      "./costumes.css": "./dist/ui/costumes.css",
    });
    expect(fs.existsSync(path.join(installed, "src"))).toBe(false);
    for (const f of ["dist/index.js", "dist/index.d.ts", "dist/workers/index.js", "dist/workers/index.d.ts", "dist/db/migrations/meta/_journal.json", "dist/ui/costumes.css", "dist/gateway/fixtures/token-counts.json"]) {
      expect(fs.existsSync(path.join(installed, f)), f).toBe(true);
    }
    const tests = fs.readdirSync(path.join(installed, "dist"), { recursive: true }).map(String).filter((f) => /\.test\.|__tests__/.test(f));
    expect(tests).toEqual([]);
  });

  it("loads a product with its own models.yaml and runs a fake task to completed, outside the workspace", () => {
    const out = JSON.parse(run(process.execPath, ["run.mjs"], project).trim().split("\n").at(-1)!) as Record<string, unknown>;
    expect(out).toEqual({ product: "pack-test", tiers: ["small", "mid", "frontier"], status: "completed", output: { line: "Here lies a packed skeleton." }, error: null });
  }, 180_000);

  it("typechecks a consumer against the packed declarations", () => {
    run(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "-p", "."], project);
  }, 180_000);
});
