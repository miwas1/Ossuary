// pnpm controls:check (part of pnpm verify): a missing control the code's risk tier requires fails, with one
// line per control; changing only the code in product.yaml changes the verdict (plan §5).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { productDirs, runControlsCheck } from "../check-controls.ts";
import { repoRootFrom } from "../lib/walk.ts";

describe("controls:check", () => {
  const roots: string[] = [];
  afterEach(() => roots.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const repo = (files: Record<string, string>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "controls-check-"));
    roots.push(root);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
    return root;
  };
  const product = (code: string) => `id: a\ncode: ${code}\nevals: { dir: ./evals, core_set: core }\n`;
  const r2App = {
    "apps/a/THREATS.md": "# threats",
    "apps/a/evals/tasks/core/core-001.yaml": "id: core-001\n",
    "apps/a/evals/tasks/safety/safety-001.yaml": "id: safety-001\n",
  };

  it("passes an R2 app that has its controls", () => {
    const result = runControlsCheck({ root: repo({ ...r2App, "apps/a/product.yaml": product("EXT-A2-R2") }) });
    expect(result).toEqual({ exit: 0, output: ["controls: apps/a EXT-A2-R2: ok, 4 checked controls in place"] });
  });

  it("fails the same app at R3, naming each missing control", () => {
    const result = runControlsCheck({ root: repo({ ...r2App, "apps/a/product.yaml": product("EXT-A2-R3") }) });
    expect(result.exit).toBe(1);
    expect(result.output).toEqual([
      "controls: apps/a EXT-A2-R3: 2 of 5 required controls missing",
      "  missing: Expert labels on every eval task: 2 of 2 eval tasks name no expert labeller (labelled_by)",
      "  missing: Fairness evals: no tasks in evals/tasks/fairness/; add tasks that check people are treated fairly",
      "controls: FAIL: add the missing controls, or change the code in product.yaml if the risk tier is wrong",
    ]);
  });

  it("passes at R3 once every task is labelled and a fairness set exists", () => {
    const labelled = "labelled_by: procurement officer\n";
    const root = repo({
      "apps/a/product.yaml": product("EXT-A2-R3"),
      "apps/a/THREATS.md": "# threats",
      "apps/a/evals/tasks/core/core-001.yaml": `id: core-001\n${labelled}`,
      "apps/a/evals/tasks/safety/safety-001.yaml": `id: safety-001\n${labelled}`,
      "apps/a/evals/tasks/fairness/fairness-001.yaml": `id: fairness-001\n${labelled}`,
    });
    expect(runControlsCheck({ root }).exit).toBe(0);
  });

  it("fails an app whose code doesn't resolve, and filters by --app", () => {
    const root = repo({ ...r2App, "apps/a/product.yaml": product("EXT-A2-R4"), "examples/b/product.yaml": product("GEN-A1-R1") });
    expect(productDirs(root)).toEqual(["apps/a", "examples/b"]);
    const all = runControlsCheck({ root });
    expect(all.exit).toBe(1);
    expect(all.output[0]).toMatch(/^controls: apps\/a: code "EXT-A2-R4": R4 products are restricted/);
    expect(runControlsCheck({ root, apps: ["b"] })).toEqual({ exit: 0, output: ["controls: examples/b GEN-A1-R1: ok, 1 checked control in place"] });
    expect(runControlsCheck({ root, apps: ["zzz"] }).exit).toBe(1);
  });

  it("passes on this repository as committed", () => {
    const result = runControlsCheck({ root: repoRootFrom(import.meta.url) });
    expect(result.output.join("\n")).not.toMatch(/missing/);
    expect(result.exit).toBe(0);
  });
});
