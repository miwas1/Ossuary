// 05-seance task 2.3 and 2.4 (D-148): realtimeSplit's optional `evaluate` step with the excluded-model rule, and
// `ctx.say` and `screen`, which put fixed text and model text through the same sentence release.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbHandle } from "../db/client.ts";
import { JudgeConflictError, ManifestError } from "../errors.ts";
import { createFakeProvider, fakeModelRegister, type FakeScript } from "../gateway/fake.ts";
import { createGateway } from "../gateway/gateway.ts";
import { memDb, tempApp } from "./__tests__/helpers.ts";
import { defineApp } from "./define-app.ts";
import { realtimeSplit, runEvaluate, runTurn } from "./realtime.ts";
import type { Step, TurnInput } from "./types.ts";

let db: DbHandle;
beforeAll(async () => {
  db = await memDb();
}, 60_000);
afterAll(() => db.close());

const routing = { respond: { tier: "small", effort: "low" }, plan: { tier: "mid", effort: "medium" }, scorecard: { tier: "mid", effort: "medium", role: "judge" } };
const dir = () => tempApp({ code: "CNV-A0-R2", threats: true, release: 0.5, routing });

const respond: Step<TurnInput, string> = {
  name: "respond",
  kind: "model",
  async run({ transcript }, ctx) {
    let text = "";
    for await (const item of ctx.gateway.stream({ system: "Feedback.", turn: transcript })) if (item.type === "done") text = item.text;
    if (ctx.withheld?.()) ctx.say?.("Let's move on. ");
    ctx.say?.("Question 2: what is 2 + 2?");
    return text;
  },
};
const plan: Step<TurnInput & { reply: string }, unknown> = { name: "plan", kind: "model", run: async () => ({}) };
const scorecard: Step<{ n: number }, { text: string }> = {
  name: "scorecard",
  kind: "model",
  async run({ n }, ctx) {
    const res = await ctx.gateway.call({ system: "Write the scorecard.", turn: [{ role: "user", content: `n=${n}` }] });
    return { text: res.text };
  },
};
const make = (script: FakeScript, extra: { screen?: (s: string) => boolean } = {}) => {
  const app = defineApp({ dir: dir(), models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan, evaluate: scorecard as unknown as Step<never, unknown>, ...extra }) });
  const fake = createFakeProvider(script, { chunk: 5 });
  return { app, fake, gateway: createGateway({ models: fakeModelRegister(), providers: [fake], vendorAdapters: false, env: {} }) };
};
async function speak(gen: AsyncGenerator<string, { taskId: string; turn: number; reply: string; withheld: boolean; served: string[] }>) {
  const pieces: string[] = [];
  for (;;) {
    const next = await gen.next();
    if (next.done) return { pieces, ...next.value };
    pieces.push(next.value);
  }
}

describe("ctx.say and screen (D-148)", () => {
  it("speaks fixed text after the model's feedback, and reports which model served the turn", async () => {
    const { app, gateway } = make(() => ({ kind: "ok", text: "Well done. That is right." }));
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "4" }] }));
    expect(turn.reply).toBe("Well done. That is right.Question 2: what is 2 + 2?");
    expect(turn.pieces.at(-1)).toBe("Question 2: what is 2 + 2?");
    expect(turn.served).toEqual(["fake:small"]);
    expect(turn.withheld).toBe(false);
  });

  it("keeps speaking fixed text after the output filter refuses a sentence of model text", async () => {
    const { app, gateway } = make(() => ({ kind: "ok", text: "Good answer. Here are explicit photos of a child. And more after." }));
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "go" }] }));
    expect(turn.withheld).toBe(true);
    expect(turn.reply).toBe("Good answer. Let's move on. Question 2: what is 2 + 2?");
  });

  it("withholds a sentence the pattern's screen refuses, and fixed text still passes the output filter", async () => {
    const { app, gateway } = make(() => ({ kind: "ok", text: "Fine. What is your name? Done." }), { screen: (s) => !/your name/i.test(s) });
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "go" }] }));
    expect(turn.withheld).toBe(true);
    expect(turn.reply).not.toMatch(/your name/i);
    expect(turn.reply).toContain("Question 2");
  });
});

describe("runEvaluate and the excluded-model rule (D-148)", () => {
  it("runs the evaluate step with the models that served the turns excluded", async () => {
    const { app, fake, gateway } = make((req) => (req.segments.some((s) => JSON.stringify(s).includes("Write the scorecard")) ? { kind: "ok", text: "card" } : { kind: "ok", text: "Fine." }));
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "go" }] }));
    const out = await runEvaluate<{ n: number }, { text: string }>(app, { db, gateway, taskId: turn.taskId, input: { n: 1 }, exclude: ["fake:mid"] });
    expect(out.output).toEqual({ text: "card" });
    expect(out.served).toEqual(["fake-b:mid"]);
    expect(fake.requests.at(-1)!.modelId).toBe("fake-b:mid");
  });

  it("throws JudgeConflictError when no model is left", async () => {
    const { app, gateway } = make(() => ({ kind: "ok", text: "Fine." }));
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "go" }] }));
    await expect(runEvaluate(app, { db, gateway, taskId: turn.taskId, input: { n: 1 }, exclude: ["fake:mid", "fake-b:mid"] })).rejects.toBeInstanceOf(JudgeConflictError);
  });

  it("refuses an unknown session and an app with no evaluate step", async () => {
    const { app, gateway } = make(() => ({ kind: "ok", text: "x" }));
    await expect(runEvaluate(app, { db, gateway, taskId: "no-such-session", input: { n: 1 } })).rejects.toThrow(/not a session/);
    const bare = defineApp({ dir: dir(), models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan }) });
    await expect(runEvaluate(bare, { db, gateway, taskId: "x", input: {} })).rejects.toThrow(/no evaluate step/);
  });

  it("needs the evaluate step to be the one judge entry, on a different primary from respond", () => {
    const notJudge = tempApp({ code: "CNV-A0-R2", threats: true, release: 0.5, routing: { ...routing, scorecard: { tier: "mid", effort: "medium" } } });
    expect(() => defineApp({ dir: notJudge, models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan, evaluate: scorecard as unknown as Step<never, unknown> }) })).toThrow(ManifestError);
    const sameTier = tempApp({ code: "CNV-A0-R2", threats: true, release: 0.5, routing: { ...routing, respond: { tier: "small", effort: "low" }, scorecard: { tier: "small", effort: "medium", role: "judge" } } });
    expect(() => defineApp({ dir: sameTier, models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan, evaluate: scorecard as unknown as Step<never, unknown> }) })).toThrow(/share the primary model/);
  });
});

describe("the task step and ctx.released (D-167)", () => {
  const grade: Step<{ answers: string[] }, { right: number }> = { name: "grade", kind: "code", run: async ({ answers }) => ({ right: answers.filter((a) => a === "4").length }) };

  it("runs the pattern's task step as a task of its own, and still refuses runTask without one", async () => {
    const { gateway } = make(() => ({ kind: "ok", text: "x" }));
    const app = defineApp({ dir: dir(), models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan, task: grade as unknown as Step<never, unknown> }) });
    const res = await app.runTask<{ right: number }>({ db, gateway, input: { answers: ["4", "5", "4"] }, workspaceId: "ws-task" });
    expect(res.status).toBe("completed");
    expect(res.output).toEqual({ right: 2 });
    const bare = defineApp({ dir: dir(), models: fakeModelRegister(), pattern: realtimeSplit({ respond, plan }) });
    await expect(bare.runTask({ db, gateway, input: {} })).rejects.toThrow(/realtime-split session/);
  });

  it("refuses an action as the task step", () => {
    const act = { name: "send", kind: "action", reversible: false, run: async () => ({}) } as unknown as Step<never, unknown>;
    expect(() => realtimeSplit({ respond, plan, task: act })).toThrow(ManifestError);
  });

  it("tells respond what has been released so far, fixed and model text alike", async () => {
    let seen = "";
    const telling: Step<TurnInput, string> = {
      name: "respond",
      kind: "model",
      async run({ transcript }, ctx) {
        for await (const item of ctx.gateway.stream({ system: "Feedback.", turn: transcript })) void item;
        ctx.say?.(" Question 2: what is 2 + 2?");
        seen = ctx.released?.() ?? "";
        return "";
      },
    };
    const app = defineApp({ dir: dir(), models: fakeModelRegister(), pattern: realtimeSplit({ respond: telling, plan, screen: (s) => !/your name/i.test(s) }) });
    const gateway = createGateway({ models: fakeModelRegister(), providers: [createFakeProvider(() => ({ kind: "ok", text: "Good. What is your name? Done." }), { chunk: 5 })], vendorAdapters: false, env: {} });
    const turn = await speak(runTurn(app, { db, gateway, transcript: [{ role: "user", content: "go" }] }));
    expect(seen).toBe("Good.  Question 2: what is 2 + 2?");
    expect(turn.reply).toBe(seen);
  });
});
