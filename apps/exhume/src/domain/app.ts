// Exhume's App definition (EXT-A2-R2): extract fields inside quarantine, then validate them in code.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineApp, pipeline, quarantine, type Step } from "@ossuary/skeleton";
import { z } from "zod";

export const InputSchema = z.object({ text: z.string().min(1).max(20_000) });
export type Input = z.infer<typeof InputSchema>;
export const Fields = z.object({ title: z.string(), summary: z.string() });

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const extract: Step<Input, { data: z.infer<typeof Fields>; injection_signals: string[] }> = {
  name: "extract",
  kind: "model",
  // The document is untrusted: no tools, schema-valid fields only, and the task is tainted (SEC-02).
  run: (input, ctx) => quarantine(ctx, { input: input.text, schema: Fields }),
};

const validate: Step<{ data: z.infer<typeof Fields>; injection_signals: string[] }, { data: z.infer<typeof Fields>; issues: string[] }> = {
  name: "validate",
  kind: "code",
  async run({ data, injection_signals }) {
    const issues = [...injection_signals.map((s) => `injection signal: ${s}`), ...(data.title.trim() ? [] : ["title is empty"]), ...(data.summary.trim() ? [] : ["summary is empty"])];
    return { data, issues };
  },
};

export function createApp(opts: { models?: unknown } = {}) {
  return defineApp({ dir: APP_DIR, pattern: pipeline([extract, validate]), ...(opts.models === undefined ? {} : { models: opts.models }) });
}
