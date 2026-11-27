// The tool registry (SEC-02): privileged tools disappear once the task is tainted, and every input
// is validated against its schema before a tool runs. An action tool passes the approval gate here,
// whether a model asked for it in a tool loop or a step called it directly (HAR-08, SEC-06).
import { createHash } from "node:crypto";
import { z, type ZodType } from "zod";
import { ActionRefused, ApprovalPending, GuardError, ManifestError } from "../errors.ts";
import { stableStringify } from "../gateway/assemble.ts";
import type { ToolSpec } from "../gateway/types.ts";
import { toJsonOutput } from "../harness/task-state.ts";
import type { RunContext } from "../harness/types.ts";
import type { ProposedAction } from "./approval.ts";

export interface ToolDef<I = unknown, O = unknown> {
  name: string;
  description: string;
  input: ZodType<I>;
  /** Can change state, send, pay, publish, delete, or read beyond the task's own input. */
  privileged: boolean;
  run(input: I, ctx: RunContext): Promise<O>;
  /** Its output comes from outside the app (web pages, uploads), so it taints the task (D-108). */
  taints?: boolean;
  /** An action tool: every call passes ctx.approve first, in a loop or not (HAR-08, D-107). */
  action?: {
    reversible: boolean;
    external?: boolean;
    summary?(input: I): string;
    /** Required when the policy runs reversible actions on their own with undo (UX-05). */
    undo?(input: I, ctx: RunContext): Promise<void | boolean>;
  };
}

export interface ToolCallOptions {
  /** Tells this call's approval apart from others of the same tool in the step (the loop's turn, call ID and input hash, D-126). */
  instance?: string;
  /** The model's call ID, for the audit trail. */
  callId?: string;
}

/** An action tool that ran, for the audit trail and undo (D-132). `input` is what run() received, after parsing. */
export interface ToolAction {
  tool: string;
  callId: string;
  input: unknown;
  reversible: boolean;
}

export interface ToolRegistry {
  /** The tools a model may be offered now, as gateway tool specs. */
  list(): ToolSpec[];
  /** Run a tool. An action tool asks ctx.approve first and runs only when approved or auto (HAR-08). */
  call(name: string, input: unknown, opts?: ToolCallOptions): Promise<unknown>;
  /** A tool's definition, visible or not; undefined for an unknown name. */
  get(name: string): ToolDef<never, unknown> | undefined;
}

const hashOf = (value: unknown) => createHash("sha256").update(stableStringify(value ?? null)).digest("hex").slice(0, 16);

const TOOL_NAME = /^[a-z][a-z0-9_]*$/;

/** Check tool names once, at definition time (Requirement 4.1). */
export function checkTools(tools: readonly ToolDef<never, unknown>[], file: string): void {
  const seen = new Set<string>();
  for (const t of tools) {
    if (!TOOL_NAME.test(t.name)) throw new ManifestError(file, [{ path: `tools.${t.name}`, message: "tool names match ^[a-z][a-z0-9_]*$" }]);
    if (seen.has(t.name)) throw new ManifestError(file, [{ path: `tools.${t.name}`, message: "duplicate tool name" }]);
    seen.add(t.name);
  }
}

export function privilegedNames(tools: readonly ToolDef<never, unknown>[]): ReadonlySet<string> {
  return new Set(tools.filter((t) => t.privileged).map((t) => t.name));
}

/**
 * A registry over `tools` whose visibility is read from `tainted()` on every call. An action tool goes through
 * `ctx().approve`; `onAction` hears of every action tool that ran, with the parsed input it ran on (D-132).
 */
export function createToolRegistry(
  tools: readonly ToolDef<never, unknown>[],
  tainted: () => boolean,
  ctx: () => RunContext,
  hooks: { onAction?(action: ToolAction): Promise<void> } = {},
): ToolRegistry {
  const visible = () => tools.filter((t) => !(t.privileged && tainted()));
  // Direct calls of action tools in this registry's step, so two identical calls get an approval each.
  let direct = 0;
  return {
    get: (name) => tools.find((t) => t.name === name),
    list: () => visible().map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.input) as Record<string, unknown> })),
    async call(name, input, opts = {}) {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new GuardError(`no tool named "${name}"`);
      if (tool.privileged && tainted()) throw new GuardError(`tool "${name}" is privileged and the task is tainted (SEC-02)`);
      const parsed = tool.input.safeParse(input);
      if (!parsed.success) throw new GuardError(`tool "${name}" input is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
      const c = ctx();
      if (!tool.action) return tool.run(parsed.data as never, c);
      if (typeof c.approve !== "function") throw new GuardError(`action tool "${name}" runs only through the approval gate (HAR-08)`);
      // What run() gets is what the person sees and what undo replays, so it must be storable as it is.
      const ran = toJsonOutput(name, parsed.data);
      const action: ProposedAction = {
        name,
        summary: tool.action.summary ? tool.action.summary(parsed.data as never) : `run ${name}`,
        reversible: tool.action.reversible,
        external: tool.action.external === true,
        preview: ran,
        instance: opts.instance ?? `call${(direct += 1)}:${hashOf(ran)}`,
      };
      const outcome = await c.approve(action);
      if (outcome.status === "pending") throw new ApprovalPending(outcome.approvalId, name);
      if (outcome.status === "rejected" || outcome.status === "forbidden") throw new ActionRefused(name, outcome.status, outcome.approvalId);
      const out = await tool.run(parsed.data as never, c);
      await hooks.onAction?.({ tool: name, callId: opts.callId ?? action.instance!, input: ran, reversible: tool.action.reversible });
      return out;
    },
  };
}
