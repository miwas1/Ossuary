// runTask: run one task through its pattern under the budget, with one trace and the state saved
// after every step, so a run survives a restart (HAR-03, HAR-05, Requirements 17, 18, 20). The guard
// is wired in here: taint, tools, the approval gate, audit events and the output filter (02, Req 2 to 7).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { ActionRefused, ApprovalPending, BudgetExceeded, GuardError, Refused, StopRequested, TaskStateError } from "../errors.ts";
import type { Gateway } from "../gateway/gateway.ts";
import { requireApproval, type ProposedAction } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput, stringsIn } from "../guard/filter.ts";
import { createToolRegistry, privilegedNames } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { publish, resetEvents, stopRequested } from "../runtime/events.ts";
import { currentSpan, dbSpanSink, newTraceId, span, withTrace, type ActiveSpan } from "../trace/trace.ts";
import { Budget } from "./budget.ts";
import { stepsOf, type AppDefinition } from "./define-app.ts";
import { runGenerateEvaluate } from "./generate-evaluate.ts";
import { runPipeline } from "./pipeline.ts";
import { runPlannerExecutor } from "./planner-executor.ts";
import { runRetrievalAnswer } from "./retrieval.ts";
import { runToolLoop, type LoopSave } from "./tool-loop.ts";
import type { StepRunner } from "./runtime.ts";
import { initialState, parseState, serializeState, toJsonOutput, type TaskState } from "./task-state.ts";
import type { Pattern, RunContext, Step } from "./types.ts";

export interface RunTaskOptions {
  input?: unknown;
  workspaceId?: string;
  /** Resume or replay this task; a new task gets a fresh ID when omitted. */
  taskId?: string;
  /** The person or caller this task acts for, for the audit log; defaults to `workspace:<id>` (SEC-03). */
  actingFor?: string;
  db: Pick<DbHandle, "execute">;
  gateway: Gateway;
  now?: () => number;
  redactor?: Redactor;
}

/** `waiting` is not terminal: run the task again once its approval is decided (D-85). `undone` is a completed task whose actions were undone (D-118). */
export type TaskStatus = "completed" | "failed" | "stopped" | "waiting" | "undone";

export interface Refusal {
  kind: "rejected" | "forbidden" | "prohibited_content" | "model_refused";
  action?: string;
  approvalId?: string;
  categories?: string[];
}

export interface TaskResult<O = unknown> {
  taskId: string;
  traceId: string;
  status: TaskStatus;
  output?: O;
  stop?: { kind: string; scope: string; limit: number; used: number };
  error?: { class: string; message: string };
  refusal?: Refusal;
  approval?: { id: string };
  steps: number;
  spendMicros: number;
}

interface TaskRow {
  status: string;
  trace_id: string;
  workspace_id: string;
  input: unknown;
  state: unknown;
  result: unknown;
}

const TERMINAL = new Set(["completed", "failed", "stopped", "undone"]);

async function loadRow(db: RunTaskOptions["db"], id: string): Promise<TaskRow | undefined> {
  const rows = await db.execute(sql`select status, trace_id, workspace_id, input, state, result from bones.tasks where id = ${id}`);
  return rows[0] as TaskRow | undefined;
}

/** The action as the gate sees it: never more reversible or less external than the step declares. */
async function proposalFor(step: Step<unknown, unknown>, input: unknown, ctx: RunContext): Promise<ProposedAction> {
  const proposed = step.propose ? await step.propose(input, ctx) : { name: step.name, summary: `run ${step.name}`, reversible: step.reversible === true };
  return { ...proposed, reversible: step.reversible === true && proposed.reversible, external: step.external === true || proposed.external === true };
}

/** Create a task without running it: a `queued` row a worker's `run` job picks up (D-116). */
export async function createTask(
  app: AppDefinition<Pattern>,
  opts: { db: Pick<DbHandle, "execute">; input?: unknown; workspaceId: string; actingFor?: string; taskId?: string },
): Promise<{ taskId: string; traceId: string }> {
  const taskId = opts.taskId ?? randomUUID();
  const traceId = newTraceId();
  const state = initialState(app.pattern.kind);
  if (opts.actingFor) state.actingFor = opts.actingFor;
  await opts.db.execute(sql`
    insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state)
    values (${taskId}, ${app.id}, ${opts.workspaceId}, ${app.policy.code}, ${traceId}, 'queued', ${JSON.stringify(toJsonOutput("input", opts.input ?? null))}::jsonb, ${serializeState(state)}::jsonb)`);
  return { taskId, traceId };
}

export async function runTask<O = unknown>(app: AppDefinition<Pattern>, opts: RunTaskOptions): Promise<TaskResult<O>> {
  const { db, gateway } = opts;
  const now = opts.now ?? Date.now;
  const redact = opts.redactor ?? createRedactor(process.env);
  const taskId = opts.taskId ?? randomUUID();
  const existing = opts.taskId ? await loadRow(db, opts.taskId) : undefined;
  if (existing && TERMINAL.has(existing.status)) return existing.result as TaskResult<O>; // Requirement 20.5
  let state: TaskState;
  let traceId: string;
  let workspaceId: string;
  let input: unknown;
  if (existing) {
    traceId = existing.trace_id;
    workspaceId = existing.workspace_id;
    input = existing.input;
    try {
      state = parseState(existing.state);
    } catch (err) {
      const result: TaskResult<O> = { taskId, traceId, status: "failed", error: { class: "TaskStateError", message: redact((err as Error).message) }, steps: 0, spendMicros: 0 };
      await db.execute(sql`update bones.tasks set status = 'failed', result = ${JSON.stringify(result)}::jsonb, error_class = 'TaskStateError', error_message = ${result.error!.message}, updated_at = now() where id = ${taskId}`);
      return result;
    }
    if (existing.status === "waiting" || existing.status === "queued") await db.execute(sql`update bones.tasks set status = 'running', updated_at = now() where id = ${taskId}`);
  } else {
    traceId = newTraceId();
    workspaceId = opts.workspaceId ?? "local";
    input = opts.input ?? null;
    state = initialState(app.pattern.kind);
    if (opts.actingFor) state.actingFor = opts.actingFor;
    await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state)
      values (${taskId}, ${app.id}, ${workspaceId}, ${app.policy.code}, ${traceId}, 'running', ${JSON.stringify(toJsonOutput("input", input))}::jsonb, ${serializeState(state)}::jsonb)`);
  }
  // Events from an earlier run of this task (before an approval wait) are not this run's stream.
  resetEvents(taskId);
  const actor = `agent:${app.id}`;
  const onBehalfOf = state.actingFor ?? opts.actingFor ?? `workspace:${workspaceId}`;
  // A stop asked for in this process is seen at once; one asked for elsewhere is read before each step.
  const stopAsked = async () => stopRequested(taskId) || (await db.execute(sql`select stop_requested from bones.tasks where id = ${taskId}`))[0]?.stop_requested === true;
  const limits = app.product.limits;
  const budget = new Budget(
    { steps: limits.max_steps, tokens: limits.max_tokens, activeMs: limits.max_seconds * 1000, spendMicros: capMicros(limits.max_spend_usd) },
    { now, used: state.budget },
  );
  const done = new Map(state.completed.map((c) => [c.step, c]));
  const appPrivileged = privilegedNames(app.tools);
  const isTainted = () => state.tainted === true;
  const save = async () => {
    state.budget = budget.snapshot();
    await db.execute(sql`update bones.tasks set state = ${serializeState(state)}::jsonb, updated_at = now() where id = ${taskId}`);
  };
  const writeAudit = (event: string, detail?: unknown) => audit(db, { actor, onBehalfOf, event, taskId, workspaceId, detail }, redact).then(() => undefined);

  const runStep: StepRunner = async (step, stepInput, o) => {
    const saved = done.get(o.key);
    if (saved) return saved.output as never; // replay a completed step on resume (Requirement 20.4)
    if (await stopAsked()) throw new StopRequested();
    const stepTools = [...app.tools, ...(o.tools ?? [])];
    const privileged = o.tools?.length ? privilegedNames(stepTools) : appPrivileged;
    // Each ctx.loop call in a step keeps its place under `<step key>/<n>` until the step completes (D-128).
    let loops = 0;
    const scoped = gateway.scope({
      appId: app.id,
      workspaceId,
      workspaceCapUsd: limits.max_workspace_spend_usd_per_day,
      ...(app.product.models ? { allow: app.product.models } : {}),
      routing: app.routing,
      stepName: step.name,
      budget,
      guard: { tainted: isTainted, privileged },
      // Streamed deltas go to the task's event channel for the SSE route (D-103).
      onDelta: (text) => publish(taskId, { type: "delta", step: step.name, text }),
      stopRequested: () => stopRequested(taskId),
      ...(o.exclude ? { exclude: o.exclude } : {}),
    });
    const ctx: RunContext = {
      taskId,
      traceId,
      workspaceId,
      policy: app.policy,
      budget: budget.view(),
      gateway: scoped,
      span,
      step: step.name,
      round: o.round,
      get tainted() {
        return isTainted();
      },
      taint(source: string) {
        state.tainted = true;
        state.taintSources = [...new Set([...(state.taintSources ?? []), source])];
        currentSpan()?.set({ [OSSUARY.guardTainted]: true, [OSSUARY.guardTaintSource]: source });
      },
      tools: undefined as never,
      approve: (action) => requireApproval({ db, policy: app.policy, taskId, workspaceId, stepKey: o.key, actor, onBehalfOf }, action),
      audit: writeAudit,
      loop: (req) => {
        const loopKey = `${o.key}/${loops++}`;
        return runToolLoop(
          {
            gateway: scoped,
            tools: ctx.tools,
            approve: ctx.approve,
            taint: ctx.taint,
            startTurn: () => budget.startStep(),
            stepsLeft: () => budget.view().remaining().steps,
            checkpoint: {
              load: () => state.loops?.[loopKey] as LoopSave | undefined,
              save: async (loop) => {
                state.loops = { ...state.loops, [loopKey]: loop as never };
                await save();
              },
            },
            // An action a tool took is audited and kept for undo, like an action step (SEC-03, D-132).
            onAction: async (a) => {
              state.actions = [...(state.actions ?? []), { key: o.key, tool: a.tool, callId: a.callId, input: toJsonOutput(a.tool, a.input), reversible: a.reversible }];
              await writeAudit("action.run", { step: step.name, key: o.key, tool: a.tool, callId: a.callId });
              await save();
            },
          },
          req,
        );
      },
    };
    ctx.tools = createToolRegistry(stepTools, isTainted, () => ctx);
    if (step.kind === "action") {
      // The gate comes first: nothing of the action runs before its outcome is known (HAR-08).
      const action = await proposalFor(step as Step<unknown, unknown>, stepInput, ctx);
      const outcome = await span(`approval ${step.name}`, { [OSSUARY.step]: step.name, [OSSUARY.taskId]: taskId }, async (s) => {
        const out = await ctx.approve(action);
        s.set({ [OSSUARY.approvalStatus]: out.status });
        return out;
      });
      if (outcome.status === "pending") throw new ApprovalPending(outcome.approvalId, action.name);
      if (outcome.status === "rejected" || outcome.status === "forbidden") throw new ActionRefused(action.name, outcome.status, outcome.approvalId);
    }
    budget.startStep();
    publish(taskId, { type: "step", step: step.name, round: o.round });
    const output = await span(`step ${step.name}`, { [OSSUARY.step]: step.name, [OSSUARY.taskId]: taskId }, async () => {
      const result = await step.run(stepInput, ctx);
      budget.check();
      return result;
    });
    if (step.kind === "action") await writeAudit("action.run", { step: step.name, key: o.key });
    const entry = { step: o.key, output: toJsonOutput(step.name, output), served: [...scoped.served] };
    state.completed.push(entry);
    // The step's output is saved, so its loops' saved places are no longer needed.
    if (state.loops) {
      const rest = Object.entries(state.loops).filter(([k]) => !k.startsWith(`${o.key}/`));
      if (rest.length) state.loops = Object.fromEntries(rest);
      else delete state.loops;
    }
    state.round = Math.max(state.round, o.round);
    done.set(o.key, entry);
    await save();
    return output;
  };

  const finish = async (result: TaskResult<O>, root: ActiveSpan) => {
    state.budget = budget.snapshot();
    result.steps = state.budget.steps;
    result.spendMicros = state.budget.spendMicros;
    root.set({ "ossuary.task.status": result.status, ...(state.tainted ? { [OSSUARY.guardTainted]: true } : {}) });
    await db.execute(sql`
      update bones.tasks set status = ${result.status}, state = ${serializeState(state)}::jsonb, result = ${JSON.stringify(result)}::jsonb,
        stop_kind = ${result.stop?.kind ?? result.refusal?.kind ?? null}, error_class = ${result.error?.class ?? null}, error_message = ${result.error?.message ?? null}, updated_at = now()
      where id = ${taskId}`);
    publish(taskId, { type: "done", status: result.status });
    return result;
  };

  return withTrace({ sink: dbSpanSink(db), appId: app.id, taskId, traceId, now, redactor: redact }, async (root) => {
    const base = { taskId, traceId, steps: 0, spendMicros: 0 };
    try {
      const servedBy = (key: string) => done.get(key)?.served ?? [];
      const pattern = app.pattern;
      let output: unknown;
      switch (pattern.kind) {
        case "pipeline":
          output = await runPipeline(pattern, input, runStep, { servedBy, isJudge: (n) => { const e = app.routing.steps[n]; return e !== undefined && "role" in e && e.role === "judge"; } });
          break;
        case "generate-evaluate":
          output = await runGenerateEvaluate(pattern as never, input, runStep, servedBy);
          break;
        case "planner-executor":
          output = await runPlannerExecutor(pattern as never, input, runStep, servedBy);
          break;
        case "retrieval-answer":
          output = await runRetrievalAnswer(pattern as never, input, runStep, { db, appId: app.id, workspaceId });
          break;
        case "realtime-split":
          throw new TaskStateError("(session)", "is a realtime-split session; drive it with runTurn, one voice turn at a time (D-112)");
      }
      // The output filter: nothing on the prohibited-content list leaves a task (SEC-08, D-86).
      const matches = stringsIn(output).flatMap((text) => filterOutput(text, app.filterTerms).matches);
      if (matches.length > 0) {
        const categories = [...new Set(matches.map((m) => m.category))];
        root.set({ [OSSUARY.guardFiltered]: true, [OSSUARY.refusal]: "prohibited_content" });
        await writeAudit("guard.filtered", { categories });
        return await finish({ ...base, status: "stopped", refusal: { kind: "prohibited_content", categories } }, root);
      }
      return await finish({ ...base, status: "completed", output: output as O }, root);
    } catch (err) {
      if (err instanceof ApprovalPending) return finish({ ...base, status: "waiting", approval: { id: err.approvalId } }, root);
      if (err instanceof ActionRefused) {
        root.set({ [OSSUARY.refusal]: err.outcome });
        return finish({ ...base, status: "stopped", refusal: { kind: err.outcome, action: err.action, approvalId: err.approvalId } }, root);
      }
      if (err instanceof Refused) {
        // The model declined (D-101): stopped, never completed, and never sent to another vendor.
        root.set({ [OSSUARY.refusal]: "model_refused" });
        return finish({ ...base, status: "stopped", refusal: { kind: "model_refused", ...(err.category ? { categories: [err.category] } : {}) } }, root);
      }
      if (err instanceof BudgetExceeded) {
        root.set({ [OSSUARY.budgetStopKind]: err.kind, [OSSUARY.budgetLimit]: err.limit, [OSSUARY.budgetUsed]: err.used });
        return finish({ ...base, status: "stopped", stop: { kind: err.kind, scope: err.scope, limit: err.limit, used: err.used } }, root);
      }
      const name = err instanceof Error ? err.name : "Error";
      const message = redact(err instanceof Error ? err.message : String(err));
      root.fail(err instanceof TaskStateError ? err : new Error(message));
      return finish({ ...base, status: "failed", error: { class: name, message } }, root);
    }
  });
}

/** The step a saved state key names: `<i>:<name>` in a pipeline, `<name>#<round>` elsewhere. */
function stepForKey(pattern: Pattern, key: string): Step<never, unknown> | undefined {
  if (pattern.kind === "pipeline") return pattern.steps[Number(/^(\d+):/.exec(key)?.[1] ?? -1)];
  const name = key.replace(/#\d+$/, "");
  return stepsOf(pattern).find((s) => s.name === name);
}

/** True when a completed task took at least one action and every action it took can be undone. */
export function undoable(app: AppDefinition<Pattern>, rawState: unknown): boolean {
  try {
    const state = parseState(rawState);
    let actions = 0;
    for (const a of state.actions ?? []) {
      if (!a.reversible || !app.tools.find((t) => t.name === a.tool)?.action?.undo) return false;
      actions += 1;
    }
    for (const entry of state.completed) {
      const step = stepForKey(app.pattern, entry.step);
      if (step?.kind !== "action") continue;
      if (step.reversible !== true || !step.undo) return false;
      actions += 1;
    }
    return actions > 0;
  } catch {
    return false;
  }
}

export type UndoResult = { ok: true; undone: number } | { ok: false; reason: "not_found" | "not_completed" | "not_undoable" };

/**
 * Undo a completed task (UX-05, D-118): every reversible action that ran, step or tool, newest first,
 * each audited as `action.undone`, and the task set to `undone`. Nothing changes when the task isn't
 * completed, took no action, or took one that can't be undone. An undo must be safe to run twice,
 * because a failure part-way leaves the task `completed` for another try.
 */
export async function undoTask(
  app: AppDefinition<Pattern>,
  opts: { db: Pick<DbHandle, "execute">; gateway: Gateway; taskId: string; workspaceId: string; now?: () => number; redactor?: Redactor },
): Promise<UndoResult> {
  const { db, taskId, workspaceId } = opts;
  const redact = opts.redactor ?? createRedactor(process.env);
  const row = (await db.execute(sql`select status, trace_id, state, result from bones.tasks where id = ${taskId} and app_id = ${app.id} and workspace_id = ${workspaceId}`))[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "completed") return { ok: false, reason: "not_completed" };
  const state = parseState(row.state);
  const tools = new Map(app.tools.map((t) => [t.name, t]));
  const todo: { name: string; key: string; run: (ctx: RunContext) => Promise<void> }[] = [];
  for (const entry of state.completed) {
    for (const a of (state.actions ?? []).filter((x) => x.key === entry.step)) {
      const undo = tools.get(a.tool)?.action?.undo;
      if (!a.reversible || !undo) return { ok: false, reason: "not_undoable" };
      todo.push({ name: a.tool, key: entry.step, run: (ctx) => undo(a.input as never, ctx) });
    }
    const step = stepForKey(app.pattern, entry.step);
    if (step?.kind !== "action") continue;
    const undo = step.undo;
    if (step.reversible !== true || !undo) return { ok: false, reason: "not_undoable" };
    todo.push({ name: step.name, key: entry.step, run: (ctx) => undo.call(step, entry.output, ctx) });
  }
  if (todo.length === 0) return { ok: false, reason: "not_undoable" };

  const limits = app.product.limits;
  const actor = `agent:${app.id}`;
  const onBehalfOf = state.actingFor ?? `workspace:${workspaceId}`;
  const traceId = String(row.trace_id);
  const writeAudit = (event: string, detail?: unknown) => audit(db, { actor, onBehalfOf, event, taskId, workspaceId, detail }, redact).then(() => undefined);
  const refuse = () => Promise.reject(new GuardError("an undo takes no new action and calls no tool loop"));
  await withTrace({ sink: dbSpanSink(db), appId: app.id, taskId, traceId, ...(opts.now ? { now: opts.now } : {}), redactor: redact }, async () => {
    for (const item of todo.reverse()) {
      const budget = new Budget({ steps: limits.max_steps, tokens: limits.max_tokens, activeMs: limits.max_seconds * 1000, spendMicros: capMicros(limits.max_spend_usd) }, opts.now ? { now: opts.now } : {});
      const ctx: RunContext = {
        taskId,
        traceId,
        workspaceId,
        policy: app.policy,
        budget: budget.view(),
        gateway: opts.gateway.scope({ appId: app.id, workspaceId, workspaceCapUsd: limits.max_workspace_spend_usd_per_day, ...(app.product.models ? { allow: app.product.models } : {}), routing: app.routing, stepName: item.name, budget }),
        span,
        step: item.name,
        round: 0,
        tainted: state.tainted === true,
        taint: () => undefined,
        tools: createToolRegistry([], () => true, () => ctx),
        approve: refuse,
        audit: writeAudit,
        loop: refuse,
      };
      await span(`undo ${item.name}`, { [OSSUARY.step]: item.name, [OSSUARY.taskId]: taskId }, () => item.run(ctx));
      await writeAudit("action.undone", { step: item.name, key: item.key });
    }
  });
  const result = { ...(row.result as Record<string, unknown>), status: "undone" };
  await db.execute(sql`update bones.tasks set status = 'undone', result = ${JSON.stringify(result)}::jsonb, updated_at = now() where id = ${taskId} and status = 'completed'`);
  return { ok: true, undone: todo.length };
}
