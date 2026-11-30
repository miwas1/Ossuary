// The files a running app reads (D-173): its manifests, the skeleton's migrations, Skills and data. On Node
// they come from disk. A Cloudflare Worker has no disk to read them from, so its build bundles them
// (`ossuary-bundle-files`) and its entry registers them here, keyed by their path from the repository root.
//
// Paths stay the same everywhere: the Next.js server build compiles each module's `import.meta.url` to its
// path from the repository root, resolved at run time against one root, so a path computed by any module
// sits under the root this module computes for itself. A lookup that the bundle can't answer falls back to
// `node:fs`, which on a Worker finds nothing, as a missing file should.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A bundled file's contents: text as it is, anything else as base64. */
export type BundledFile = { text: string } | { base64: string };

interface Bundle {
  files: Map<string, BundledFile>;
  /** Folder (from the repository root, "" for the root itself) to the names directly inside it. */
  dirs: Map<string, Map<string, "file" | "dir">>;
}

// On globalThis, because a Worker can hold two copies of this module (its entry's and the server's), and the
// server's copy must see what the entry registered.
const KEY = Symbol.for("ossuary.files");
const SELF = "packages/skeleton/src/runtime/files.ts";

function bundle(): Bundle | undefined {
  return (globalThis as unknown as Record<symbol, Bundle | undefined>)[KEY];
}

/** Register the files a bundled deployment carries. Keys are paths from the repository root, with forward slashes. */
export function registerBundledFiles(entries: Readonly<Record<string, BundledFile>>): void {
  const files = new Map<string, BundledFile>();
  const dirs = new Map<string, Map<string, "file" | "dir">>();
  const add = (dir: string, name: string, kind: "file" | "dir") => {
    let names = dirs.get(dir);
    if (!names) dirs.set(dir, (names = new Map()));
    if (names.get(name) !== "dir") names.set(name, kind);
  };
  for (const [raw, file] of Object.entries(entries)) {
    const key = raw.replace(/^\.?\/+/, "");
    if (key === "" || key.split("/").some((s) => s === "" || s === "." || s === "..")) throw new Error(`bundled file key "${raw}" is not a plain relative path`);
    files.set(key, file);
    const parts = key.split("/");
    for (let i = 0; i < parts.length; i++) add(parts.slice(0, i).join("/"), parts[i]!, i === parts.length - 1 ? "file" : "dir");
  }
  (globalThis as unknown as Record<symbol, Bundle>)[KEY] = { files, dirs };
}

/** Forget the registered files (tests). */
export function clearBundledFiles(): void {
  delete (globalThis as unknown as Record<symbol, Bundle | undefined>)[KEY];
}

let root: string | undefined;
/** The root every module's paths start from: this module's own path without its place in the repository. */
function repoRoot(): string {
  if (root === undefined) {
    const me = fileURLToPath(import.meta.url).split(path.sep).join("/");
    root = me.endsWith(SELF) ? me.slice(0, -SELF.length) : "/";
  }
  return root;
}

/** The bundle key for a path, or undefined when no bundle is registered or the path is outside the root. */
function keyOf(p: string): string | undefined {
  if (!bundle()) return undefined;
  const abs = path.resolve(p).split(path.sep).join("/");
  const r = repoRoot();
  const base = r.endsWith("/") ? r : `${r}/`;
  if (abs === r || abs === base.slice(0, -1)) return "";
  return abs.startsWith(base) ? abs.slice(base.length) : undefined;
}

function decode(f: BundledFile): Buffer {
  return "text" in f ? Buffer.from(f.text, "utf8") : Buffer.from(f.base64, "base64");
}

export interface DirEntry {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

/** The subset of `node:fs` the skeleton and its apps read with, answered from the bundle first. */
export const files = {
  existsSync(p: string): boolean {
    const key = keyOf(p);
    if (key !== undefined) {
      const b = bundle()!;
      if (b.files.has(key) || b.dirs.has(key)) return true;
    }
    return fs.existsSync(p);
  },

  readFileSync: ((p: string, encoding?: BufferEncoding) => {
    const key = keyOf(p);
    const f = key === undefined ? undefined : bundle()!.files.get(key);
    if (f) {
      if (encoding === undefined) return decode(f);
      return "text" in f && (encoding === "utf8" || encoding === "utf-8") ? f.text : decode(f).toString(encoding);
    }
    return encoding === undefined ? fs.readFileSync(p) : fs.readFileSync(p, encoding);
  }) as {
    (p: string): Buffer;
    (p: string, encoding: BufferEncoding): string;
  },

  readdirSync: ((p: string, opts?: { withFileTypes: true }) => {
    const key = keyOf(p);
    const names = key === undefined ? undefined : bundle()!.dirs.get(key);
    if (names) {
      const sorted = [...names.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (!opts?.withFileTypes) return sorted.map(([name]) => name);
      return sorted.map(([name, kind]): DirEntry => ({ name, isFile: () => kind === "file", isDirectory: () => kind === "dir" }));
    }
    return opts?.withFileTypes ? fs.readdirSync(p, { withFileTypes: true }) : fs.readdirSync(p);
  }) as {
    (p: string): string[];
    (p: string, opts: { withFileTypes: true }): DirEntry[];
  },
};

/** True when this process serves its files from a registered bundle (a Worker) rather than from disk. */
export function filesAreBundled(): boolean {
  return bundle() !== undefined;
}
