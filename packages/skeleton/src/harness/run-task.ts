// runTask: run one task through its pattern under the budget, with one trace and the state saved
// after every step, so a run survives a restart (HAR-03, HAR-05, Requirements 17, 18, 20). The guard
// is wired in here: taint, tools, the approval gate, audit events and the output filter (02, Req 2 to 7).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { ActionRefused, ApprovalPending, BudgetExceeded, Refused, TaskStateError } from "../errors.ts";
import type { Gateway } from "../gateway/gateway.ts";
import { requireApproval, type ProposedAction } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput, stringsIn } from "../guard/filter.ts";
import { createToolRegistry, privilegedNames } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { publish } from "../runtime/events.ts";
import { currentSpan, dbSpanSink, newTraceId, span, withTrace, type ActiveSpan } from "../trace/trace.ts";
import { Budget } from "./budget.ts";
import type { AppDefinition } from "./define-app.ts";
import { runGenerateEvaluate } from "./generate-evaluate.ts";
import { runPipeline } from "./pipeline.ts";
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

/** `waiting` is not terminal: run the task again once its approval is decided (D-85). */
export type TaskStatus = "completed" | "failed" | "stopped" | "waiting";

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

const TERMINAL = new Set(["completed", "failed", "stopped"]);

async function loadRow(db: RunTaskOptions["db"], id: string): Promise<TaskRow | undefined> {
  const rows = await db.execute(sql`select status, trace_id, workspace_id, input, state, result from bones.tasks where id = ${id}`);
  return rows[0] as TaskRow | undefined;
}

/** The action as the gate sees it: never more reversible or less external than the step declares. */
async function proposalFor(step: Step<unknown, unknown>, input: unknown, ctx: RunContext): Promise<ProposedAction> {
  const proposed = step.propose ? await step.propose(input, ctx) : { name: step.name, summary: `run ${step.name}`, reversible: step.reversible === true };
  return { ...proposed, reversible: step.reversible === true && proposed.reversible, external: step.external === true || proposed.external === true };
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
    if (existing.status === "waiting") await db.execute(sql`update bones.tasks set status = 'running', updated_at = now() where id = ${taskId}`);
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
  const actor = `agent:${app.id}`;
  const onBehalfOf = state.actingFor ?? opts.actingFor ?? `workspace:${workspaceId}`;
  const limits = app.product.limits;
  const budget = new Budget(
    { steps: limits.max_steps, tokens: limits.max_tokens, activeMs: limits.max_seconds * 1000, spendMicros: capMicros(limits.max_spend_usd) },
    { now, used: state.budget },
  );
  const done = new Map(state.completed.map((c) => [c.step, c]));
  const privileged = privilegedNames(app.tools);
  const isTainted = () => state.tainted === true;
  const save = async () => {
    state.budget = budget.snapshot();
    await db.execute(sql`update bones.tasks set state = ${serializeState(state)}::jsonb, updated_at = now() where id = ${taskId}`);
  };
  const writeAudit = (event: string, detail?: unknown) => audit(db, { actor, onBehalfOf, event, taskId, workspaceId, detail }, redact).then(() => undefined);

  const runStep: StepRunner = async (step, stepInput, o) => {
    const saved = done.get(o.key);
    if (saved) return saved.output as never; // replay a completed step on resume (Requirement 20.4)
    const scoped = gateway.scope({
      appId: app.id,
      workspaceId,
      workspaceCapUsd: limits.max_workspace_spend_usd_per_day,
      routing: app.routing,
      stepName: step.name,
      budget,
      guard: { tainted: isTainted, privileged },
      // Streamed deltas go to the task's event channel for the SSE route (D-103).
      onDelta: (text) => publish(taskId, { type: "delta", step: step.name, text }),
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
    };
    ctx.tools = createToolRegistry(app.tools, isTainted, () => ctx);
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
      const output =
        app.pattern.kind === "pipeline"
          ? await runPipeline(app.pattern, input, runStep)
          : await runGenerateEvaluate(app.pattern as never, input, runStep, (key) => done.get(key)?.served ?? []);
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
