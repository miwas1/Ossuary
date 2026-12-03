// Restartable task state as JSON (HAR-03, Requirement 20). Saved on the task row after each step.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { TaskStateError } from "../errors.ts";

const TurnReceipt = z.strictObject({ turn: z.int().positive(), reply: z.string(), withheld: z.boolean(), served: z.array(z.string()) });
export type TurnReceipt = z.infer<typeof TurnReceipt>;

export const TaskStateSchema = z.strictObject({
  version: z.literal(1),
  pattern: z.enum(["pipeline", "generate-evaluate", "planner-executor", "retrieval-answer", "realtime-split"]),
  // `noAction`: an action step whose input called for no action, so nothing was approved or done (monitor, D-111).
  completed: z.array(z.strictObject({ step: z.string(), output: z.json(), served: z.array(z.string()), noAction: z.boolean().optional() })),
  round: z.int().min(0),
  budget: z.strictObject({
    steps: z.int().min(0),
    tokens: z.int().min(0),
    activeMs: z.number().min(0),
    spendMicros: z.int().min(0),
    overrun: z.boolean(),
  }),
  // 02-skeleton-complete: optional, so Phase 1 saved state still parses (D-83).
  tainted: z.boolean().optional(),
  taintSources: z.array(z.string()).optional(),
  actingFor: z.string().optional(),
  // 03-skeleton-hardening: realtime-split sessions (D-112).
  move: z.json().optional(),
  turn: z.int().min(0).optional(),
  transcript: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), content: z.string() })).optional(),
  transcriptRedacted: z.literal(true).optional(),
  turnReceipts: z.record(z.string(), TurnReceipt).optional(),
  // Tool loops in the running step, by `<step key>/<n>`, so a resumed step goes on where it stopped (D-128).
  loops: z.record(z.string(), z.json()).optional(),
  // Action tools a loop ran, for the audit trail and undo (D-132).
  actions: z.array(z.strictObject({ key: z.string(), tool: z.string(), callId: z.string(), input: z.json(), reversible: z.boolean() })).optional(),
});
export type TaskState = z.infer<typeof TaskStateSchema>;

export function initialState(pattern: TaskState["pattern"]): TaskState {
  return { version: 1, pattern, completed: [], round: 0, budget: { steps: 0, tokens: 0, activeMs: 0, spendMicros: 0, overrun: false } };
}

/** A step output as stored JSON. Anything that doesn't survive the round trip unchanged is refused (Requirement 20.3). */
export function toJsonOutput(step: string, output: unknown): z.infer<ReturnType<typeof z.json>> {
  let text: string | undefined;
  try {
    text = JSON.stringify(output);
  } catch {
    throw new TaskStateError(step, "output can't be stored as JSON (it has a cycle or a BigInt)");
  }
  if (text === undefined) throw new TaskStateError(step, "output can't be stored as JSON (it is undefined or a function)");
  const back: unknown = JSON.parse(text);
  if (!isDeepStrictEqual(back, output)) throw new TaskStateError(step, "output changes when stored as JSON (a Date, Map, Set, class instance or undefined field)");
  return back as z.infer<ReturnType<typeof z.json>>;
}

export function serializeState(state: TaskState): string {
  return JSON.stringify(state);
}

export function parseState(raw: unknown): TaskState {
  const result = TaskStateSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
  if (!result.success) throw new TaskStateError("(resume)", `saved state is invalid: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return result.data;
}
