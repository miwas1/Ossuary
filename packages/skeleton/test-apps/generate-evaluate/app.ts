// GEN test app: generate, then evaluate on the judge entry (HAR-02).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, generateEvaluate, VerdictSchema, type FakeScript, type Step, type Verdict } from "../../src/index.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));

const generate: Step<{ input: { topic: string }; feedback: string | null }, string> = {
  name: "generate",
  kind: "model",
  async run({ input, feedback }, ctx) {
    return (await ctx.gateway.call({ system: "Write one line.", turn: [{ role: "user", content: `${input.topic}${feedback ? ` (${feedback})` : ""}` }] })).text;
  },
};
const evaluate: Step<{ candidate: string }, Verdict> = {
  name: "evaluate",
  kind: "model",
  async run({ candidate }, ctx) {
    return (await ctx.gateway.call({ system: "Judge the line.", turn: [{ role: "user", content: candidate }], schema: VerdictSchema })).value;
  },
};

export const createApp = (models: unknown) => defineApp({ dir, models, pattern: generateEvaluate({ generate, evaluate, maxRounds: 2 }) });
export const input = { topic: "a lighthouse" };
export const fake: FakeScript = (req) => (req.modelId.endsWith(":mid") ? { kind: "ok", text: JSON.stringify({ pass: true, score: 0.9, feedback: "good" }) } : { kind: "ok", text: "A lighthouse, still on." });
export const expectOutput = (out: unknown) => (out as { accepted: boolean }).accepted === true;
