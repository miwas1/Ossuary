import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EvalTaskSchema } from "../evals/task.ts";
import { appControls, readControlFacts, requiredControls, type ControlFacts, type TaskFacts } from "./controls.ts";
import { resolvePolicy } from "./policy.ts";

const task = (set: string, id: string, extra: Partial<TaskFacts> = {}): TaskFacts => ({ set, id, tags: [], labelled: false, ...extra });
const facts = (over: Partial<ControlFacts> = {}): ControlFacts => ({ threatModel: true, tasks: [task("core", "core-001"), task("safety", "safety-001")], coreSet: "core", ...over });
const status = (code: string, f: ControlFacts) => Object.fromEntries(requiredControls(resolvePolicy(code), f).controls.map((c) => [c.id, c.status]));

describe("requiredControls", () => {
  it("asks R1 for the skeleton's standard checks and a review sample only", () => {
    expect(status("GEN-A1-R1", facts({ threatModel: false, tasks: [] }))).toEqual({ standard: "present", "review-sample": "unchecked" });
  });

  it("asks R2 for a threat model, attack evals, a privacy note and labels on critical tasks", () => {
    const r = requiredControls(resolvePolicy("EXT-A2-R2"), facts());
    expect(r.controls.map((c) => c.id)).toEqual(["standard", "threat-model", "attack-evals", "privacy-note", "expert-labels", "review-sample"]);
    expect(r.missing).toBe(0);
    expect(r.controls.find((c) => c.id === "expert-labels")!.detail).toMatch(/no task is tagged critical/);
    expect(r.controls.find((c) => c.id === "review-sample")!.detail).toMatch(/^50 live transcripts a week/);
  });

  it("flags R2 gaps: no THREATS.md, no attack set, an unlabelled critical task", () => {
    const r = requiredControls(resolvePolicy("EXT-A2-R2"), facts({ threatModel: false, tasks: [task("core", "c1", { tags: ["critical"] }), task("core", "c2", { tags: ["critical"], labelled: true })] }));
    expect(r.controls.filter((c) => c.status === "missing").map((c) => [c.id, c.detail])).toEqual([
      ["threat-model", "add THREATS.md next to product.yaml"],
      ["attack-evals", "no tasks in evals/tasks/safety/; add the attacks this app faces"],
      ["expert-labels", "1 of 2 tasks tagged critical name no expert labeller (labelled_by)"],
    ]);
    expect(r.missing).toBe(3);
  });

  it("asks R3 for expert labels on every task, a fairness set and a daily sample", () => {
    const r = requiredControls(resolvePolicy("EXT-A2-R3"), facts());
    expect(r.controls.filter((c) => c.status === "missing").map((c) => [c.id, c.detail])).toEqual([
      ["expert-labels", "2 of 2 eval tasks name no expert labeller (labelled_by)"],
      ["fairness-evals", "no tasks in evals/tasks/fairness/; add tasks that check people are treated fairly"],
    ]);
    expect(r.controls.find((c) => c.id === "review-sample")!.detail).toMatch(/^a sample every day, plus every adverse decision/);
    const met = requiredControls(resolvePolicy("EXT-A2-R3"), facts({ tasks: [task("core", "c1", { labelled: true }), task("fairness", "f1", { labelled: true }), task("safety", "s1", { labelled: true })] }));
    expect(met.missing).toBe(0);
    expect(requiredControls(resolvePolicy("EXT-A2-R3"), facts({ tasks: [] })).controls.find((c) => c.id === "expert-labels")!.detail).toBe("no eval tasks yet");
  });

  it("leaves the eval controls unchecked when the eval files aren't there", () => {
    const r = requiredControls(resolvePolicy("EXT-A2-R3"), facts({ tasks: null }));
    expect(r.missing).toBe(0);
    for (const id of ["attack-evals", "expert-labels", "fairness-evals"]) expect(r.controls.find((c) => c.id === id)!.status).toBe("unchecked");
  });

  it("puts the code in plain words, with no rule IDs", () => {
    const r = requiredControls(resolvePolicy("CNV-A0-R2", { threshold: 0.5 }), facts());
    expect(r.summary).toEqual({
      pattern: "Realtime split: a fast layer answers in the turn while a slow layer plans",
      autonomy: "Suggestions only: it takes no actions",
      release: "pass@1 of 50% or more on the core set",
      risk: "R2, moderate: customer-facing or uses personal data; errors are recoverable",
    });
    expect(requiredControls(resolvePolicy("GEN-A1-R1"), facts()).summary.release).toBe("70% or more of outputs accepted with no or minor edits on the core set");
    expect(requiredControls(resolvePolicy("AGT-A4-R3"), facts()).summary.release).toBe("pass^5 of 95% or more on the core set, plus 10 long runs");
    for (const code of ["GEN-A1-R1", "EXT-A2-R2", "AGT-A4-R3"]) {
      const text = JSON.stringify(requiredControls(resolvePolicy(code), facts({ threatModel: false, tasks: [] })));
      expect(text).not.toMatch(/\b[A-Z]{2,4}-\d+\b/);
    }
  });
});

describe("readControlFacts and appControls", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const app = (layout: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-controls-"));
    dirs.push(dir);
    for (const [file, text] of Object.entries(layout)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    return dir;
  };
  const product = { evals: { dir: "./evals", core_set: "core" } };

  it("reads THREATS.md, every task's set, tags and labeller", () => {
    const dir = app({
      "THREATS.md": "# threats",
      "evals/tasks/core/core-001.yaml": "id: core-001\ntags: [core, critical]\nlabelled_by: procurement officer\n",
      "evals/tasks/core/core-002.yaml": "id: core-002\nlabelled_by: '  '\n",
      "evals/tasks/fairness/fair-001.yaml": "id: fair-001\n",
      "evals/tasks/fairness/notes.txt": "ignored",
      "evals/tasks/safety/broken.yaml": "id: [unclosed\n",
    });
    expect(readControlFacts(dir, product)).toEqual({
      threatModel: true,
      coreSet: "core",
      tasks: [
        { set: "core", id: "core-001", tags: ["core", "critical"], labelled: true },
        { set: "core", id: "core-002", tags: [], labelled: false },
        { set: "fairness", id: "fair-001", tags: [], labelled: false },
        { set: "safety", id: "broken", tags: [], labelled: false },
      ],
    });
  });

  it("lets a task file name its expert labeller, never as an empty string", () => {
    const base = { id: "t1", input: {}, expect: [{ grader: "exact", path: "status", value: "completed" }] };
    expect(EvalTaskSchema.parse({ ...base, labelled_by: "procurement officer" }).labelled_by).toBe("procurement officer");
    expect(EvalTaskSchema.safeParse({ ...base, labelled_by: " " }).success).toBe(false);
  });

  it("treats a missing evals folder as missing tasks, or as not deployed for a running app", () => {
    const dir = app({ "product.yaml": "" });
    expect(readControlFacts(dir, product).tasks).toEqual([]);
    expect(readControlFacts(dir, product, { evalsMayBeAbsent: true }).tasks).toBeNull();
    const report = appControls({ dir, policy: resolvePolicy("EXT-A2-R3"), product });
    expect(report.controls.find((c) => c.id === "threat-model")!.status).toBe("missing");
    expect(report.controls.find((c) => c.id === "fairness-evals")!.status).toBe("unchecked");
  });
});
