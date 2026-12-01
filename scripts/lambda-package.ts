// pnpm --filter <app> lambda:package — turns an app's Next.js standalone build into an AWS Lambda Web
// Functions package at apps/<app>/.lambda (D-180). Run it after `next build`; the app's lambda:package script
// does both.
//
// A Web Function runs a plain Node HTTP server on Arm64 Linux and tells it where to listen in
// AWS_LAMBDA_HTTP_ENDPOINT. The package is the standalone output (the same files the Dockerfile copies), with:
// - pnpm's symlinks kept as relative links inside the package (lambda:deploy zips them as links);
// - .next/static beside the server, as the Dockerfile places it;
// - sharp's Linux Arm64 binaries, installed by pnpm-workspace.yaml's supportedArchitectures;
// - an index.js that maps AWS_LAMBDA_HTTP_ENDPOINT onto the HOSTNAME and PORT Next.js reads;
// - no .env file of any kind: settings reach the function as revision variables (lambda-deploy.ts).
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const appDir = path.resolve(arg("--app") ?? ".");
const app = path.basename(appDir);
const standalone = path.join(appDir, ".next", "standalone");
const out = path.join(appDir, ".lambda");

if (!fs.existsSync(path.join(standalone, "apps", app, "server.js"))) {
  console.error(`lambda:package: no standalone build at ${path.relative(repoRoot, standalone)}; run next build first`);
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
// verbatimSymlinks keeps pnpm's links relative, so they still resolve inside the package wherever it is unzipped.
fs.cpSync(standalone, out, { recursive: true, verbatimSymlinks: true });

// The standalone trace leaves out the browser assets: the server serves .next/static (CSS, JS, fonts and images
// that CSS imports) and public from beside server.js, so both go where the Dockerfile puts them.
const serverDir = path.join(out, "apps", app);
fs.cpSync(path.join(appDir, ".next", "static"), path.join(serverDir, ".next", "static"), { recursive: true });
if (fs.existsSync(path.join(appDir, "public"))) fs.cpSync(path.join(appDir, "public"), path.join(serverDir, "public"), { recursive: true });

/** Remove env files and local blob folders wherever the trace put them: nothing secret or local ships. */
function prune(dir: string): string[] {
  const removed: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (/^\.env($|\.)/.test(entry.name) && !entry.name.endsWith(".example")) {
      fs.rmSync(p, { recursive: true, force: true });
      removed.push(path.relative(out, p));
    } else if (entry.isDirectory() && /^\.blobs/.test(entry.name)) {
      fs.rmSync(p, { recursive: true, force: true });
      removed.push(path.relative(out, p));
    } else if (entry.isDirectory()) {
      removed.push(...prune(p));
    }
  }
  return removed;
}
const pruned = prune(out);

/** sharp loads @img/sharp-<platform>; Lambda is linux-arm64, so copy those two packages where sharp finds them. */
function addSharpArm64(): string {
  const store = path.join(out, "node_modules", ".pnpm");
  const sharpDir = fs.existsSync(store) ? fs.readdirSync(store).find((d) => /^sharp@/.test(d)) : undefined;
  if (!sharpDir) return "sharp not in this app's build; nothing to add";
  const pkg = JSON.parse(fs.readFileSync(path.join(store, sharpDir, "node_modules", "sharp", "package.json"), "utf8")) as { version: string; optionalDependencies?: Record<string, string> };
  const added: string[] = [];
  for (const name of ["@img/sharp-linux-arm64", "@img/sharp-libvips-linux-arm64"]) {
    const version = pkg.optionalDependencies?.[name];
    if (!version) continue;
    const src = path.join(repoRoot, "node_modules", ".pnpm", `${name.replace("/", "+")}@${version}`, "node_modules", name);
    if (!fs.existsSync(src)) {
      console.error(`lambda:package: ${name}@${version} is not installed; run pnpm install (pnpm-workspace.yaml lists linux arm64 in supportedArchitectures)`);
      process.exit(1);
    }
    // Siblings under node_modules/@img: the sharp binary finds libvips at ../../sharp-libvips-linux-arm64/lib.
    fs.cpSync(src, path.join(out, "node_modules", name), { recursive: true, dereference: true });
    added.push(`${name}@${version}`);
  }
  return `sharp ${pkg.version} for linux-arm64: ${added.join(", ")}`;
}
const sharp = addSharpArm64();

/** Lambda runs Linux Arm64 with glibc: drop sharp's binaries for other platforms, the bulk of the package. */
function dropOtherPlatforms(dir: string): number {
  let dropped = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // pnpm links to those folders go too, so no link is left pointing at nothing.
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const p = path.join(dir, entry.name);
    // node_modules/@img/sharp-linux-x64, and pnpm's store folder node_modules/.pnpm/@img+sharp-linux-x64@0.34.5
    if (/^(@img\+)?sharp-(libvips-)?(linux-(x64|arm|s390x|ppc64|riscv64|wasm32)|linuxmusl-.*|darwin-.*|win32-.*|wasm32)(@|$)/.test(entry.name)) {
      fs.rmSync(p, { recursive: true, force: true });
      dropped++;
    } else if (entry.isDirectory()) {
      dropped += dropOtherPlatforms(p);
    }
  }
  return dropped;
}
const droppedPlatforms = dropOtherPlatforms(path.join(out, "node_modules"));

fs.writeFileSync(
  path.join(out, "index.js"),
  `// Entry for AWS Lambda Web Functions (D-180), written by scripts/lambda-package.ts.
// Lambda names the address to listen on in AWS_LAMBDA_HTTP_ENDPOINT ("host:port"); the Next.js standalone
// server reads HOSTNAME and PORT, so map one onto the other, then start the server. The fallback is for local runs.
const endpoint = process.env.AWS_LAMBDA_HTTP_ENDPOINT || "127.0.0.1:3000";
const at = endpoint.lastIndexOf(":");
process.env.HOSTNAME = endpoint.slice(0, at).replace(/^\\[|\\]$/g, "");
process.env.PORT = endpoint.slice(at + 1);
process.env.NODE_ENV = "production";
// server.js is an ES module (the app's package.json says "type": "module"), and Lambda's loader refuses to
// require() one, so it is imported.
import("./apps/${app}/server.js").catch((err) => {
  console.error(err);
  process.exit(1);
});
`,
);
// The entry is CommonJS, like server.js. A package.json of its own keeps it so wherever the folder sits (inside
// apps/<app>, whose package.json says "type": "module", Node would read it as an ES module), and names it as the
// entry the deploy command looks for.
fs.writeFileSync(path.join(out, "package.json"), `${JSON.stringify({ name: `ossuary-${app}-lambda`, private: true, type: "commonjs", main: "index.js" }, null, 2)}\n`);

function size(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? size(p) : fs.lstatSync(p).size;
  }
  return total;
}
const mb = size(out) / 1024 / 1024;
console.log(`lambda:package: ${path.relative(repoRoot, out)} (${mb.toFixed(0)} MB unzipped, limit 512 MB)`);
console.log(`lambda:package: ${sharp}`);
console.log(`lambda:package: ${droppedPlatforms} sharp binary folders for other platforms left out`);
if (pruned.length) console.log(`lambda:package: left out ${pruned.join(", ")}`);
if (mb > 512) {
  console.error("lambda:package: the package is over Lambda Web Functions' 512 MB limit");
  process.exit(1);
}
