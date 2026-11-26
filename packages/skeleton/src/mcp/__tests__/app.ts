// Test helper: a small GEN app with one app tool and one Skill, for the MCP tests.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fakeModelRegister } from "../../gateway/fake.ts";
import { defineApp } from "../../harness/define-app.ts";
import { generateEvaluate } from "../../harness/generate-evaluate.ts";
import type { Step, Verdict } from "../../harness/types.ts";
import { tempApp } from "../../harness/__tests__/helpers.ts";

const generate: Step<{ input: { topic: string } }, string> = {
  name: "generate",
  kind: "model",
  run: async ({ input }, ctx) => (await ctx.gateway.call({ system: "write", turn: [{ role: "user", content: input.topic }] })).value,
};
const evaluate: Step<unknown, Verdict> = { name: "evaluate", kind: "model", run: async () => ({ pass: true, score: 1, feedback: "" }) };

export function mcpTestApp(opts: { tools?: string[]; limit?: number } = {}) {
  const dir = tempApp({
    code: "GEN-A1-R1",
    routing: { generate: { tier: "small", effort: "low" }, evaluate: { tier: "mid", effort: "low", role: "judge" } },
    extra: { interfaces: { mcp: { path: "/api/mcp", tools: opts.tools ?? ["shout"], ...(opts.limit ? { rate_limit_per_minute: opts.limit } : {}) }, skills: ["demo"] } },
  });
  fs.mkdirSync(path.join(dir, "skills/demo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills/demo/SKILL.md"), "---\nname: demo\ndescription: Use when testing.\n---\n# Demo\nSay hello.\n");
  return defineApp({ dir, pattern: generateEvaluate({ generate, evaluate: evaluate as never, maxRounds: 1 }), models: fakeModelRegister() });
}

export const shout = { description: "Upper-case a word", input: z.object({ word: z.string() }), output: z.object({ word: z.string() }), run: async ({ word }: { word: string }) => ({ word: word.toUpperCase() }) };
