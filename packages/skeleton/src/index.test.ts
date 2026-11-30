import fs from "node:fs";
import { describe, expect, it } from "vitest";
import * as skeleton from "./index.ts";

describe("public entry (Requirement 1)", () => {
  it.each([
    "loadProduct",
    "resolvePolicy",
    "createGateway",
    "createFakeProvider",
    "fakeModelRegister",
    "estimateCalibration",
    "defineApp",
    "runTask",
    "pipeline",
    "generateEvaluate",
    "VerdictSchema",
    "Budget",
    "withTrace",
    "span",
    "redact",
    "createDb",
    "ManifestError",
    "PolicyError",
    "GatewayError",
    "PromptTooLongError",
    "JudgeConflictError",
    "PriceMissingError",
    "StructuredOutputError",
    "BudgetExceeded",
    "DemoModeOnlyError",
    "PatternNotBuiltError",
    "TaskStateError",
    "ProviderError",
    "quarantine",
    "scanForInjection",
    "requireApproval",
    "decideApproval",
    "audit",
    "filterOutput",
    "defineEvalSet",
    "graders",
    "runEvals",
    "summarizeTrials",
    "checkRelease",
    "loadEvalTasks",
    "createMcpHandler",
    "loadSkills",
    "createAppServer",
    "dashboardData",
    "AIBadge",
    "ApprovalCard",
    "ActionPreview",
    "DiffView",
    "Citations",
    "ProgressTracker",
    "FeedbackControl",
    "StopButton",
    "BonesDashboard",
    "StateNotice",
    "GuardError",
    "EvalConfigError",
  ])("exports %s", (name) => {
    expect(skeleton).toHaveProperty(name);
  });

  it("exposes the kill switch on the gateway", () => {
    const g = skeleton.createGateway({ models: skeleton.fakeModelRegister(), providers: [skeleton.createFakeProvider([])], vendorAdapters: false });
    expect(typeof g.killPrimary).toBe("function");
    expect(typeof g.revivePrimary).toBe("function");
    expect(g.killedVendors()).toEqual([]);
  });

  it("lists the root, the browser-safe UI kit, the Worker entry and the costumes in exports (D-07, D-82, D-173)", () => {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { exports: Record<string, string> };
    expect(pkg.exports).toEqual({ ".": "./src/index.ts", "./ui": "./src/ui/index.ts", "./workers": "./src/workers/index.ts", "./costumes.css": "./src/ui/costumes.css" });
  });
});
