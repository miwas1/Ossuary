// Epitaph's App definition (GEN-A1-R1): generate, then check length in code and the rubric with the judge.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, generateEvaluate, VerdictSchema, type Step, type Verdict } from "@ossuary/skeleton";
import { z } from "zod";

/** What a caller sends. Validated at the MCP boundary and by POST /api/tasks. */
export const InputSchema = z.object({ subject: z.string().min(1).max(500) });
export type Input = z.infer<typeof InputSchema>;

export const MAX_WORDS = 40;
export const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

// Path joins rather than new URL(..., import.meta.url), which the Next.js bundler would treat as assets.
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const prompt = (name: string) => fs.readFileSync(path.join(APP_DIR, "prompts", `${name}.md`), "utf8");

const generate: Step<{ input: Input; feedback: string | null }, string> = {
  name: "generate",
  kind: "model",
  async run({ input, feedback }, ctx) {
    const turn = feedback ? `Subject: ${input.subject}\nFeedback on your last attempt: ${feedback}` : `Subject: ${input.subject}`;
    // Streamed, so the first screen shows the piece as it is written.
    let text = "";
    for await (const item of ctx.gateway.stream({ system: prompt("generate"), turn: [{ role: "user", content: turn }] })) if (item.type === "done") text = item.text;
    return text.trim();
  },
};

const evaluate: Step<{ input: Input; candidate: string }, Verdict> = {
  name: "evaluate",
  kind: "model",
  async run({ input, candidate }, ctx) {
    const words = countWords(candidate);
    // Arithmetic is code, not prompt (HAR-06).
    if (words === 0 || words > MAX_WORDS) return { pass: false, score: 0, feedback: `Use at most ${MAX_WORDS} words; this one has ${words}.` };
    const res = await ctx.gateway.call({
      system: prompt("rubric"),
      turn: [{ role: "user", content: `Subject: ${input.subject}\nOutput: ${candidate}` }],
      schema: VerdictSchema,
    });
    return res.value;
  },
};

/** Build the app. `models` replaces models.yaml, for provider=fake runs and tests. */
export function createApp(opts: { models?: unknown } = {}) {
  return defineApp({ dir: APP_DIR, pattern: generateEvaluate({ generate, evaluate, maxRounds: 3 }), ...(opts.models === undefined ? {} : { models: opts.models }) });
}
