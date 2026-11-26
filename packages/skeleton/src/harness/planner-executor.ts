// plannerExecutor (AGT, 03 Requirement 8, D-109): plan, execute with the tool loop, then a separate
// check on the judge entry, with that round's plan and execute models excluded (HAR-02).
import { ManifestError } from "../errors.ts";
import { VerdictSchema } from "./generate-evaluate.ts";
import type { StepRunner } from "./runtime.ts";
import type { PlannerExecutorOutput, PlannerExecutorPattern, Step, Verdict } from "./types.ts";

export function plannerExecutor<I, P, S>(opts: {
  plan: Step<{ input: I; feedback: string | null; round: number }, P>;
  execute: Step<{ input: I; plan: P; round: number }, S>;
  check: Step<{ input: I; plan: P; state: S; round: number }, Verdict>;
  maxReplans?: number;
}): PlannerExecutorPattern<I, P, S> {
  const maxReplans = opts.maxReplans ?? 1;
  if (!Number.isInteger(maxReplans) || maxReplans < 0 || maxReplans > 5) {
    throw new ManifestError("plannerExecutor", [{ path: "maxReplans", message: `must be an integer from 0 to 5, got ${maxReplans}` }]);
  }
  return { kind: "planner-executor", plan: opts.plan, execute: opts.execute, check: opts.check, maxReplans };
}

export async function runPlannerExecutor(
  pattern: PlannerExecutorPattern<unknown, unknown, unknown>,
  input: unknown,
  run: StepRunner,
  servedBy: (key: string) => readonly string[],
): Promise<PlannerExecutorOutput> {
  let feedback: string | null = null;
  for (let round = 1; ; round += 1) {
    const plan = await run(pattern.plan as never, { input, feedback, round }, { key: `plan#${round}`, round });
    const state = await run(pattern.execute as never, { input, plan, round }, { key: `execute#${round}`, round });
    const exclude = new Set([...servedBy(`plan#${round}`), ...servedBy(`execute#${round}`)]);
    const verdict = VerdictSchema.parse(await run(pattern.check as never, { input, plan, state, round }, { key: `check#${round}`, round, exclude }));
    if (verdict.pass || round > pattern.maxReplans) return { plan, state, verdict, accepted: verdict.pass, rounds: round };
    feedback = verdict.feedback;
  }
}
