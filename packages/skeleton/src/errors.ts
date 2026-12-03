// Every typed error the skeleton throws (Requirement 1.1). Each carries a string `code`, and no
// message holds a secret, prompt text or a URL (SEC-03). Each class names itself in `name`, because a
// minified production build renames classes and traces, logs and Bones read the class from `name`.

export class OssuaryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    // A subclass's own `name` field replaces this; an app's subclass without one keeps its class name.
    this.name = new.target === OssuaryError ? "OssuaryError" : new.target.name;
  }
}

export interface ManifestIssue {
  path: string;
  message: string;
}

/** A product.yaml, routing.yaml or models.yaml problem, or an app definition that doesn't fit its policy. */
export class ManifestError extends OssuaryError {
  override name = "ManifestError";
  readonly file: string;
  readonly issues: readonly ManifestIssue[];
  constructor(file: string, issues: readonly ManifestIssue[], summary?: string) {
    const lines = issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message));
    super("manifest", `${file}: ${summary ?? (lines.length === 1 ? lines[0] : `${lines.length} problems`)}${lines.length > 1 || summary ? `\n  ${lines.join("\n  ")}` : ""}`);
    this.file = file;
    this.issues = issues;
  }
}

export type PolicyErrorCode = "invalid" | "restricted" | "override";

export class PolicyError extends OssuaryError {
  override name = "PolicyError";
  readonly field: string;
  constructor(code: PolicyErrorCode, field: string, message: string) {
    super(code, message);
    this.field = field;
  }
}

export type FailureClass = "server" | "rate_limited" | "timeout" | "client";
export type SkipReason = "killed" | "prompt_too_long" | "no_image_allowance" | "no_document_allowance" | "judge_excluded";

export interface AttemptRecord {
  model: string;
  outcome: FailureClass | SkipReason;
  /** The vendor's own reason for a refused request (a 4xx), so a bad request can be diagnosed from the error alone. */
  detail?: string;
}

export class GatewayError extends OssuaryError {
  override name = "GatewayError";
  readonly attempts: readonly AttemptRecord[];
  constructor(message: string, attempts: readonly AttemptRecord[] = [], code = "gateway") {
    const detail = attempts.length ? ` (${attempts.map((a) => `${a.model}: ${a.outcome}${a.detail ? ` [${a.detail}]` : ""}`).join("; ")})` : "";
    super(code, `${message}${detail}`);
    this.attempts = attempts;
  }
}

export class PromptTooLongError extends GatewayError {
  override name = "PromptTooLongError";
  readonly estimate: number;
  readonly limits: readonly { model: string; limit: number | null }[];
  constructor(estimate: number, limits: readonly { model: string; limit: number | null }[], attempts: readonly AttemptRecord[]) {
    super(
      `prompt token estimate ${estimate} fits no candidate model [${limits.map((l) => `${l.model} limit ${l.limit ?? "none"}`).join(", ")}]`,
      attempts,
      "prompt_too_long",
    );
    this.estimate = estimate;
    this.limits = limits;
  }
}

export class JudgeConflictError extends GatewayError {
  override name = "JudgeConflictError";
  readonly excluded: readonly string[];
  constructor(excluded: readonly string[], attempts: readonly AttemptRecord[]) {
    super(`no judge model is left once the generator's models are excluded (${excluded.join(", ")})`, attempts, "judge_conflict");
    this.excluded = excluded;
  }
}

/** A call named a tier or a vendor outside the app's `models` allowlist in product.yaml (D-140). */
export class ModelNotAllowedError extends GatewayError {
  override name = "ModelNotAllowedError";
  constructor(message: string) {
    super(message, [], "model_not_allowed");
  }
}

export class PriceMissingError extends OssuaryError {
  override name = "PriceMissingError";
  readonly model: string;
  constructor(model: string) {
    super("price_missing", `no price for ${model} in models.yaml; the gateway never calls an unpriced model`);
    this.model = model;
  }
}

export class StructuredOutputError extends OssuaryError {
  override name = "StructuredOutputError";
  readonly issues: readonly string[];
  constructor(issues: readonly string[]) {
    super("structured_output", `model output failed validation after one repair: ${issues.join("; ")}`);
    this.issues = issues;
  }
}

export type BudgetKind = "steps" | "tokens" | "seconds" | "spend" | "user";
export type BudgetScope = "task" | "workspace" | "global";

export class BudgetExceeded extends OssuaryError {
  override name = "BudgetExceeded";
  readonly kind: BudgetKind;
  readonly scope: BudgetScope;
  readonly limit: number;
  readonly used: number;
  constructor(kind: BudgetKind, limit: number, used: number, scope: BudgetScope = "task") {
    super("budget_exceeded", `${scope} ${kind} cap reached: ${used} used of ${limit}`);
    this.kind = kind;
    this.scope = scope;
    this.limit = limit;
    this.used = used;
  }
}

/** The person stopped the task (POST /api/tasks/:id/stop). A BudgetExceeded so every stop path handles it. */
export class StopRequested extends BudgetExceeded {
  override name = "StopRequested";
  constructor() {
    super("user", 0, 0, "task");
    this.message = "the task was stopped by the person";
  }
}

/** A response cut off at its output limit that couldn't be completed (D-100). Never returned as a result. */
export class Truncated extends OssuaryError {
  override name = "Truncated";
  readonly step: string;
  readonly model: string;
  readonly maxOutputTokens: number;
  constructor(step: string, model: string, maxOutputTokens: number, why: string) {
    super("truncated", `step "${step}": ${model} stopped at its output limit of ${maxOutputTokens} tokens (${why})`);
    this.step = step;
    this.model = model;
    this.maxOutputTokens = maxOutputTokens;
  }
}

/** The model declined to answer (D-101). Never retried and never sent to another vendor. */
export class Refused extends OssuaryError {
  override name = "Refused";
  readonly step: string;
  readonly model: string;
  readonly category: string | undefined;
  constructor(step: string, model: string, category?: string) {
    super("refused", `step "${step}": ${model} declined to answer${category ? ` (${category})` : ""}`);
    this.step = step;
    this.model = model;
    this.category = category;
  }
}

/** A blob store problem: a bad key, missing configuration (named, never its value) or a storage failure. */
export class BlobError extends OssuaryError {
  override name = "BlobError";
  constructor(message: string) {
    super("blob", message);
  }
}

export class DemoModeOnlyError extends OssuaryError {
  override name = "DemoModeOnlyError";
  constructor(what: string) {
    super("demo_mode_only", `${what} works only when DEMO_MODE=true`);
  }
}

export class PatternNotBuiltError extends OssuaryError {
  override name = "PatternNotBuiltError";
  readonly pattern: string;
  constructor(pattern: string, detail: string) {
    super("pattern_not_built", `pattern "${pattern}" is not built yet: ${detail}`);
    this.pattern = pattern;
  }
}

export class TaskStateError extends OssuaryError {
  override name = "TaskStateError";
  readonly step: string;
  constructor(step: string, problem: string) {
    super("task_state", `task state for step "${step}" ${problem}`);
    this.step = step;
  }
}

export class TurnInProgress extends OssuaryError {
  override name = "TurnInProgress";
  constructor() {
    super("turn_in_progress", "A reply is already in progress. Wait a moment and try again.");
  }
}

/** A guard refusal: a privileged tool while tainted, a bad tool input, an audit with no actor, or a second decision. */
export class GuardError extends OssuaryError {
  override name = "GuardError";
  constructor(message: string) {
    super("guard", message);
  }
}

/** An app's evals/eval.config.ts is missing or doesn't export a defineEvalSet result. */
export class EvalConfigError extends OssuaryError {
  override name = "EvalConfigError";
  constructor(message: string) {
    super("eval_config", message);
  }
}

/** Internal: the approval gate returned `pending`; runTask ends the run with status `waiting` (D-85). */
export class ApprovalPending extends OssuaryError {
  override name = "ApprovalPending";
  readonly approvalId: string;
  constructor(approvalId: string, action: string) {
    super("approval_pending", `action "${action}" is waiting for approval ${approvalId}`);
    this.approvalId = approvalId;
  }
}

/** Internal: the approval gate returned `rejected` or `forbidden`; runTask stops the task with a refusal (D-85). */
export class ActionRefused extends OssuaryError {
  override name = "ActionRefused";
  readonly action: string;
  readonly outcome: "rejected" | "forbidden";
  readonly approvalId: string;
  constructor(action: string, outcome: "rejected" | "forbidden", approvalId: string) {
    super("action_refused", `action "${action}" was ${outcome}`);
    this.action = action;
    this.outcome = outcome;
    this.approvalId = approvalId;
  }
}

/** A provider's failure. `partialText` holds any text received before the failure; the gateway never reads it. */
export class ProviderError extends OssuaryError {
  override name = "ProviderError";
  readonly failureClass: FailureClass;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  readonly partialText: string | undefined;
  /** The vendor's own message for a refused request, cut short; never the request or the response text. */
  readonly detail: string | undefined;
  constructor(failureClass: FailureClass, message: string, opts: { status?: number; retryAfterMs?: number; partialText?: string; detail?: string } = {}) {
    super(`provider_${failureClass}`, message);
    this.failureClass = failureClass;
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
    this.partialText = opts.partialText;
    this.detail = opts.detail;
  }
}

/** A message an MCP tool means its caller to read. Any other exception reaches the caller only as its class. */
export class McpToolError extends OssuaryError {
  override name = "McpToolError";
  constructor(message: string) {
    super("mcp_tool", message);
  }
}

/** A request body over the route's size limit, found while reading it, before it is all in memory. */
export class BodyTooLargeError extends OssuaryError {
  override name = "BodyTooLargeError";
  readonly limitBytes: number;
  constructor(limitBytes: number) {
    super("body_too_large", `the request body is over ${limitBytes} bytes`);
    this.limitBytes = limitBytes;
  }
}
