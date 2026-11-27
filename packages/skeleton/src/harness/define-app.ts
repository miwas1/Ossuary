// defineApp: load the product, check the pattern against the policy and routing, and return a
// definition whose runTask does the rest (plan §6, Requirements 16, 18.2, 19.5, 19.6; 03 Requirement 12).
import { fileURLToPath } from "node:url";
import { ManifestError, PatternNotBuiltError } from "../errors.ts";
import { loadProduct, type LoadedProduct, type LoadOptions } from "../manifest/load.ts";
import { ARCHETYPES } from "../manifest/policy.ts";
import { isModelStep, type Routing } from "../manifest/schemas.ts";
import { checkTools, type ToolDef } from "../guard/tools.ts";
import { runTask, type RunTaskOptions, type TaskResult } from "./run-task.ts";
import type { Pattern, Step } from "./types.ts";

export interface AppDefinition<P extends Pattern = Pattern> extends Readonly<LoadedProduct> {
  readonly id: string;
  readonly pattern: P;
  /** Tools steps may offer a model through ctx.tools (SEC-02). */
  readonly tools: readonly ToolDef<never, unknown>[];
  /** App terms the output filter adds to the prohibited-content list (SEC-08). */
  readonly filterTerms: readonly string[];
  runTask<O = unknown>(opts: RunTaskOptions): Promise<TaskResult<O>>;
}

export function stepsOf(p: Pattern): Step<never, unknown>[] {
  switch (p.kind) {
    case "pipeline":
      return [...p.steps];
    case "generate-evaluate":
      return [p.generate, p.evaluate, ...(p.deliver ? [p.deliver] : [])] as Step<never, unknown>[];
    case "planner-executor":
      return [p.plan, p.execute, p.check] as Step<never, unknown>[];
    case "retrieval-answer":
      return [p.answer as Step<never, unknown>];
    case "realtime-split":
      return [p.respond, p.plan, ...(p.evaluate ? [p.evaluate] : []), ...(p.task ? [p.task] : [])] as Step<never, unknown>[];
  }
}

/** The pattern's judge step must be the one `role: judge` entry, on a different primary from `other` (HAR-02). */
function checkJudge(label: string, loaded: LoadedProduct, routing: Routing, judgeStep: string, others: readonly string[]) {
  const judges = Object.entries(routing.steps).filter(([, e]) => isModelStep(e) && e.role === "judge");
  if (judges.length !== 1) {
    throw new ManifestError(label, [{ path: "routing.steps", message: `the ${loaded.policy.pattern} pattern needs exactly one step with role: judge in routing.yaml, found ${judges.length}` }]);
  }
  const [judgeName, judge] = judges[0] as [string, { tier: "small" | "mid" | "frontier" }];
  if (judgeStep !== judgeName) {
    throw new ManifestError(label, [{ path: `routing.steps.${judgeStep}`, message: `the evaluating step must be the judge entry "${judgeName}" (HAR-02)` }]);
  }
  for (const name of others) {
    const entry = routing.steps[name];
    if (!entry || !isModelStep(entry)) continue;
    if (entry.role === "judge") throw new ManifestError(label, [{ path: `routing.steps.${name}`, message: `step "${name}" can't have role: judge` }]);
    const primary = loaded.models.tiers[entry.tier].primary;
    const judgePrimary = loaded.models.tiers[judge.tier].primary;
    if (primary === judgePrimary) {
      throw new ManifestError(label, [
        { path: `routing.steps.${judgeName}`, message: `judge step "${judgeName}" and step "${name}" share the primary model ${judgePrimary}; put them on tiers with different primaries (HAR-02)` },
      ]);
    }
  }
}

export function defineApp<P extends Pattern>(opts: {
  dir: string | URL;
  pattern: P;
  models?: unknown;
  /** Where models.yaml is, when it isn't in or above the app folder (D-124). */
  modelsFile?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools?: readonly ToolDef<any, unknown>[];
  filterTerms?: readonly string[];
}): AppDefinition<P> {
  const dir = opts.dir instanceof URL ? fileURLToPath(opts.dir) : opts.dir;
  const load: LoadOptions = { ...(opts.models === undefined ? {} : { models: opts.models }), ...(opts.modelsFile ? { modelsFile: opts.modelsFile } : {}) };
  const loaded = loadProduct(dir, load);
  const { policy, routing } = loaded;
  const label = `${loaded.product.id}/product.yaml`;
  const arch = ARCHETYPES[policy.archetype];
  if (!arch.built) throw new PatternNotBuiltError(policy.pattern, `${policy.archetype} products are not built`);
  if (opts.pattern.kind !== policy.pattern) {
    throw new ManifestError(label, [{ path: "code", message: `${policy.code} uses the ${policy.pattern} pattern, but defineApp was given ${opts.pattern.kind}` }]);
  }
  for (const step of stepsOf(opts.pattern)) {
    const entry = routing.steps[step.name];
    if (step.kind === "action") {
      const at = `pattern.${step.name}`;
      if (policy.autonomy === "A0") throw new ManifestError(label, [{ path: at, message: `${policy.code} is A0: A0 products take no actions, so action step "${step.name}" is not allowed (framework §3.2)` }]);
      if (typeof step.reversible !== "boolean") throw new ManifestError(label, [{ path: at, message: `action step "${step.name}" must declare reversible: true or false (HAR-08)` }]);
      if (step.reversible && !step.external && policy.approval.reversible === "auto-with-undo" && !step.undo) {
        throw new ManifestError(label, [{ path: at, message: `reversible action "${step.name}" runs with undo under ${policy.autonomy}, so it needs an undo() (UX-05)` }]);
      }
      if (entry && isModelStep(entry)) throw new ManifestError(label, [{ path: `routing.steps.${step.name}`, message: `action step "${step.name}" cannot use a model entry` }]);
      continue;
    }
    if (step.kind === "model" && (!entry || !isModelStep(entry))) {
      throw new ManifestError(label, [{ path: `routing.steps.${step.name}`, message: `model step "${step.name}" needs a model entry in routing.yaml` }]);
    }
    if (step.kind === "code" && entry && isModelStep(entry)) {
      throw new ManifestError(label, [{ path: `routing.steps.${step.name}`, message: `code step "${step.name}" cannot use a model entry (D-66)` }]);
    }
  }
  const p = opts.pattern as Pattern;
  if (p.kind === "generate-evaluate") checkJudge(label, loaded, routing, p.evaluate.name, [p.generate.name]);
  if (p.kind === "planner-executor") checkJudge(label, loaded, routing, p.check.name, [p.plan.name, p.execute.name]);
  if (p.kind === "realtime-split") {
    // The fast layer answers in the turn on the small tier; the slow layer plans on the mid tier (HAR-09).
    const want = [
      [p.respond.name, "small"],
      [p.plan.name, "mid"],
    ] as const;
    for (const [name, tier] of want) {
      const entry = routing.steps[name];
      if (!entry || !isModelStep(entry) || entry.tier !== tier) {
        throw new ManifestError(label, [{ path: `routing.steps.${name}`, message: `realtime-split needs step "${name}" on the ${tier} tier (HAR-09)` }]);
      }
    }
    // An evaluate step is the pattern's judge: the one role: judge entry, on a different primary from the turn model.
    if (p.evaluate) checkJudge(label, loaded, routing, p.evaluate.name, [p.respond.name]);
  }
  const tools = [...(opts.tools ?? [])] as ToolDef<never, unknown>[];
  checkTools(tools, label);
  for (const t of tools) {
    if (!t.action) continue;
    if (policy.autonomy === "A0") throw new ManifestError(label, [{ path: `tools.${t.name}`, message: `${policy.code} is A0, so action tool "${t.name}" is not allowed (framework §3.2)` }]);
    if (t.action.reversible && !t.action.external && policy.approval.reversible === "auto-with-undo" && !t.action.undo) {
      throw new ManifestError(label, [{ path: `tools.${t.name}`, message: `reversible action tool "${t.name}" runs with undo under ${policy.autonomy}, so it needs action.undo (UX-05)` }]);
    }
  }
  const app: AppDefinition<P> = {
    ...loaded,
    id: loaded.product.id,
    pattern: opts.pattern,
    tools,
    filterTerms: [...(opts.filterTerms ?? [])],
    runTask: <O>(o: RunTaskOptions) => runTask<O>(app, o),
  };
  return Object.freeze(app);
}
