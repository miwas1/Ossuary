// pipeline(steps): steps run in order, each output feeding the next (Requirement 18).
import type { PipelinePattern, Step } from "./types.ts";
import type { StepRunner } from "./runtime.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pipeline(steps: readonly Step<any, any>[]): PipelinePattern {
  return { kind: "pipeline", steps: [...steps] };
}

export interface PipelineOptions {
  /** The models that served an earlier step, by its key. */
  servedBy?: (key: string) => readonly string[];
  /** True for a routing entry with role: judge. */
  isJudge?: (stepName: string) => boolean;
}
export async function runPipeline(pattern: PipelinePattern, input: unknown, run: StepRunner, opts: PipelineOptions = {}): Promise<unknown> {
  let value = input;
  const keys: string[] = [];
  for (const [i, step] of pattern.steps.entries()) {
    const key = `${i}:${step.name}`;
    // A judge step in a pipeline never runs on a model that served an earlier step (HAR-02, P4 judge separation).
    const exclude = step.kind === "model" && opts.isJudge?.(step.name) && opts.servedBy ? new Set(keys.flatMap((k) => [...opts.servedBy!(k)])) : undefined;
    value = await run(step as never, value, { key, round: 0, ...(exclude ? { exclude } : {}) });
    keys.push(key);
  }
  return value;
}
