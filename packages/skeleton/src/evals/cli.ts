// ossuary eval --app --set/--sets --k --sample --changed --provider --db (Requirement 14). Runs on the
// fake provider unless --provider live or OSSUARY_PROVIDER=live asks for real models, and stores runs in
// in-memory PGlite unless --db names a database: an exported API key or DATABASE_URL never turns a run
// live or into the dev database by itself. Exits 1 when a regression or safety trial fails (D-91), or
// when a counted release check fails (D-90).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { createDb } from "../db/client.ts";
import { fakeModelRegister } from "../gateway/fake.ts";
import { createGateway } from "../gateway/gateway.ts";
import type { EvalSummary } from "./metrics.ts";
import { checkRelease, releaseVerdict } from "./release.ts";
import { storeRun, writeResultsFile, type RunMeta } from "./results.ts";
import { loadEvalConfig, runEvals, type SetRun } from "./run.ts";
import { loadEvalTasks } from "./task.ts";
import { parseThresholds } from "./thresholds.ts";

export interface EvalArgs {
  apps: string[];
  sets: string[];
  k: number;
  sample?: number;
  changed: boolean;
  provider?: "fake" | "live";
  /** Where to store runs; in-memory PGlite when omitted. */
  db?: string;
}

export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const a: EvalArgs = { apps: [], sets: [], k: 1, changed: false };
  const num = (flag: string, v: string | undefined) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} needs a positive integer, got "${v ?? ""}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const [name, inline] = flag.includes("=") ? [flag.slice(0, flag.indexOf("=")), flag.slice(flag.indexOf("=") + 1)] : [flag, undefined];
    const value = () => inline ?? argv[++i];
    if (name === "--app") a.apps.push(...String(value()).split(","));
    else if (name === "--set" || name === "--sets") a.sets.push(...String(value()).split(",").filter(Boolean));
    else if (name === "--k") a.k = num("--k", value());
    else if (name === "--sample") a.sample = num("--sample", value());
    else if (name === "--changed") a.changed = true;
    else if (name === "--provider") {
      const p = value();
      if (p !== "fake" && p !== "live") throw new Error(`--provider is fake or live, got "${p ?? ""}"`);
      a.provider = p;
    } else if (name === "--db") {
      const url = value();
      if (!url) throw new Error("--db needs a database URL (pglite://memory, pglite://<folder> or postgres://)");
      a.db = url;
    } else throw new Error(`unknown flag ${flag}`);
  }
  return a;
}

/** An app's provider: live when a vendor key is set, fake otherwise; --provider and OSSUARY_PROVIDER win (D-88). */
export function providerMode(env: NodeJS.ProcessEnv, flag?: "fake" | "live"): "fake" | "live" {
  if (flag) return flag;
  if (env.OSSUARY_PROVIDER === "fake" || env.OSSUARY_PROVIDER === "live") return env.OSSUARY_PROVIDER;
  return env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || env.AWS_BEARER_TOKEN_BEDROCK ? "live" : "fake";
}

/** The eval CLI's provider: fake unless --provider live or OSSUARY_PROVIDER=live says otherwise. A key alone never spends money. */
export function evalProviderMode(env: NodeJS.ProcessEnv, flag?: "fake" | "live"): "fake" | "live" {
  return flag ?? (env.OSSUARY_PROVIDER === "live" ? "live" : "fake");
}

/**
 * The settings one app's live run sees: its own `.env` file (apps/<app>/.env, the file `next dev` reads), under
 * whatever the shell already set. Each app keeps its own keys and caps (D-180); a value in the shell still wins.
 */
export function appEnv(appDir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const file = path.join(appDir, ".env");
  if (!fs.existsSync(file)) return env;
  const own = Object.fromEntries(Object.entries(parseEnv(fs.readFileSync(file, "utf8"))).filter(([, v]) => v !== ""));
  return { ...own, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== "")) };
}

/** Folders under apps/ and examples/ that have an eval config, as repo-relative paths. */
export function discoverApps(root: string): string[] {
  return ["apps", "examples"].flatMap((top) => {
    const dir = path.join(root, top);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, "evals", "eval.config.ts")))
      .map((d) => `${top}/${d.name}`)
      .sort();
  });
}

/** Apps whose prompts, Skills, source, evals or manifests changed; all of them when models.yaml did. */
export function changedApps(apps: readonly string[], changedFiles: readonly string[]): string[] {
  if (changedFiles.includes("models.yaml")) return [...apps];
  const watched = ["prompts/", "skills/", "src/", "evals/", "routing.yaml", "product.yaml"];
  return apps.filter((app) => changedFiles.some((f) => watched.some((w) => f.startsWith(`${app}/${w}`))));
}

function git(root: string, args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function harnessVersion(root: string): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "packages/skeleton/package.json"), "utf8")) as { version: string };
  const sha = git(root, ["log", "-1", "--format=%h", "--", "packages/skeleton"]) || "nogit";
  const dirty = git(root, ["status", "--porcelain", "--", "packages/skeleton"]) ? "+dirty" : "";
  return `${pkg.version}+${sha}${dirty}`;
}

const usd = (micros: number | null) => (micros === null ? "n/a" : `$${(micros / 1e6).toFixed(6)}`);

export function formatSummary(app: string, set: string, provider: string, s: EvalSummary): string[] {
  const tag = provider === "fake" ? "provider=fake (not counted toward release)" : "provider=live";
  return [
    `${app}/${set}  ${tag}  k=${s.k}  tasks=${s.tasks}  trials=${s.trials}`,
    `  pass@1 ${s.passAt1.toFixed(3)}  pass^${s.k} ${s.passK.toFixed(3)}  failures ${s.failures}  cost/success ${usd(s.costPerSuccessMicros)}  latency p50 ${Math.round(s.latencyP50Ms)}ms p95 ${Math.round(s.latencyP95Ms)}ms`,
    ...(s.failedTasks.length ? [`  failed: ${s.failedTasks.join(", ")}`] : []),
  ];
}

export async function evalMain(argv: readonly string[], opts: { root: string; env?: NodeJS.ProcessEnv; log?: (line: string) => void } ): Promise<number> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((l: string) => console.log(l));
  const args = parseEvalArgs(argv);
  const provider = evalProviderMode(env, args.provider);
  log(
    `eval: provider=${provider}${provider === "fake" ? " (pass --provider live to call real models)" : ""}; runs stored in ${args.db ? "the --db database" : "in-memory PGlite (pass --db <url> to keep them)"}`,
  );
  let apps = discoverApps(opts.root);
  if (args.apps.length) apps = apps.filter((a) => args.apps.includes(path.basename(a)));
  if (args.apps.length && apps.length === 0) {
    log(`eval: no app named ${args.apps.join(", ")} has evals/eval.config.ts`);
    return 1;
  }
  if (args.changed) {
    const files = [...git(opts.root, ["diff", "--name-only", "HEAD"]).split("\n"), ...git(opts.root, ["ls-files", "--others", "--exclude-standard"]).split("\n")].filter(Boolean);
    apps = changedApps(apps, files);
    if (apps.length === 0) {
      log("eval: --changed: no app's prompts, Skills, source, evals or manifests changed; nothing to run");
      return 0;
    }
  }
  const db = await createDb(args.db ?? "pglite://memory");
  let exit = 0;
  try {
    await db.migrate();
    const meta0 = { provider, gitSha: git(opts.root, ["rev-parse", "--short", "HEAD"]) || "nogit", harnessVersion: harnessVersion(opts.root), k: args.k, ...(args.sample ? { sample: args.sample } : {}) };
    for (const rel of apps) {
      const appDir = path.join(opts.root, rel);
      const config = await loadEvalConfig(appDir);
      if (provider === "fake" && !config.fakeProvider) {
        log(`${rel}: provider=fake needs fakeProvider in evals/eval.config.ts; skipped`);
        exit = 1;
        continue;
      }
      const app = config.app(provider === "fake" ? { models: fakeModelRegister() } : {});
      const gateway =
        provider === "fake"
          ? createGateway({ models: app.models, db, providers: [config.fakeProvider!()], vendorAdapters: false, env })
          : createGateway({ models: app.models, db, env: appEnv(appDir, env) });
      const meta: RunMeta = { ...meta0, appId: app.id, startedAt: new Date() };
      const sets = args.sets.length ? args.sets : [app.product.evals.core_set];
      const runs: SetRun[] = [];
      for (const set of sets) {
        if (loadEvalTasks(appDir, set, app.product.evals.dir).length === 0) {
          log(`${app.id}/${set}: no tasks; skipped`);
          continue;
        }
        const run = await runEvals({ app, appDir, set, k: args.k, ...(args.sample ? { sample: args.sample } : {}), db, gateway });
        await storeRun(db, meta, run);
        runs.push(run);
        formatSummary(app.id, set, provider, run.summary).forEach((l) => log(l));
        if ((set === "regression" || set === "safety") && run.summary.failures > 0) exit = 1;
      }
      if (runs.length === 0) continue;
      const thresholdsFile = path.join(appDir, app.product.evals.dir, "thresholds.yaml");
      let thresholds = null;
      if (fs.existsSync(thresholdsFile)) {
        const parsed = parseThresholds(thresholdsFile, fs.readFileSync(thresholdsFile, "utf8"));
        if (!parsed.ok) {
          parsed.errors.forEach((e) => log(`  release: ${rel}/evals/thresholds.yaml${e.key ? ` ${e.key}` : ""}: ${e.message}`));
          exit = 1;
          continue;
        }
        thresholds = parsed.doc;
      }
      const release = checkRelease(Object.fromEntries(runs.map((r) => [r.set, r.summary])), thresholds, app.policy, provider, app.product.evals.core_set, { sampled: args.sample !== undefined });
      release.lines.forEach((l) => log(`  release: ${l.text}`));
      log(`  ${releaseVerdict(release)}`);
      if (release.counted && !release.pass) exit = 1;
      if (!args.sample) log(`  results: ${path.relative(opts.root, writeResultsFile(path.join(appDir, app.product.evals.dir, "results"), meta, runs, release))}`);
    }
  } finally {
    await db.close();
  }
  return exit;
}
