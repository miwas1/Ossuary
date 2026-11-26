// scaffold(): options in, a map of relative path → file contents out (Requirement 22). Pure: the
// writer in index.ts is the only part that touches the disk.
import { resolvePolicy } from "@ossuary/skeleton";
import * as t from "./templates.ts";

export interface ScaffoldOptions {
  name: string;
  code: string;
  /** Under examples/ instead of apps/. */
  example?: boolean;
  /** What the app does, as a clause: "writes a short, funny epitaph for a retired piece of software". */
  purpose: string;
  /** Five sample inputs for the seed eval set. */
  samples?: readonly string[];
  port?: number;
}

export class ScaffoldError extends Error {
  override name = "ScaffoldError";
}

const TEMPLATED = new Set(["GEN", "EXT"]);

export function titleOf(name: string): string {
  return name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function scaffold(opts: ScaffoldOptions): { dir: string; files: Map<string, string> } {
  if (!/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(opts.name)) throw new ScaffoldError(`app name "${opts.name}" must be kebab-case, 3 to 40 characters, starting with a letter`);
  // resolvePolicy throws a PolicyError for a bad code and refuses R4 (framework §3.3).
  const policy = resolvePolicy(opts.code);
  if (!TEMPLATED.has(policy.archetype)) {
    throw new ScaffoldError(`${policy.code}: the ${policy.pattern} pattern isn't built yet, so create-ossuary can't raise ${policy.archetype} apps (only GEN and EXT)`);
  }
  const purpose = opts.purpose.trim().replace(/\.$/, "");
  if (!purpose) throw new ScaffoldError("--purpose is required: say what the app does, for example \"writes a short epitaph\"");
  const samples = (opts.samples ?? []).map((s) => s.trim()).filter(Boolean);
  while (samples.length < 5) samples.push(`sample ${samples.length + 1}`);
  const dir = `${opts.example ? "examples" : "apps"}/${opts.name}`;
  const c: t.TemplateContext = {
    name: opts.name,
    title: titleOf(opts.name),
    code: policy.code,
    archetype: policy.archetype as "GEN" | "EXT",
    autonomy: policy.autonomy,
    risk: policy.risk,
    dir,
    purpose,
    samples: samples.slice(0, 5),
    port: opts.port ?? (opts.example ? 3010 : 3003),
    northStar: policy.northStar,
    pricingUnit: policy.pricingUnit,
    measure: policy.release.measure,
    threshold: policy.release.targetRequired ? 0.5 : policy.release.threshold,
    targetRequired: policy.release.targetRequired,
  };
  const files = new Map<string, string>([
    ["package.json", t.packageJson(c)],
    ["tsconfig.json", t.tsconfig()],
    ["next.config.ts", t.nextConfig()],
    ["vitest.config.ts", t.vitestConfig()],
    ["turbo.json", t.turboJson()],
    ["product.yaml", t.productYaml(c)],
    ["routing.yaml", t.routingYaml(c)],
    ["prompts/generate.md", t.generatePrompt(c)],
    ["prompts/rubric.md", t.rubricPrompt(c)],
    [`skills/${c.name}-style/SKILL.md`, t.skill(c)],
    ["evals/eval.config.ts", t.evalConfig()],
    ...c.samples.map((s, i): [string, string] => [`evals/tasks/core/core-${String(i + 1).padStart(3, "0")}.yaml`, t.seedTask(c, i + 1, s)]),
    ["evals/results/.gitkeep", ""],
    ["src/next-types.d.ts", t.nextTypes()],
    ["src/domain/app.ts", t.appTs(c)],
    ["src/fake.ts", t.fakeTs(c)],
    ["src/server.ts", t.serverTs()],
    ["src/app.test.ts", t.appTest(c)],
    ["src/app/layout.tsx", t.layoutTsx(c)],
    ["src/app/page.tsx", t.pageTsx(c)],
    ["src/app/bones/page.tsx", t.bonesTsx(c)],
    ["src/app/api/tasks/[[...path]]/route.ts", t.webRoute()],
    ["src/app/api/approvals/[[...path]]/route.ts", t.webRoute()],
    ["src/app/api/health/route.ts", t.healthRoute()],
    ["src/app/api/mcp/route.ts", t.mcpRoute()],
    ["README.md", t.readme(c)],
    ["Dockerfile", t.dockerfile(c)],
  ]);
  if (policy.safety.requireThreatModel) files.set("THREATS.md", t.threats(c));
  return { dir, files };
}
