// The ossuary CLI. `pnpm eval ...` runs `ossuary eval ...` from the repo root (Requirement 14).
import fs from "node:fs";
import path from "node:path";
import { evalMain } from "./evals/cli.ts";
import { bundleFilesMain } from "./workers/bundle-files.ts";

function repoRoot(from: string): string {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    if (path.dirname(dir) === dir) return path.resolve(from);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command !== "eval" && command !== "bundle-files") {
  console.error("usage: ossuary eval [--app <id>] [--set <name> | --sets <a,b>] [--k <n>] [--sample <n>] [--changed] [--provider fake|live] [--db <url>]");
  console.error("       ossuary bundle-files [--app <folder>] [--out <file>]");
  process.exit(2);
}
try {
  const root = repoRoot(process.cwd());
  process.exitCode = command === "eval" ? await evalMain(rest, { root }) : await bundleFilesMain(rest, { root });
} catch (err) {
  console.error(`ossuary ${command}: ${(err as Error).message}`);
  process.exitCode = 1;
}
