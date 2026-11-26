// The tool registry (SEC-02): privileged tools disappear once the task is tainted, and every input
// is validated against its schema before a tool runs.
import { z, type ZodType } from "zod";
import { GuardError, ManifestError } from "../errors.ts";
import type { ToolSpec } from "../gateway/types.ts";
import type { RunContext } from "../harness/types.ts";

export interface ToolDef<I = unknown, O = unknown> {
  name: string;
  description: string;
  input: ZodType<I>;
  /** Can change state, send, pay, publish, delete, or read beyond the task's own input. */
  privileged: boolean;
  run(input: I, ctx: RunContext): Promise<O>;
}

export interface ToolRegistry {
  /** The tools a model may be offered now, as gateway tool specs. */
  list(): ToolSpec[];
  call(name: string, input: unknown): Promise<unknown>;
}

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

/** A registry over `tools` whose visibility is read from `tainted()` on every call. */
export function createToolRegistry(tools: readonly ToolDef<never, unknown>[], tainted: () => boolean, ctx: () => RunContext): ToolRegistry {
  const visible = () => tools.filter((t) => !(t.privileged && tainted()));
  return {
    list: () => visible().map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.input) as Record<string, unknown> })),
    async call(name, input) {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new GuardError(`no tool named "${name}"`);
      if (tool.privileged && tainted()) throw new GuardError(`tool "${name}" is privileged and the task is tainted (SEC-02)`);
      const parsed = tool.input.safeParse(input);
      if (!parsed.success) throw new GuardError(`tool "${name}" input is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
      return tool.run(parsed.data as never, ctx());
    },
  };
}
