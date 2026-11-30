// loadProduct(appDir): read and validate product.yaml, routing.yaml and the root models.yaml, then
// resolve the code into a Policy (plan §5, Requirements 2 to 8).
import { files } from "../runtime/files.ts";
import path from "node:path";
import { parseDocument } from "yaml";
import type { ZodType } from "zod";
import { ManifestError, type ManifestIssue } from "../errors.ts";
import { deepFreeze } from "../freeze.ts";
import { allowedTier, BUILTIN_GUARD_ENTRY, GUARD_STEP } from "../gateway/plan.ts";
import { resolvePolicy, type Policy } from "./policy.ts";
import {
  ModelsSchema,
  ProductSchema,
  RoutingSchema,
  isModelStep,
  isPlaceholder,
  toIssues,
  vendorOf,
  type Models,
  type Product,
  type Routing,
} from "./schemas.ts";

export interface LoadedProduct {
  dir: string;
  product: Product;
  routing: Routing;
  models: Models;
  policy: Policy;
}

/**
 * Where models.yaml is (D-124): `OSSUARY_MODELS` when set, otherwise the nearest models.yaml at or above
 * the app folder. Needs no pnpm-workspace.yaml, so an app outside this monorepo works.
 */
export function findModelsFile(start: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.OSSUARY_MODELS) return path.resolve(env.OSSUARY_MODELS);
  let dir = path.resolve(start);
  for (;;) {
    const candidate = path.join(dir, "models.yaml");
    if (files.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new ManifestError(start, [{ path: "", message: "no models.yaml in or above this folder; pass models or modelsFile, or set OSSUARY_MODELS" }]);
    dir = parent;
  }
}

function readYaml(file: string, label: string): unknown {
  if (!files.existsSync(file)) throw new ManifestError(label, [{ path: "", message: `file not found: ${file}` }]);
  const doc = parseDocument(files.readFileSync(file, "utf8"), { schema: "core" });
  if (doc.errors.length > 0) {
    throw new ManifestError(
      label,
      doc.errors.map((e) => {
        const pos = e.linePos?.[0];
        return { path: pos ? `line ${pos.line}, column ${pos.col}` : "", message: e.message.split("\n")[0] ?? e.message };
      }),
      "YAML syntax error",
    );
  }
  return doc.toJS();
}

function validate<T>(schema: ZodType<T>, raw: unknown, label: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ManifestError(label, toIssues(result.error));
  return result.data;
}

/** Validate a model register, including the rules that span fields (Requirement 4). */
export function parseModels(raw: unknown, label = "models.yaml"): Models {
  const models = validate(ModelsSchema, raw, label);
  const issues: ManifestIssue[] = [];
  for (const [tier, entry] of Object.entries(models.tiers)) {
    if (isPlaceholder(entry.primary)) issues.push({ path: `tiers.${tier}.primary`, message: `the ${tier} tier needs a real primary model, not a placeholder` });
    else if (!models.prices[entry.primary]) issues.push({ path: `tiers.${tier}.primary`, message: `${entry.primary} has no price` });
    if (!isPlaceholder(entry.fallback)) {
      if (vendorOf(entry.fallback) === vendorOf(entry.primary)) {
        issues.push({ path: `tiers.${tier}.fallback`, message: `the ${tier} fallback must be from a different vendor than its primary` });
      }
      if (!models.prices[entry.fallback]) issues.push({ path: `tiers.${tier}.fallback`, message: `${entry.fallback} has no price` });
    }
  }
  if (issues.length > 0) throw new ManifestError(label, issues);
  return models;
}

export interface LoadOptions {
  /** A model register to use instead of models.yaml (D-64). */
  models?: unknown;
  /** The models.yaml to read; found from the app folder when omitted (D-124). */
  modelsFile?: string;
}

export function loadProduct(appDir: string, opts: LoadOptions = {}): Readonly<LoadedProduct> {
  const dir = path.resolve(appDir);
  const productFile = path.join(dir, "product.yaml");
  const productLabel = path.basename(dir) + "/product.yaml";
  const product = validate(ProductSchema, readYaml(productFile, productLabel), productLabel);

  const routingFile = path.resolve(dir, product.routing);
  const routingLabel = path.basename(dir) + "/" + path.relative(dir, routingFile);
  const routing = validate(RoutingSchema, readYaml(routingFile, routingLabel), routingLabel);

  // A path the caller gives can be anything, so the ignore comment stops Next.js tracing the whole project for it.
  const modelsFile = opts.modelsFile ? path.resolve(/* turbopackIgnore: true */ opts.modelsFile) : undefined;
  const models =
    opts.models !== undefined
      ? parseModels(opts.models, "models (given to defineApp)")
      : parseModels(readYaml(modelsFile ?? findModelsFile(dir), "models.yaml"));

  const policy = resolvePolicy(product.code, product.release);

  if (policy.safety.requireThreatModel && !files.existsSync(path.join(dir, "THREATS.md"))) {
    throw new ManifestError(productLabel, [{ path: "code", message: `risk tier ${policy.risk} requires a THREATS.md next to product.yaml (SEC-01)` }]);
  }
  if (policy.release.targetRequired && product.release?.threshold === undefined) {
    throw new ManifestError(productLabel, [
      { path: "release.threshold", message: `${policy.autonomy} products set their own pass@1 target; add release.threshold (D-43)` },
    ]);
  }

  // The `models` block (D-140): every model step's tier must be allowed, and its primary must be from an allowed vendor.
  if (product.models) {
    const issues: ManifestIssue[] = [];
    for (const [name, step] of Object.entries(routing.steps)) {
      if (!isModelStep(step)) continue;
      try {
        allowedTier(models, step.tier, product.models);
      } catch (err) {
        issues.push({ path: `routing.steps.${name}.tier`, message: err instanceof Error ? err.message : String(err) });
      }
    }
    // Any step may call the built-in guard entry (D-115), so its tier must be allowed too, unless
    // routing.yaml gives `guard` an entry of its own (checked above).
    if (!Object.hasOwn(routing.steps, GUARD_STEP)) {
      try {
        allowedTier(models, BUILTIN_GUARD_ENTRY.tier, product.models);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        issues.push({ path: `routing.steps.${GUARD_STEP}`, message: `the built-in guard entry runs on the ${BUILTIN_GUARD_ENTRY.tier} tier: ${why}. Add a \`${GUARD_STEP}\` entry on an allowed tier to routing.yaml` });
      }
    }
    if (issues.length > 0) throw new ManifestError(`${path.basename(dir)}/product.yaml`, issues);
  }

  return deepFreeze({ dir, product, routing, models, policy });
}
