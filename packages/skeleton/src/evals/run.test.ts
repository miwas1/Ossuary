// The eval runner, stored results and CLI helpers on PGlite (02-skeleton-complete Requirements 10 to 14).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { fakeModelRegister } from "../gateway/fake.ts";
import { defineApp } from "../harness/define-app.ts";
import { generateEvaluate } from "../harness/generate-evaluate.ts";
import type { Step, Verdict } from "../harness/types.ts";
import { fakeGateway, memDb, tempApp } from "../harness/__tests__/helpers.ts";
import { changedApps, evalProviderMode, parseEvalArgs, providerMode } from "./cli.ts";
import { checkRelease } from "./release.ts";
import { resultsFileName, storeRun, writeResultsFile } from "./results.ts";
import { runEvals } from "./run.ts";

const generate: Step<{ input: { topic: string } }, string> = {
  name: "generate",
  kind: "model",
  run: async ({ input }, ctx) => (await ctx.gateway.call({ system: "write", turn: [{ role: "user", content: input.topic }] })).value,
};
// The task's own judge step passes without a call, so only the rubric grader calls the judge route.
const evaluate: Step<{ candidate: string }, Verdict> = { name: "evaluate", kind: "model", run: async () => ({ pass: true, score: 1, feedback: "" }) };

describe("runEvals on PGlite", () => {
  let db: DbHandle;
  beforeAll(async () => {
    db = await memDb();
  }, 60_000);
  afterAll(() => db.close());

  function app(models = fakeModelRegister()) {
    const dir = tempApp({ code: "GEN-A1-R1", routing: { generate: { tier: "small", effort: "low" }, evaluate: { tier: "mid", effort: "low", role: "judge" } } });
    fs.mkdirSync(path.join(dir, "evals/tasks/core"), { recursive: true });
    fs.mkdirSync(path.join(dir, "prompts"));
    fs.writeFileSync(path.join(dir, "prompts/rubric.md"), "Pass if it names the topic.");
    const task = (id: string, topic: string) =>
      fs.writeFileSync(
        path.join(dir, `evals/tasks/core/${id}.yaml`),
        `id: ${id}\ninput: { topic: "${topic}" }\nexpect:\n  - { grader: regex, path: output.candidate, pattern: "${topic}" }\n  - { grader: rubric, path: output.candidate, rubric_file: prompts/rubric.md }\n`,
      );
    task("a", "owl");
    task("b", "fox");
    return { dir, def: defineApp({ dir, pattern: generateEvaluate({ generate, evaluate: evaluate as never, maxRounds: 1 }), models }) };
  }

  it("runs k trials, grades with the judge on a model that didn't serve the task, and stores everything", async () => {
    const { dir, def } = app();
    let n = 0;
    const judged: string[] = [];
    const { gateway } = fakeGateway((req) => {
      if (req.modelId.endsWith(":mid")) {
        judged.push(req.modelId);
        return { kind: "ok", text: JSON.stringify({ pass: true, score: 0.8, feedback: "fine" }) };
      }
      n += 1;
      // The second trial of every task writes the wrong animal, so pass^2 is 0 and pass@1 is 0.5.
      return { kind: "ok", text: n % 2 === 0 ? "a cat" : String(req.segments.at(-1)!.parts[0]!.type === "text" ? (req.segments.at(-1)!.parts[0] as { text: string }).text : "") };
    });
    const run = await runEvals({ app: def, appDir: dir, set: "core", k: 2, db, gateway });
    expect(run.summary).toMatchObject({ tasks: 2, trials: 4, k: 2, passAt1: 0.5, passK: 0, failures: 2 });
    expect(run.models).toEqual(["fake:small"]);
    expect(judged.every((m) => m === "fake:mid")).toBe(true);
    expect(run.trials.every((t) => t.grades.length === 2)).toBe(true);
    const runId = await storeRun(db, { appId: def.id, provider: "fake", gitSha: "abc1234", harnessVersion: "0.0.0+abc", k: 2, startedAt: new Date("2026-11-27T10:00:00Z") }, run);
    const rows = await db.execute(sql`select provider, harness_version, k, models from bones.eval_runs where id = ${runId}`);
    expect(rows[0]).toMatchObject({ provider: "fake", harness_version: "0.0.0+abc", k: 2, models: ["fake:small"] });
    const results = await db.execute(sql`select count(*)::int as n, count(task_id)::int as t, count(latency_ms)::int as l from bones.eval_results where run_id = ${runId}`);
    expect(results[0]).toMatchObject({ n: 4, t: 4, l: 4 });
  });

  it("never grades on a model that served the task, and fails closed when none is left (HAR-02)", async () => {
    const models = fakeModelRegister();
    // The judge's fallback is the generator's fallback, and both primaries fail.
    models.tiers.mid = { primary: "fake:mid", fallback: "fake-b:small" };
    const { dir, def } = app(models);
    const judged: string[] = [];
    const { gateway } = fakeGateway(
      (req) => {
        const rubric = req.segments[0]!.parts.some((p) => p.type === "text" && p.text.includes("You grade one output"));
        if (rubric) judged.push(req.modelId);
        if (req.modelId === "fake:small" || (rubric && req.modelId === "fake:mid")) return { kind: "server" };
        return { kind: "ok", text: rubric ? JSON.stringify({ pass: true, score: 1, feedback: "ok" }) : "owl fox" };
      },
      { models },
    );
    const run = await runEvals({ app: def, appDir: dir, set: "core", k: 1, db, gateway });
    expect(run.models).toEqual(["fake-b:small"]);
    expect(judged).not.toContain("fake-b:small");
    const rubricGrades = run.trials.map((t) => t.grades.find((g) => g.grader === "rubric")!);
    expect(rubricGrades.every((g) => !g.pass && /rubric grader failed/.test(g.reason))).toBe(true);
  });

  it("writes the results file and appends a second run to it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ossuary-results-"));
    const meta = { appId: "x", provider: "fake" as const, gitSha: "abc1234", harnessVersion: "v", k: 1, startedAt: new Date("2026-11-27T10:00:00Z") };
    const summary = { tasks: 0, trials: 0, k: 1, passAt1: 0, passK: 0, failures: 0, failedTasks: [], costMicros: 0, costPerSuccessMicros: null, latencyP50Ms: 0, latencyP95Ms: 0 };
    const run = { set: "core", summary, trials: [], models: [], graderCostMicros: 0 };
    const release = checkRelease({ core: summary }, null, { release: { measure: "pass@1", threshold: 0.5, targetRequired: false, longRuns: 0 } }, "fake");
    const file = writeResultsFile(dir, meta, [run], release);
    writeResultsFile(dir, meta, [run], release);
    expect(path.basename(file)).toBe(resultsFileName(meta.startedAt, "abc1234"));
    expect(path.basename(file)).toBe("2026-11-27-abc1234.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8")) as { runs: { provider: string; countsTowardRelease: boolean }[] };
    expect(doc.runs).toHaveLength(2);
    expect(doc.runs[0]).toMatchObject({ provider: "fake", countsTowardRelease: false });
  });
});

describe("eval CLI helpers (Requirement 14)", () => {
  it("parses flags, including --set and --sets", () => {
    expect(parseEvalArgs(["--app", "echo", "--set", "core", "--k", "3"])).toEqual({ apps: ["echo"], sets: ["core"], k: 3, changed: false });
    expect(parseEvalArgs(["--sets", "regression,safety", "--sample", "10", "--changed"])).toMatchObject({ sets: ["regression", "safety"], sample: 10, changed: true });
    expect(() => parseEvalArgs(["--k", "0"])).toThrow(/positive integer/);
    expect(() => parseEvalArgs(["--wat"])).toThrow(/unknown flag/);
    expect(parseEvalArgs(["--db", "pglite://memory"])).toMatchObject({ db: "pglite://memory" });
    expect(() => parseEvalArgs(["--db"])).toThrow(/database URL/);
  });

  it("runs evals on the fake provider unless live is asked for; a key alone never spends money", () => {
    expect(evalProviderMode({})).toBe("fake");
    expect(evalProviderMode({ ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k" })).toBe("fake");
    expect(evalProviderMode({ OSSUARY_PROVIDER: "live" })).toBe("live");
    expect(evalProviderMode({ OSSUARY_PROVIDER: "live" }, "fake")).toBe("fake");
    expect(evalProviderMode({}, "live")).toBe("live");
  });

  it("chooses an app's provider mode (D-88)", () => {
    expect(providerMode({})).toBe("fake");
    expect(providerMode({ OPENAI_API_KEY: "k" })).toBe("live");
    expect(providerMode({ OPENAI_API_KEY: "k", OSSUARY_PROVIDER: "fake" })).toBe("fake");
    expect(providerMode({ OSSUARY_PROVIDER: "fake" }, "live")).toBe("live");
  });

  it("finds changed apps, or all of them when models.yaml changed", () => {
    const apps = ["apps/echo", "examples/epitaph"];
    expect(changedApps(apps, ["apps/echo/prompts/generate.md"])).toEqual(["apps/echo"]);
    expect(changedApps(apps, ["examples/epitaph/routing.yaml", "README.md"])).toEqual(["examples/epitaph"]);
    expect(changedApps(apps, ["models.yaml"])).toEqual(apps);
    expect(changedApps(apps, ["docs/x.md"])).toEqual([]);
  });
});
