// The bounded tool loop (03 Requirement 7, D-107, D-108): offer the visible tools, run every tool call
// through the registry, feed the results back, and stop at the task's step limit. Every call gets
// exactly one result; a call the loop can't answer is named on the span before the run stops.
// The loop saves its place after every model turn and every answer, so a resumed step never asks the
// model again for a turn it already has, and never runs an answered call twice (D-128).
import { createHash } from "node:crypto";
import { ActionRefused, ApprovalPending, BudgetExceeded, OssuaryError } from "../errors.ts";
import { stableStringify } from "../gateway/assemble.ts";
import type { CallRequest, Message, Part, ToolCall } from "../gateway/types.ts";
import { OutputFiltered } from "../guard/filter.ts";
import type { ToolAction, ToolDef, ToolRegistry } from "../guard/tools.ts";
import { GEN_AI_TOOL, OPERATION, OSSUARY } from "../trace/attributes.ts";
import { currentSpan, span } from "../trace/trace.ts";
import type { CallResult, ScopedGateway } from "../gateway/gateway.ts";

export interface LoopRequest extends Omit<CallRequest<string>, "tools" | "schema"> {
  /** At most this many model turns, below the task's step limit. */
  maxTurns?: number;
}

export interface LoopResult {
  text: string;
  turns: number;
  calls: { id: string; name: string; ok: boolean }[];
  model: string;
  costMicros: number;
}

export interface CallAnswer {
  id: string;
  content: string;
  isError: boolean;
}

/** An action tool the loop ran, for the audit trail and undo (D-132); the registry reports it. */
export type LoopAction = ToolAction;

/** Where a loop stands. Plain JSON, kept in the task state while its step runs (D-128). */
export interface LoopSave {
  /** What the loop added after the request's own turn: assistant turns and their tool results. */
  messages: Message[];
  turns: number;
  calls: LoopResult["calls"];
  costMicros: number;
  /** The tool names offered on the last model turn. */
  tools: string[];
  /** A model turn whose tool calls aren't all answered yet. */
  pending?: { assistant: Part[]; toolCalls: ToolCall[]; answers: CallAnswer[] };
  done?: LoopResult;
}

export interface LoopContext {
  gateway: Pick<ScopedGateway, "call">;
  /** The step's tools. An action tool passes the approval gate inside `tools.call` (HAR-08). */
  tools: ToolRegistry;
  taint(source: string): void;
  /** Charge one step for a follow-up turn; throws BudgetExceeded at the limit. */
  startTurn(): void;
  /** Steps left in the task budget. */
  stepsLeft(): number;
  /** Saved loop state. Without it, an interrupted loop starts again from its first turn. */
  checkpoint?: { load(): LoopSave | undefined; save(state: LoopSave): Promise<void> };
  /**
   * Tools whose answered calls run again when a saved loop resumes, to rebuild what they keep in memory
   * (retrieval's search hits). Only read-only tools belong here; their new results are not used.
   */
  rerun?(name: string): boolean;
}

const MAX_RESULT_CHARS = 20_000;

function render(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}…(truncated)` : text;
}

/** Names one call for the approval gate: its turn, its ID and a hash of its input (D-126). */
export function callInstance(turn: number, call: ToolCall): string {
  const hash = createHash("sha256").update(stableStringify(call.input ?? null)).digest("hex").slice(0, 16);
  return `t${turn}:${call.id}:${hash}`;
}

/** Run one tool call; any failure becomes an error result for the model, never a skipped call. */
async function answer(ctx: LoopContext, call: ToolCall, turn: number): Promise<CallAnswer> {
  const def: ToolDef<never, unknown> | undefined = ctx.tools.get(call.name);
  return span(`${OPERATION.tool} ${call.name}`, { [GEN_AI_TOOL.name]: call.name, [GEN_AI_TOOL.callId]: call.id }, async (sp) => {
    try {
      if (def?.action) {
        // A hidden tool or an invalid input never reaches a person: only a call that could run is proposed.
        if (!ctx.tools.list().some((t) => t.name === def.name)) return { id: call.id, content: `Tool "${def.name}" is not available now and did not run.`, isError: true };
        if (!def.input.safeParse(call.input).success) return { id: call.id, content: `Tool "${def.name}" input is invalid and it did not run.`, isError: true };
      }
      let out: unknown;
      try {
        // An action tool's approval covers exactly this call (D-126); the registry asks the gate.
        out = await ctx.tools.call(call.name, call.input, def?.action ? { instance: callInstance(turn, call), callId: call.id } : {});
        if (def?.action) sp.set({ [OSSUARY.approvalStatus]: "approved" });
      } catch (err) {
        if (err instanceof ApprovalPending && def?.action) sp.set({ [OSSUARY.approvalStatus]: "pending" });
        if (err instanceof ActionRefused && def?.action && err.action === def.name) {
          sp.set({ [OSSUARY.approvalStatus]: err.outcome });
          return { id: call.id, content: `The action "${def.name}" was ${err.outcome} by the approval gate and did not run.`, isError: true };
        }
        throw err;
      }
      // Untrusted output taints the task before it enters any model context (D-108).
      if (def?.taints) ctx.taint(`tool:${def.name}`);
      return { id: call.id, content: render(out), isError: false };
    } catch (err) {
      if (err instanceof ApprovalPending || err instanceof BudgetExceeded || err instanceof ActionRefused || err instanceof OutputFiltered) throw err;
      const message = err instanceof OssuaryError || err instanceof Error ? err.message : String(err);
      sp.set({ "ossuary.tool.error": true });
      return { id: call.id, content: `Tool "${call.name}" failed: ${message.slice(0, 500)}`, isError: true };
    }
  });
}

function recordUnanswered(ids: string[]) {
  if (ids.length) currentSpan()?.set({ [OSSUARY.toolUnanswered]: ids });
}

/** The same turn without a vendor's own blocks, for when they can no longer be replayed. */
const neutral = (m: Message): Message => (typeof m.content === "string" ? m : { ...m, content: m.content.filter((p) => p.type !== "replay") });

/** On resume, run the answered calls of `rerun` tools again, so what they keep in memory is back (retrieval's hits). */
async function rerunAnswered(ctx: LoopContext, saved: LoopSave): Promise<void> {
  if (!ctx.rerun) return;
  const calls = saved.messages.flatMap((m) => (m.role === "assistant" && typeof m.content !== "string" ? m.content : []));
  const answered: { name: string; input: unknown }[] = calls.flatMap((p) => (p.type === "tool_call" ? [{ name: p.name, input: p.input }] : []));
  if (saved.pending) answered.push(...saved.pending.toolCalls.slice(0, saved.pending.answers.length));
  for (const c of answered) if (ctx.rerun(c.name)) await ctx.tools.call(c.name, c.input).catch(() => undefined);
}

export async function runToolLoop(ctx: LoopContext, req: LoopRequest): Promise<LoopResult> {
  const saved = ctx.checkpoint?.load();
  if (saved) await rerunAnswered(ctx, saved);
  if (saved?.done) return saved.done;
  const st: LoopSave = saved ?? { messages: [], turns: 0, calls: [], costMicros: 0, tools: [] };
  const persist = async () => ctx.checkpoint?.save(st);
  for (;;) {
    if (!st.pending) {
      if (st.turns >= 1) ctx.startTurn();
      const offered = ctx.tools.list();
      const names = offered.map((t) => t.name);
      // A vendor's thinking blocks are valid only while the tool list they were written under stands.
      // When a taint hides tools, earlier turns go back as plain text and tool calls (D-127).
      if (st.turns >= 1 && names.join("\n") !== st.tools.join("\n")) st.messages = st.messages.map(neutral);
      st.tools = names;
      const res: CallResult<string> = await ctx.gateway.call({ ...req, tools: offered, turn: [...req.turn, ...st.messages] });
      st.turns += 1;
      st.costMicros += res.costMicros;
      if (res.stop !== "tool_use" || res.toolCalls.length === 0) {
        st.done = { text: res.text, turns: st.turns, calls: st.calls, model: res.model, costMicros: st.costMicros };
        await persist();
        return st.done;
      }
      // No step left for the turn that would read these results: run nothing, name them, and stop.
      const limitHit = req.maxTurns !== undefined && st.turns >= req.maxTurns;
      if (ctx.stepsLeft() <= 0 || limitHit) {
        recordUnanswered(res.toolCalls.map((c) => c.id));
        if (limitHit) throw new BudgetExceeded("steps", req.maxTurns!, st.turns + 1);
        ctx.startTurn(); // throws the task's own steps BudgetExceeded
        throw new BudgetExceeded("steps", st.turns, st.turns + 1);
      }
      st.pending = { assistant: res.assistant, toolCalls: res.toolCalls, answers: [] };
      await persist();
    }
    // Answer the calls in order. If one throws (an approval wait or a stop), the ones not yet answered
    // are recorded on the span before the error goes up (03 Requirement 7.7).
    const { assistant, toolCalls, answers } = st.pending;
    for (let i = answers.length; i < toolCalls.length; i += 1) {
      try {
        answers.push(await answer(ctx, toolCalls[i]!, st.turns));
      } catch (err) {
        recordUnanswered(toolCalls.slice(i).map((c) => c.id));
        throw err;
      }
      await persist();
    }
    for (const [i, a] of answers.entries()) st.calls.push({ id: a.id, name: toolCalls[i]!.name, ok: !a.isError });
    st.messages.push({ role: "assistant", content: assistant });
    st.messages.push({ role: "user", content: answers.map((a) => ({ type: "tool_result" as const, id: a.id, content: a.content, ...(a.isError ? { isError: true } : {}) })) });
    delete st.pending;
    await persist();
  }
}
