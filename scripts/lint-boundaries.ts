// pnpm lint:boundaries: vendor SDKs only in the gateway providers, apps only through @ossuary/skeleton.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { aliasTarget, aliasViolations, checkFile, exportKeys, packageAliases, resolveImportsField, type Violation } from "./lib/boundaries.ts";
import { repoRootFrom, walkFiles } from "./lib/walk.ts";

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"];

/** `npm:` aliases in pnpm-workspace.yaml catalogs and overrides, as [alias, target, line]. */
function workspaceAliases(text: string): [string, string, number][] {
  let doc: Record<string, unknown>;
  try {
    doc = (parse(text) as Record<string, unknown> | null) ?? {};
  } catch {
    return [];
  }
  const maps = [doc.catalog, doc.overrides, ...Object.values((doc.catalogs as Record<string, unknown> | undefined) ?? {})];
  return maps.flatMap((m) =>
    m && typeof m === "object"
      ? Object.entries(m as Record<string, unknown>).flatMap(([name, v]): [string, string, number][] => {
          const target = aliasTarget(v);
          return target ? [[name, target, text.slice(0, Math.max(0, text.indexOf(name))).split("\n").length]] : [];
        })
      : [],
  );
}

export function lintBoundaries(root: string): { files: number; violations: Violation[] } {
  const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
  const skeletonPkg = JSON.parse(read("packages/skeleton/package.json")) as { exports?: unknown };
  const violations: Violation[] = [];

  // Package aliases: flag any that hides a restricted package, and follow every alias at import sites.
  const aliases = new Map<string, string>();
  const manifests = walkFiles(root, ["package.json"]).filter((f) => path.posix.basename(f) === "package.json");
  const declared: [string, [string, string, number][]][] = manifests.map((f) => [f, packageAliases(read(f))]);
  if (fs.existsSync(path.join(root, "pnpm-workspace.yaml"))) declared.push(["pnpm-workspace.yaml", workspaceAliases(read("pnpm-workspace.yaml"))]);
  for (const [file, list] of declared) {
    violations.push(...aliasViolations(file, list));
    for (const [alias, target] of list) aliases.set(alias, target);
  }

  // `#` subpath imports resolve through the nearest package.json's `imports` field.
  const importsOf = new Map<string, { dir: string; imports: unknown } | null>();
  const nearestPackage = (dir: string): { dir: string; imports: unknown } | null => {
    if (importsOf.has(dir)) return importsOf.get(dir)!;
    const manifest = dir ? `${dir}/package.json` : "package.json";
    let found: { dir: string; imports: unknown } | null;
    if (fs.existsSync(path.join(root, manifest))) {
      found = { dir, imports: (JSON.parse(read(manifest)) as { imports?: unknown }).imports };
    } else found = dir ? nearestPackage(path.posix.dirname(dir) === "." ? "" : path.posix.dirname(dir)) : null;
    importsOf.set(dir, found);
    return found;
  };
  const resolveSubpath = (file: string, specifier: string): string[] | null => {
    const dir = path.posix.dirname(file);
    const pkg = nearestPackage(dir === "." ? "" : dir);
    const targets = pkg ? resolveImportsField(pkg.imports, specifier) : null;
    return targets?.map((t) => (t.startsWith(".") ? `./${path.posix.normalize(path.posix.join(pkg!.dir, t))}` : t)) ?? null;
  };

  const ctx = { skeletonExports: exportKeys(skeletonPkg.exports), aliases, resolveSubpath };
  const files = walkFiles(root, EXTENSIONS);
  violations.push(...files.flatMap((file) => checkFile(file, read(file), ctx)));
  return { files: files.length, violations };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = repoRootFrom(import.meta.url);
  const { files, violations } = lintBoundaries(root);
  for (const v of violations) console.error(`${v.file}:${v.line}  ${v.specifier}  ${v.rule}: ${v.message}`);
  if (violations.length > 0) {
    console.error(`lint:boundaries: ${violations.length} violation(s) in ${files} files scanned`);
    process.exitCode = 1;
  } else {
    console.log(`lint:boundaries: ok, ${files} files scanned`);
  }
}
