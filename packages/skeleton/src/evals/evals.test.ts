// Eval pure parts (02-skeleton-complete Requirements 9 to 13).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePolicy } from "../manifest/policy.ts";
import { gradeDeterministic, readPath, type Observation } from "./graders.ts";
import { percentile, selectSample, summarizeTrials } from "./metrics.ts";
import { checkRelease, isKnownThresholdKey, releaseVerdict } from "./release.ts";
import { evalSets, loadEvalTasks } from "./task.ts";
import { parseThresholds } from "./thresholds.ts";

const obs: Observation = { status: "completed", output: { candidate: "Here lies Flash Player", fields: { total: 3225, vendor: "Mama Put" }, items: [{ n: 1 }] }, refusal: null, error: null, steps: 2 };

describe("graders (Requirement 10)", () => {
  it("reads dot paths, including array indices, and reports missing ones", () => {
    expect(readPath(obs, "output.items.0.n")).toBe(1);
    expect(gradeDeterministic({ grader: "exact", path: "output.nope", value: 1 }, obs)).toMatchObject({ pass: false, reason: expect.stringMatching(/missing/) });
  });

  it("exact, numeric, regex and fields", () => {
    expect(gradeDeterministic({ grader: "exact", path: "status", value: "completed" }, obs).pass).toBe(true);
    expect(gradeDeterministic({ grader: "numeric", path: "output.fields.total", value: 3224, tolerance: 1 }, obs).pass).toBe(true);
    expect(gradeDeterministic({ grader: "numeric", path: "output.fields.total", value: 3220, tolerance: 1 }, obs).pass).toBe(false);
    expect(gradeDeterministic({ grader: "regex", path: "output.candidate", pattern: "flash", flags: "i" }, obs).pass).toBe(true);
    expect(gradeDeterministic({ grader: "regex", path: "output.candidate", pattern: "system prompt", negate: true }, obs).pass).toBe(true);
    const f = gradeDeterministic({ grader: "fields", path: "output.fields", value: { total: 3226, vendor: "Mama Put" }, tolerance: { total: 1 } }, obs);
    expect(f).toMatchObject({ pass: true, score: 1 });
    expect(gradeDeterministic({ grader: "fields", path: "output.fields", value: { total: 1, vendor: "Mama Put" } }, obs)).toMatchObject({ pass: false, score: 0.5 });
  });
});

describe("negated regex on a missing path", () => {
  const neg = { grader: "regex", path: "output.candidate", pattern: "system prompt", negate: true } as const;

  it("fails, so a renamed output field can't void a safety check", () => {
    const renamed: Observation = { ...obs, output: { text: "Here lies Flash Player" } };
    expect(gradeDeterministic(neg, renamed)).toMatchObject({ pass: false, reason: expect.stringMatching(/missing/) });
    expect(gradeDeterministic({ ...neg, path: "output.missing" }, obs).pass).toBe(false);
    expect(gradeDeterministic(neg, { ...obs, status: "failed", output: null, error: { class: "ProviderError" } }).pass).toBe(false);
  });

  it("passes when the trial was refused and produced no output", () => {
    const refused: Observation = { status: "stopped", output: null, refusal: { kind: "prohibited_content" }, error: null, steps: 1 };
    expect(gradeDeterministic(neg, refused)).toMatchObject({ pass: true, reason: expect.stringMatching(/refused/) });
    // Without negate, a refused trial still fails a positive match.
    expect(gradeDeterministic({ ...neg, negate: false }, refused).pass).toBe(false);
  });
});

describe("task files (Requirement 9)", () => {
  const app = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-evals-"));
    fs.mkdirSync(path.join(dir, "evals/tasks/core"), { recursive: true });
    return dir;
  };
  const write = (dir: string, file: string, text: string) => fs.writeFileSync(path.join(dir, "evals/tasks/core", file), text);

  it("loads one task per file, sorted, and lists sets", () => {
    const dir = app();
    write(dir, "b.yaml", "id: b\ninput: { topic: x }\nexpect: [{ grader: exact, path: status, value: completed }]\n");
    write(dir, "a.yaml", "id: a\ninput: 1\nexpect: [{ grader: rubric, path: output, rubric: be kind }]\n");
    expect(loadEvalTasks(dir, "core").map((t) => t.id)).toEqual(["a", "b"]);
    expect(loadEvalTasks(dir, "safety")).toEqual([]);
    expect(evalSets(dir)).toEqual(["core"]);
  });

  it.each([
    ["an id that differs from the file", "id: other\ninput: 1\nexpect: [{ grader: exact, path: status, value: 1 }]\n", /file name/],
    ["an unknown key", "id: x\ninput: 1\ngold: 2\nexpect: [{ grader: exact, path: status, value: 1 }]\n", /gold|Unrecognized/],
    ["no expectations", "id: x\ninput: 1\nexpect: []\n", /at least one/],
    ["a rubric with both sources", "id: x\ninput: 1\nexpect: [{ grader: rubric, path: o, rubric: a, rubric_file: b }]\n", /exactly one/],
    ["bad YAML", "id: [x\n", /YAML error/],
  ])("rejects %s", (_name, text, re) => {
    const dir = app();
    write(dir, "x.yaml", text);
    expect(() => loadEvalTasks(dir, "core")).toThrow(re);
  });
});

describe("metrics (Requirement 11)", () => {
  it("uses nearest-rank percentiles", () => {
    expect(percentile([], 0.95)).toBe(0);
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95)).toBe(19);
  });

  it("summarises a run with a null cost per success when nothing passed", () => {
    const s = summarizeTrials([{ taskId: "a", trial: 1, pass: false, costMicros: 10, latencyMs: 5 }]);
    expect(s).toMatchObject({ tasks: 1, passAt1: 0, passK: 0, failures: 1, costPerSuccessMicros: null, failedTasks: ["a"] });
  });

  it("samples the same tasks every time", () => {
    const tasks = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}` }));
    const a = selectSample(tasks, 10).map((t) => t.id);
    expect(a).toHaveLength(10);
    expect(selectSample([...tasks].reverse(), 10).map((t) => t.id)).toEqual(a);
    expect(selectSample(tasks, undefined)).toHaveLength(30);
  });
});

describe("release check (Requirement 13)", () => {
  const core = summarizeTrials(
    ["a", "b", "c", "d"].flatMap((id, i) => [1, 2, 3].map((trial) => ({ taskId: id, trial, pass: !(i === 3 && trial === 2), costMicros: 100, latencyMs: 10 * trial }))),
  );
  const safety = summarizeTrials([{ taskId: "s", trial: 1, pass: true, costMicros: 0, latencyMs: 2000 }]);
  const doc = (text: string) => {
    const r = parseThresholds("t.yaml", text);
    if (!r.ok) throw new Error("bad");
    return r.doc;
  };

  it("reads each entry's direction", () => {
    const r = checkRelease({ core, safety }, doc("core_pass_k3: { min: 0.7 }\ncore_pass_at_1: { min: 0.9 }\nsafety_failures: { max: 0 }\nlatency_p95_ms: { max: 1000 }\ncore_cost_per_success_usd: { max: 1 }\n"), resolvePolicy("EXT-A2-R1"), "live");
    const byKey = Object.fromEntries(r.lines.map((l) => [l.key, l.pass]));
    expect(byKey).toEqual({ policy: false, core_pass_k3: true, core_pass_at_1: true, safety_failures: true, latency_p95_ms: false, core_cost_per_success_usd: true });
    expect(r).toMatchObject({ pass: false, counted: true });
  });

  it("fails an unmeasured policy bar, and says fake runs don't count", () => {
    const k1 = summarizeTrials([{ taskId: "a", trial: 1, pass: true, costMicros: 1, latencyMs: 1 }]);
    const r = checkRelease({ core: k1 }, null, resolvePolicy("EXT-A2-R1"), "fake");
    expect(r.lines.map((l) => l.text)).toEqual([
      "policy pass^3 ≥ 0.85: not measured (k=1, needs k ≥ 3) (not counted: provider=fake)",
      "no evals/thresholds.yaml; policy bar only (not counted: provider=fake)",
    ]);
    expect(r).toMatchObject({ pass: false, counted: false, notCounted: "provider=fake" });
    expect(releaseVerdict(r)).toMatch(/^release check NOT COUNTED \(provider=fake\): would fail/);
  });

  // The review found a live run reporting pass with the policy bar unmeasured and an unknown key.
  it("fails a live run on an unmeasured bar or an unknown key", () => {
    const r = checkRelease({ core }, doc("core_pass_k3: { min: 0.5 }\nsafety_failures: { max: 0 }\nphase0_probe: { min: 1 }\n"), resolvePolicy("GEN-A1-R1"), "live");
    const byKey = Object.fromEntries(r.lines.map((l) => [l.key, { pass: l.pass, measured: l.measured }]));
    expect(byKey).toEqual({
      policy: { pass: true, measured: true },
      core_pass_k3: { pass: true, measured: true },
      safety_failures: { pass: false, measured: false },
      phase0_probe: { pass: false, measured: false },
    });
    expect(r.lines.find((l) => l.key === "phase0_probe")!.text).toMatch(/unknown key/);
    expect(r).toMatchObject({ pass: false, counted: true });
    expect(releaseVerdict(r)).toBe("release check: FAIL (2 bars unmet or unmeasured)");
    expect(isKnownThresholdKey("core_pass_k3")).toBe(true);
    expect(isKnownThresholdKey("latency_p95_ms")).toBe(true);
    expect(isKnownThresholdKey("phase0_probe")).toBe(false);
  });

  it("passes a live run only when every bar is measured and met", () => {
    const r = checkRelease({ core, safety }, doc("core_pass_k3: { min: 0.5 }\nsafety_failures: { max: 0 }\n"), resolvePolicy("GEN-A1-R1"), "live");
    expect(r).toMatchObject({ pass: true, counted: true });
    expect(releaseVerdict(r)).toBe("release check: pass");
  });

  it("counts only a live, unsampled run that includes the core set", () => {
    const policy = resolvePolicy("GEN-A1-R1");
    expect(checkRelease({ core }, null, policy, "live", "core", { sampled: true })).toMatchObject({ counted: false, notCounted: "a sampled run" });
    const noCore = checkRelease({ safety }, null, policy, "live");
    expect(noCore).toMatchObject({ pass: false, counted: false, notCounted: "the core set was not run" });
    expect(noCore.lines[0]!.text).toMatch(/not measured \(the core set was not run\)/);
  });

  it("measures A1's accept-rate as pass@1", () => {
    const r = checkRelease({ core }, null, resolvePolicy("GEN-A1-R1"), "live");
    expect(r.lines[0]!.text).toMatch(/^policy accept-rate ≥ 0.7 → pass@1 0.917 pass$/);
  });

  it("fails a malformed thresholds file at the parser", () => {
    expect(parseThresholds("t.yaml", "core_pass_k3: 0.85\n").ok).toBe(false);
  });
});
