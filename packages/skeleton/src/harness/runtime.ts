import { BudgetExceeded } from "../errors.ts";
import type { ToolDef } from "../guard/tools.ts";
import type { Step } from "./types.ts";

export interface StepOptions {
  /** The step's key in the task state, unique within the task. */
  key: string;
  round: number;
  /** Model IDs the step's gateway calls may not be served by. */
  exclude?: ReadonlySet<string>;
  /**
   * Pattern-owned tools added to the app's tools for this step only (retrieval's `search`). They are read-only,
   * so a resumed tool loop runs their answered calls again to rebuild what the pattern keeps in memory.
   */
  tools?: readonly ToolDef<never, unknown>[];
}

/**
 * Internal: this run of a task must end now without finishing it, because another runner holds the task or the
 * job that started the run lost its lease or ran out of time. The task stays as saved for the next run. A
 * BudgetExceeded, so every stop path (the gateway, the tool loop) lets it through.
 */
export class RunAborted extends BudgetExceeded {
  readonly reason: "claim" | "job";
  constructor(reason: "claim" | "job") {
    super("user", 0, 0, "task");
    this.reason = reason;
    this.message = reason === "claim" ? "another runner holds this task" : "the job running this task was stopped";
  }
}

/**
 * Internal, set by `monitor`: true when an action step's input calls for no action at all (no event over the
 * threshold), so nobody is asked to approve nothing. The step still runs and must act on nothing.
 */
export const NO_ACTION = Symbol("ossuary.step.noAction");

/** Runs a step once: replays its saved output on resume, otherwise runs it and saves the state. */
export type StepRunner = <I, O>(step: Step<I, O>, input: I, opts: StepOptions) => Promise<O>;
