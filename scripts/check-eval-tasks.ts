// pnpm evals:check <base> <head>: fail when the commit range changes, moves or deletes an existing
// eval task file (D-32, 02 Requirement 9.4). There is no label override: a task is never edited.
// It also fails when a product.yaml at the head points evals.dir away from ./evals, because this check
// only sees task files under evals/tasks/ (D-05).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendOnlyViolations, isTaskFile } from "../packages/skeleton/src/evals/append-only.ts";
import { evalsDirProblems, isProductFile } from "../packages/skeleton/src/evals/dir.ts";
import { repoRootFrom } from "./lib/walk.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** Every blob at `rev` whose path passes `keep`, as path → blob hash. */
function blobs(cwd: string, rev: string, keep: (file: string) => boolean): Map<string, string> {
  const files = new Map<string, string>();
  for (const line of git(cwd, ["ls-tree", "-r", rev]).split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [, type, hash] = line.slice(0, tab).split(" ");
    const file = line.slice(tab + 1);
    if (type === "blob" && hash && keep(file)) files.set(file, hash);
  }
  return files;
}

export function runEvalTasksCheck(opts: { cwd: string; base: string; head: string }): { exit: 0 | 1; output: string[] } {
  const { cwd, base, head } = opts;
  const output: string[] = [];
  const products = [...blobs(cwd, head, isProductFile).keys()].map((f) => [f, git(cwd, ["show", `${head}:${f}`])] as const);
  const dirProblems = evalsDirProblems(products);
  for (const p of dirProblems) output.push(`${p.file}: ${p.message} (D-05)`);
  const headTasks = blobs(cwd, head, isTaskFile);
  const violations = appendOnlyViolations(blobs(cwd, base, isTaskFile), headTasks);
  for (const v of violations) output.push(`${v.path}: ${v.kind} (eval tasks are append-only, D-32)`);
  if (violations.length > 0) output.push(`evals:check: ${violations.length} existing task file(s) changed between ${base} and ${head}`);
  if (dirProblems.length > 0 || violations.length > 0) return { exit: 1, output };
  return { exit: 0, output: [`evals:check: ok, ${headTasks.size} task files, none changed since ${base}`] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [base, head = "HEAD"] = process.argv.slice(2);
  if (!base) {
    console.error("usage: pnpm evals:check <base-ref> [head-ref]");
    process.exit(2);
  }
  const result = runEvalTasksCheck({ cwd: repoRootFrom(import.meta.url), base, head });
  for (const line of result.output) (result.exit === 0 ? console.log : console.error)(line);
  process.exitCode = result.exit;
}
