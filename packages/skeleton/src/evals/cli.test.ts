// evalMain end to end on a temporary repo (Requirement 14, D-90, D-91): the fake provider and in-memory
// PGlite by default, whatever the environment holds, and the exit code a gate can rely on.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { appEnv, evalMain } from "./cli.ts";

const entry = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../index.ts")).href;
let root: string;

function write(rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-eval-cli-"));
  write("packages/skeleton/package.json", JSON.stringify({ version: "0.0.0" }));
  write(
    "apps/tiny/product.yaml",
    stringify({
      id: "tiny",
      name: "Tiny",
      code: "EXT-A1-R1",
      users: "tests",
      market: ["NG"],
      north_star: "n/a",
      pricing: { model: "per_unit", unit: "task", currency: "USD" },
      routing: "./routing.yaml",
      evals: { dir: "./evals", core_set: "core" },
      limits: { max_steps: 5, max_tokens: 1000, max_seconds: 30, max_spend_usd: 1, max_workspace_spend_usd_per_day: 10 },
    }),
  );
  write("apps/tiny/routing.yaml", "steps:\n  echo: { kind: code }\n");
  // One code step, so no model is ever called.
  write(
    "apps/tiny/evals/eval.config.ts",
    [
      `import { createFakeProvider, defineApp, defineEvalSet, pipeline } from ${JSON.stringify(entry)};`,
      `const echo = { name: "echo", kind: "code", run: async (input) => input };`,
      `export default defineEvalSet({`,
      `  app: (opts) => defineApp({ dir: new URL("..", import.meta.url), models: opts.models, pattern: pipeline([echo]) }),`,
      `  fakeProvider: () => createFakeProvider([]),`,
      `});`,
    ].join("\n"),
  );
  const task = (set: string, id: string, want: string) =>
    write(`apps/tiny/evals/tasks/${set}/${id}.yaml`, `id: ${id}\ninput: { text: hi }\nexpect: [{ grader: exact, path: output.text, value: ${want} }]\n`);
  task("core", "c1", "hi");
  task("regression", "r1", "hi");
  task("regression", "r2", "bye");
  write("apps/tiny/evals/thresholds.yaml", "phase0_probe: { min: 1 }\n");
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

async function run(argv: string[], env: NodeJS.ProcessEnv) {
  const lines: string[] = [];
  const exit = await evalMain(argv, { root, env, log: (l) => lines.push(l) });
  return { exit, out: lines.join("\n") };
}

// Unreachable on purpose: the run must never connect to DATABASE_URL.
const ENV = { DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none" };

describe("ossuary eval", () => {
  it("runs on the fake provider and in-memory PGlite, ignoring DATABASE_URL", async () => {
    const { exit, out } = await run(["--sets", "core"], ENV);
    expect(out).toMatch(/^eval: provider=fake .*in-memory PGlite/m);
    expect(out).toMatch(/tiny\/core {2}provider=fake/);
    // The unknown key fails the release check, but a fake run never counts, so the exit code stays 0.
    expect(out).toMatch(/phase0_probe \{ min: 1 \}: unknown key/);
    expect(out).toMatch(/release check NOT COUNTED \(provider=fake\): would fail/);
    expect(exit).toBe(0);
  }, 60_000);

  it("exits 1 when a regression trial fails", async () => {
    const { exit, out } = await run(["--sets", "regression", "--sample", "5"], ENV);
    expect(out).toMatch(/failed: r2/);
    expect(out).toMatch(/NOT COUNTED \(provider=fake\)/);
    expect(exit).toBe(1);
  }, 60_000);
});

describe("appEnv (D-180)", () => {
  it("reads the app's own .env under the shell's values, and leaves the shell alone without one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-appenv-"));
    expect(appEnv(dir, { A: "shell" })).toEqual({ A: "shell" });
    fs.writeFileSync(path.join(dir, ".env"), "ANTHROPIC_API_KEY=from-file\nA=file\nEMPTY=\n");
    const env = appEnv(dir, { A: "shell", B: "" });
    expect(env.ANTHROPIC_API_KEY).toBe("from-file");
    expect(env.A).toBe("shell");
    expect(env.EMPTY).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
