// create-ossuary <name> --code <code> [--example] --purpose "<clause>" [--samples "a|b|c|d|e"] [--port n]
// Run from the repo with `pnpm create-ossuary ...` (D-95). Writes a new app under apps/ or examples/.
import fs from "node:fs";
import path from "node:path";
import { scaffold, ScaffoldError, type ScaffoldOptions } from "./scaffold.ts";

export function parseArgs(argv: readonly string[]): ScaffoldOptions & { root?: string } {
  const out: Partial<ScaffoldOptions> & { root?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new ScaffoldError(`${a} needs a value`);
      return v;
    };
    if (a === "--code") out.code = next();
    else if (a === "--example") out.example = true;
    else if (a === "--purpose") out.purpose = next();
    else if (a === "--samples") out.samples = next().split("|");
    else if (a === "--port") out.port = Number(next());
    else if (a === "--root") out.root = next();
    else if (a.startsWith("--")) throw new ScaffoldError(`unknown flag ${a}`);
    else if (out.name === undefined) out.name = a;
    else throw new ScaffoldError(`unexpected argument "${a}"`);
  }
  if (!out.name) throw new ScaffoldError("give the app a name: create-ossuary <name> --code <code> --purpose \"...\"");
  if (!out.code) throw new ScaffoldError("--code is required, for example --code GEN-A1-R1");
  return { ...out, name: out.name, code: out.code, purpose: out.purpose ?? "" };
}

function repoRoot(from: string): string {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    if (path.dirname(dir) === dir) throw new ScaffoldError("run create-ossuary inside the Ossuary repo (no pnpm-workspace.yaml found)");
  }
}

/** Write the scaffold. Refuses to touch an existing folder. */
export function write(root: string, opts: ScaffoldOptions): { dir: string; count: number } {
  const { dir, files } = scaffold(opts);
  const target = path.join(root, dir);
  if (fs.existsSync(target)) throw new ScaffoldError(`${dir} already exists; pick another name`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(target);
  for (const [rel, text] of files) {
    fs.mkdirSync(path.dirname(path.join(target, rel)), { recursive: true });
    fs.writeFileSync(path.join(target, rel), text, { flag: "wx" });
  }
  return { dir, count: files.size };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const root = args.root ?? repoRoot(process.env.INIT_CWD ?? process.cwd());
    const { dir, count } = write(root, args);
    console.log(`create-ossuary: raised ${dir} (${count} files)`);
    console.log(`next: pnpm install, then pnpm --filter ${args.name} test and pnpm eval --app ${args.name} --set core --k 3`);
  } catch (err) {
    console.error(`create-ossuary: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
