// pnpm controls:check [--app <name>]: fail when an app lacks a control its code's risk tier requires
// (framework §3.4, plan §5). Part of `pnpm verify`, so changing the code in product.yaml changes what verify
// demands. It reads every product.yaml under apps/ and examples/; /bones shows the same report.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { readControlFacts, requiredControls } from "../packages/skeleton/src/manifest/controls.ts";
import { resolvePolicy } from "../packages/skeleton/src/manifest/policy.ts";
import { repoRootFrom } from "./lib/walk.ts";

/** App folders (repo-relative) that hold a product.yaml. */
export function productDirs(root: string): string[] {
  return ["apps", "examples"].flatMap((top) => {
    const dir = path.join(root, top);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, "product.yaml")))
      .map((d) => `${top}/${d.name}`)
      .sort();
  });
}

interface Manifest {
  code?: unknown;
  release?: { threshold?: unknown };
  evals?: { dir?: unknown; core_set?: unknown };
}

export function runControlsCheck(opts: { root: string; apps?: readonly string[] }): { exit: 0 | 1; output: string[] } {
  const output: string[] = [];
  let failed = 0;
  let dirs = productDirs(opts.root);
  if (opts.apps?.length) dirs = dirs.filter((d) => opts.apps!.includes(path.basename(d)));
  if (dirs.length === 0) return { exit: 1, output: [`controls: no app${opts.apps?.length ? ` named ${opts.apps.join(", ")}` : ""} has a product.yaml`] };
  for (const rel of dirs) {
    const dir = path.join(opts.root, rel);
    let report;
    try {
      const doc = (parse(fs.readFileSync(path.join(dir, "product.yaml"), "utf8")) ?? {}) as Manifest;
      if (typeof doc.code !== "string") throw new Error("product.yaml has no code");
      const threshold = typeof doc.release?.threshold === "number" ? doc.release.threshold : undefined;
      const evalsDir = typeof doc.evals?.dir === "string" ? doc.evals.dir : "./evals";
      const coreSet = typeof doc.evals?.core_set === "string" ? doc.evals.core_set : "core";
      const policy = resolvePolicy(doc.code, { threshold });
      report = requiredControls(policy, readControlFacts(dir, { evals: { dir: evalsDir, core_set: coreSet } }));
    } catch (err) {
      output.push(`controls: ${rel}: ${(err as Error).message}`);
      failed++;
      continue;
    }
    const checked = report.controls.filter((c) => c.status !== "unchecked").length;
    if (report.missing === 0) {
      output.push(`controls: ${rel} ${report.code}: ok, ${checked} checked control${checked === 1 ? "" : "s"} in place`);
      continue;
    }
    failed++;
    output.push(`controls: ${rel} ${report.code}: ${report.missing} of ${checked} required controls missing`);
    for (const c of report.controls.filter((x) => x.status === "missing")) output.push(`  missing: ${c.label}: ${c.detail}`);
  }
  if (failed > 0) output.push(`controls: FAIL: add the missing controls, or change the code in product.yaml if the risk tier is wrong`);
  return { exit: failed > 0 ? 1 : 0, output };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const apps: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--app") apps.push(...String(args[++i] ?? "").split(",").filter(Boolean));
    else if (a.startsWith("--app=")) apps.push(...a.slice("--app=".length).split(",").filter(Boolean));
    else {
      console.error("usage: pnpm controls:check [--app <name>]");
      process.exit(2);
    }
  }
  const result = runControlsCheck({ root: repoRootFrom(import.meta.url), apps });
  for (const line of result.output) (result.exit === 0 ? console.log : console.error)(line);
  process.exitCode = result.exit;
}
