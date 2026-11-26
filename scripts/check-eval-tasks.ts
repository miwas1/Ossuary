// pnpm evals:check <base> <head>: fail when the commit range changes, moves or deletes an existing
// eval task file (D-32, 02 Requirement 9.4). There is no label override: a task is never edited.
import { execFileSync } from "node:child_process";
import { appendOnlyViolations, isTaskFile } from "../packages/skeleton/src/evals/append-only.ts";
import { repoRootFrom } from "./lib/walk.ts";

const root = repoRootFrom(import.meta.url);

function taskFiles(rev: string): Map<string, string> {
  const out = execFileSync("git", ["ls-tree", "-r", rev], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = new Map<string, string>();
  for (const line of out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [, type, hash] = line.slice(0, tab).split(" ");
    const file = line.slice(tab + 1);
    if (type === "blob" && hash && isTaskFile(file)) files.set(file, hash);
  }
  return files;
}

const [base, head = "HEAD"] = process.argv.slice(2);
if (!base) {
  console.error("usage: pnpm evals:check <base-ref> [head-ref]");
  process.exit(2);
}
const violations = appendOnlyViolations(taskFiles(base), taskFiles(head));
for (const v of violations) console.error(`${v.path}: ${v.kind} (eval tasks are append-only, D-32)`);
if (violations.length > 0) {
  console.error(`evals:check: ${violations.length} existing task file(s) changed between ${base} and ${head}`);
  process.exitCode = 1;
} else {
  console.log(`evals:check: ok, ${taskFiles(head).size} task files, none changed since ${base}`);
}
