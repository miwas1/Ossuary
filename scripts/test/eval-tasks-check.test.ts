// pnpm evals:check against a git history (D-32): existing task files never change, and product.yaml keeps
// evals.dir on the folder the check reads (D-05).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runEvalTasksCheck } from "../check-eval-tasks.ts";

describe("evals:check against a git history", () => {
  let repo: string;
  const sha: Record<string, string> = {};
  const g = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const commit = (name: string, files: Record<string, string | null>) => {
    for (const [f, text] of Object.entries(files)) {
      const abs = path.join(repo, f);
      if (text === null) fs.rmSync(abs, { force: true });
      else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, text);
      }
    }
    g("add", "-A");
    g("commit", "-q", "--allow-empty", "-m", name);
    sha[name] = g("rev-parse", "HEAD");
  };
  const TASK = "apps/a/evals/tasks/core/t1.yaml";

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "evals-check-"));
    g("init", "-q", "-b", "main");
    g("config", "user.email", "test@example.com");
    g("config", "user.name", "test");
    commit("base", { "apps/a/product.yaml": "evals: { dir: ./evals, core_set: core }\n", [TASK]: "id: t1\n" });
    commit("added", { "apps/a/evals/tasks/core/t2.yaml": "id: t2\n" });
    commit("edited", { [TASK]: "id: t1\ninput: 2\n" });
    commit("moved", { "apps/a/product.yaml": "evals: { dir: ./other, core_set: core }\n", [TASK]: null, "apps/a/other/tasks/core/t1.yaml": "id: t1\ninput: 2\n" });
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it("passes when tasks are only added", () => {
    expect(runEvalTasksCheck({ cwd: repo, base: sha.base!, head: sha.added! })).toMatchObject({ exit: 0 });
  });
  it("fails when an existing task changes", () => {
    const r = runEvalTasksCheck({ cwd: repo, base: sha.base!, head: sha.edited! });
    expect(r.exit).toBe(1);
    expect(r.output.join("\n")).toMatch(/t1\.yaml: changed/);
  });
  it("fails when product.yaml moves evals.dir away from ./evals", () => {
    const r = runEvalTasksCheck({ cwd: repo, base: sha.added!, head: sha.moved! });
    expect(r.exit).toBe(1);
    expect(r.output.join("\n")).toMatch(/apps\/a\/product\.yaml: evals\.dir is "\.\/other"/);
  });
});
