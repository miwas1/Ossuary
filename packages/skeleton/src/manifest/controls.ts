// Required controls (framework §3.4, plan §5): what the code's risk tier asks of an app, and whether each
// control is in place. requiredControls is pure; readControlFacts reads the app folder. /bones shows the
// report and `pnpm controls:check` (part of `pnpm verify`) fails on a missing control, so changing the code
// in product.yaml changes both without touching app code.
import path from "node:path";
import { parse } from "yaml";
import { files } from "../runtime/files.ts";
import type { Autonomy, Pattern, Policy } from "./policy.ts";
import type { Product } from "./schemas.ts";

/** The eval set that holds the app's own attacks, and the one that holds its fairness checks. */
export const ATTACK_SET = "safety";
export const FAIRNESS_SET = "fairness";
/** The tag that marks a task as critical: at R2 those tasks need an expert label. */
export const CRITICAL_TAG = "critical";

/** present and missing come from the app folder; unchecked is a person's duty, or a file a deployed build leaves out. */
export type ControlStatus = "present" | "missing" | "unchecked";

export interface Control {
  id: "standard" | "threat-model" | "attack-evals" | "privacy-note" | "expert-labels" | "fairness-evals" | "review-sample";
  label: string;
  status: ControlStatus;
  detail: string;
}

export interface ControlsReport {
  code: string;
  /** The code in plain words. */
  summary: { pattern: string; autonomy: string; release: string; risk: string };
  controls: Control[];
  missing: number;
}

export interface TaskFacts {
  set: string;
  id: string;
  tags: readonly string[];
  /** True when the task names who checked its gold answer (`labelled_by`). */
  labelled: boolean;
}

export interface ControlFacts {
  threatModel: boolean;
  /** Every eval task, or null when the eval files aren't here (a deployed build leaves them out). */
  tasks: readonly TaskFacts[] | null;
  coreSet: string;
}

const PATTERN_WORDS: Record<Pattern, string> = {
  pipeline: "Pipeline: a fixed sequence of steps",
  "generate-evaluate": "Generate and evaluate: a judge model scores each draft",
  "realtime-split": "Realtime split: a fast layer answers in the turn while a slow layer plans",
  "retrieval-answer": "Retrieval and answer: answers come from retrieved sources",
  "planner-executor": "Planner and executor: a plan, its steps and a final check",
};

const AUTONOMY_WORDS: Record<Autonomy, string> = {
  A0: "Suggestions only: it takes no actions",
  A1: "A person approves every output before it takes effect",
  A2: "Reversible actions run with undo; irreversible or outside actions wait for a person's approval",
  A3: "Runs end to end with undo; exceptions go to a person",
  A4: "Runs unattended within set goals, with undo",
};

const RISK_WORDS: Record<Policy["risk"], string> = {
  R1: "R1, low: internal users, reversible, no personal data",
  R2: "R2, moderate: customer-facing or uses personal data; errors are recoverable",
  R3: "R3, high: affects people's rights, money, health or safety",
};

const REVIEW_WORDS: Record<Policy["safety"]["reviewSample"], string> = {
  "weekly-20": "20 live transcripts a week",
  "weekly-50": "50 live transcripts a week, plus every flagged case",
  daily: "a sample every day, plus every adverse decision",
};

const pct = (x: number) => `${Number((x * 100).toFixed(1))}%`;

function releaseWords(r: Policy["release"], coreSet: string): string {
  const bar = r.measure === "accept-rate" ? `${pct(r.threshold)} or more of outputs accepted with no or minor edits` : `${r.measure} of ${pct(r.threshold)} or more`;
  return `${bar} on the ${coreSet} set${r.longRuns ? `, plus ${r.longRuns} long runs` : ""}`;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const NOT_DEPLOYED = "eval files aren't deployed; pnpm verify checks this";

function setControl(id: Control["id"], label: string, set: string, tasks: readonly TaskFacts[] | null, missing: string): Control {
  if (tasks === null) return { id, label, status: "unchecked", detail: NOT_DEPLOYED };
  const n = tasks.filter((t) => t.set === set).length;
  return n > 0
    ? { id, label, status: "present", detail: `${plural(n, "task")} in evals/tasks/${set}/` }
    : { id, label, status: "missing", detail: `no tasks in evals/tasks/${set}/; ${missing}` };
}

function labelsControl(scope: "critical" | "all", tasks: readonly TaskFacts[] | null): Control {
  const id = "expert-labels";
  const label = scope === "all" ? "Expert labels on every eval task" : "Expert labels on critical eval tasks";
  if (tasks === null) return { id, label, status: "unchecked", detail: NOT_DEPLOYED };
  const due = scope === "all" ? tasks : tasks.filter((t) => t.tags.includes(CRITICAL_TAG));
  const unlabelled = due.filter((t) => !t.labelled).length;
  if (due.length === 0) {
    return scope === "all"
      ? { id, label, status: "missing", detail: "no eval tasks yet" }
      : { id, label, status: "present", detail: `no task is tagged ${CRITICAL_TAG}, so none needs an expert label yet` };
  }
  const what = `${plural(due.length, scope === "all" ? "eval task" : "task")}${scope === "all" ? "" : ` tagged ${CRITICAL_TAG}`}`;
  return unlabelled === 0
    ? { id, label, status: "present", detail: `all ${what} name their labeller` }
    : { id, label, status: "missing", detail: `${unlabelled} of ${what} name no expert labeller (labelled_by)` };
}

/** The controls a resolved policy requires, and whether each one is in place. Pure: equal inputs give equal reports. */
export function requiredControls(policy: Pick<Policy, "code" | "risk" | "pattern" | "autonomy" | "release" | "safety">, facts: ControlFacts): ControlsReport {
  const { safety } = policy;
  const controls: Control[] = [];
  if (safety.sets.includes("standard")) {
    controls.push({ id: "standard", label: "Standard safety checks", status: "present", detail: "built into the skeleton: injection signals, the output filter and trace redaction" });
  }
  if (safety.requireThreatModel) {
    controls.push(
      facts.threatModel
        ? { id: "threat-model", label: "Threat model", status: "present", detail: "THREATS.md next to product.yaml" }
        : { id: "threat-model", label: "Threat model", status: "missing", detail: "add THREATS.md next to product.yaml" },
    );
  }
  if (safety.sets.includes("app-attacks")) {
    controls.push(setControl("attack-evals", "App-specific attack evals", ATTACK_SET, facts.tasks, "add the attacks this app faces"));
  }
  if (safety.privacyNote) {
    controls.push({ id: "privacy-note", label: "Privacy note in the app", status: "unchecked", detail: "the app's own pages say what is kept and for how long; no file shows it" });
  }
  if (safety.expertLabels !== "none") controls.push(labelsControl(safety.expertLabels, facts.tasks));
  if (safety.fairness) {
    controls.push(setControl("fairness-evals", "Fairness evals", FAIRNESS_SET, facts.tasks, "add tasks that check people are treated fairly"));
  }
  controls.push({ id: "review-sample", label: "Transcript review sample", status: "unchecked", detail: `${REVIEW_WORDS[safety.reviewSample]}: a person's duty, with no file to check` });
  return {
    code: policy.code,
    summary: {
      pattern: PATTERN_WORDS[policy.pattern],
      autonomy: AUTONOMY_WORDS[policy.autonomy],
      release: releaseWords(policy.release, facts.coreSet),
      risk: RISK_WORDS[policy.risk],
    },
    controls,
    missing: controls.filter((c) => c.status === "missing").length,
  };
}

function taskFacts(file: string, set: string): TaskFacts {
  const id = path.basename(file, ".yaml");
  try {
    const doc = parse(files.readFileSync(file, "utf8")) as { tags?: unknown; labelled_by?: unknown } | null;
    const tags = Array.isArray(doc?.tags) ? doc.tags.filter((t): t is string => typeof t === "string") : [];
    return { set, id, tags, labelled: typeof doc?.labelled_by === "string" && doc.labelled_by.trim() !== "" };
  } catch {
    return { set, id, tags: [], labelled: false }; // pnpm eval reports the broken file
  }
}

/**
 * What the controls check reads from an app folder. With `evalsMayBeAbsent` (a running app), a missing evals
 * folder means the build left it out, so the eval controls are unchecked rather than missing.
 */
export function readControlFacts(appDir: string, product: Pick<Product, "evals">, opts: { evalsMayBeAbsent?: boolean } = {}): ControlFacts {
  const threatModel = files.existsSync(path.join(appDir, "THREATS.md"));
  // Builds leave the eval files out on purpose; the ignore comment stops Next.js tracing them back in.
  const tasksDir = path.join(/* turbopackIgnore: true */ appDir, product.evals.dir, "tasks");
  const coreSet = product.evals.core_set;
  if (!files.existsSync(tasksDir)) return { threatModel, tasks: opts.evalsMayBeAbsent ? null : [], coreSet };
  const tasks = files
    .readdirSync(tasksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      files
        .readdirSync(path.join(tasksDir, d.name))
        .filter((f) => f.endsWith(".yaml"))
        .sort()
        .map((f) => taskFacts(path.join(tasksDir, d.name, f), d.name)),
    );
  return { threatModel, tasks, coreSet };
}

/** The controls report for a loaded app, as /bones shows it. */
export function appControls(app: { dir: string; policy: Policy; product: Pick<Product, "evals"> }): ControlsReport {
  return requiredControls(app.policy, readControlFacts(app.dir, app.product, { evalsMayBeAbsent: true }));
}
