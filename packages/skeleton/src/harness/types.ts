// The contracts steps code against (plan §6 RunContext and Step).
import type { ScopedGateway } from "../gateway/gateway.ts";
import type { ApprovalOutcome, ProposedAction } from "../guard/approval.ts";
import type { ToolRegistry } from "../guard/tools.ts";
import type { Policy } from "../manifest/policy.ts";
import type { span } from "../trace/trace.ts";
import type { BudgetView } from "./budget.ts";

export interface RunContext {
  taskId: string;
  traceId: string;
  workspaceId: string;
  policy: Readonly<Policy>;
  /** Read-only: steps can look but not change a cap or a counter (Requirement 17.8). */
  budget: BudgetView;
  /** Bound to this task's budget, workspace, trace and this step's routing entry. */
  gateway: ScopedGateway;
  span: typeof span;
  /** The running step's name. */
  step: string;
  /** The round number in generateEvaluate; 0 in a pipeline. */
  round: number;
  /** True once untrusted content entered any model context in this task; never cleared (SEC-02, D-83). */
  readonly tainted: boolean;
  /** Mark the task tainted. One-way; quarantine() calls it before reading untrusted content. */
  taint(source: string): void;
  /** The tools this step may offer a model; privileged ones are hidden while tainted. */
  tools: ToolRegistry;
  /** The approval gate: applies policy.approval to a proposed action (HAR-08, SEC-06). */
  approve(action: ProposedAction): Promise<ApprovalOutcome>;
  /** Write an audit event as this task's agent, on behalf of the task's person or workspace (SEC-03). */
  audit(event: string, detail?: unknown): Promise<void>;
}

export interface Step<I = unknown, O = unknown> {
  /** Must appear in routing.yaml unless kind is "code" or "action". */
  name: string;
  kind: "model" | "code" | "action";
  /** Actions only: whether the effect can be undone. Required for kind "action". */
  reversible?: boolean;
  /** Actions only: whether the effect leaves the app (send, publish, export). External actions are gated as irreversible. */
  external?: boolean;
  /** Actions only: what the gate and the person see. Defaults to the step's name. */
  propose?(input: I, ctx: RunContext): ProposedAction | Promise<ProposedAction>;
  run(input: I, ctx: RunContext): Promise<O>;
  /** Reversible actions: undo the effect `run` returned (UX-05). */
  undo?(output: O, ctx: RunContext): Promise<void>;
}

export interface Verdict {
  pass: boolean;
  score: number;
  feedback: string;
}

export interface PipelinePattern {
  kind: "pipeline";
  steps: readonly Step<never, unknown>[];
}

export interface GenerateEvaluatePattern<I = unknown, C = unknown> {
  kind: "generate-evaluate";
  generate: Step<{ input: I; feedback: string | null; round: number }, C>;
  evaluate: Step<{ input: I; candidate: C; round: number }, Verdict>;
  maxRounds: number;
}

export type Pattern = PipelinePattern | GenerateEvaluatePattern<never, unknown>;

export interface GenerateEvaluateOutput<C = unknown> {
  candidate: C;
  verdict: Verdict;
  rounds: number;
  accepted: boolean;
}
