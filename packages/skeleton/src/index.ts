// @ossuary/skeleton public entry point. Apps import only from here (ARCH-02, Requirement 1.1).

// manifest
export { loadProduct, type LoadedProduct } from "./manifest/load.ts";
export { resolvePolicy, type Policy, type Archetype, type Autonomy, type Risk, type Approval, type Measure } from "./manifest/policy.ts";
export type { Product, Routing, Models, Price, Tier, Effort } from "./manifest/schemas.ts";

// gateway
export { createGateway, type Gateway, type GatewayOptions, type ScopedGateway, type CallResult, type StreamItem } from "./gateway/gateway.ts";
export { prepareImage, pdfPart, fitWithin } from "./gateway/media.ts";
export { createFakeProvider, fakeModelRegister, type FakeOutcome, type FakeProvider, type FakeScript } from "./gateway/fake.ts";
export { estimateCalibration, type Calibration } from "./gateway/calibration.ts";
export type { CallRequest, Message, Part, Provider, ProviderRequest, ProviderResponse, StopReason, StreamEvent, ToolCall, ToolSpec } from "./gateway/types.ts";

// harness
export { defineApp, type AppDefinition } from "./harness/define-app.ts";
export { runTask, type RunTaskOptions, type TaskResult, type TaskStatus } from "./harness/run-task.ts";
export { pipeline } from "./harness/pipeline.ts";
export { generateEvaluate, VerdictSchema } from "./harness/generate-evaluate.ts";
export { Budget, type BudgetView } from "./harness/budget.ts";
export type { RunContext, Step, Verdict, GenerateEvaluateOutput } from "./harness/types.ts";

// trace
export { withTrace, span, countSpans, readTrace, type SpanRecord } from "./trace/trace.ts";
export { redact, createRedactor } from "./trace/redact.ts";

// db and blob
export { createDb, type DbHandle } from "./db/client.ts";
export { createBlobStore, localBlobStore, s3BlobStore, type BlobStore } from "./blob/index.ts";
// guard
export { quarantine, type QuarantineResult, type UntrustedInput } from "./guard/quarantine.ts";
export { scanForInjection } from "./guard/injection.ts";
export { requireApproval, decideApproval, approvalRule, type ProposedAction, type ApprovalOutcome, type ApprovalStatus } from "./guard/approval.ts";
export { audit, type AuditEvent } from "./guard/audit.ts";
export { filterOutput, type FilterMatch } from "./guard/filter.ts";
export type { ToolDef, ToolRegistry } from "./guard/tools.ts";
export type { Refusal } from "./harness/run-task.ts";
// evals
export { defineEvalSet, runEvals, type EvalConfig, type SetRun } from "./evals/run.ts";
export { graders, type Observation, type Grade } from "./evals/graders.ts";
export { summarizeTrials, selectSample, type EvalSummary, type Trial } from "./evals/metrics.ts";
export { checkRelease, type ReleaseReport } from "./evals/release.ts";
export { loadEvalTasks, type EvalTask, type Expectation } from "./evals/task.ts";
export { parseThresholds } from "./evals/thresholds.ts";
// mcp
export { createMcpHandler, STANDARD_TOOLS, OUTPUT_SCHEMAS as MCP_OUTPUT_SCHEMAS, type McpAppTool, type McpHandlerOptions, type McpToolContext } from "./mcp/handler.ts";
export { loadSkills, type Skill } from "./mcp/skills.ts";
// dashboard and app server
export { dashboardData, type DashboardData, type QualityRow } from "./trace/dashboard.ts";
export { createAppServer, type AppServer, type AppServerOptions } from "./app-server.ts";
// ui (browser code imports the same kit from @ossuary/skeleton/ui, D-82)
export * from "./ui/index.ts";

// errors
export {
  OssuaryError,
  ManifestError,
  PolicyError,
  GatewayError,
  PromptTooLongError,
  JudgeConflictError,
  PriceMissingError,
  StructuredOutputError,
  BudgetExceeded,
  DemoModeOnlyError,
  PatternNotBuiltError,
  TaskStateError,
  ProviderError,
  GuardError,
  EvalConfigError,
  Truncated,
  Refused,
  StopRequested,
  BlobError,
} from "./errors.ts";
