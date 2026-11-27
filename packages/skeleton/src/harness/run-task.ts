// runTask: run one task through its pattern under the budget, with one trace and the state saved
// after every step, so a run survives a restart (HAR-03, HAR-05, Requirements 17, 18, 20). The guard
// is wired in here: taint, tools, the approval gate, audit events and the output filter (02, Req 2 to 7).
// A runner claims the task first, so two runners never work on one task at once.
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { ActionRefused, ApprovalPending, BudgetExceeded, GuardError, OssuaryError, Refused, StopRequested, TaskStateError } from "../errors.ts";
import { stableStringify } from "../gateway/assemble.ts";
import type { Gateway } from "../gateway/gateway.ts";
import { approvalId, requireApproval, withdrawPending, type ProposedAction } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput, filterValue, OutputFiltered } from "../guard/filter.ts";
import { createToolRegistry, privilegedNames, type ToolAction } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { publish, resetEvents, stopRequested } from "../runtime/events.ts";
import { jobSignal } from "../runtime/jobs.ts";
import { currentSpan, dbSpanSink, newTraceId, span, withTrace, type ActiveSpan } from "../trace/trace.ts";
import { Budget } from "./budget.ts";
import { stepsOf, type AppDefinition } from "./define-app.ts";
import { runGenerateEvaluate } from "./generate-evaluate.ts";
import { runPipeline } from "./pipeline.ts";
import { runPlannerExecutor } from "./planner-executor.ts";
import { runRetrievalAnswer } from "./retrieval.ts";
import { runToolLoop, type LoopSave } from "./tool-loop.ts";
import { NO_ACTION, RunAborted, type StepRunner } from "./runtime.ts";
import { initialState, parseState, serializeState, toJsonOutput, type TaskState } from "./task-state.ts";
import type { Pattern, RunContext, Step } from "./types.ts";

type Db = Pick<DbHandle, "execute">;

export interface RunTaskOptions {
  input?: unknown;
  /** The task's workspace. A new task is made in it; an existing task is found only in it. */
  workspaceId?: string;
  /** Resume or replay this task; a new task gets a fresh ID when omitted. */
  taskId?: string;
  /** The person or caller this task acts for, for the audit log; defaults to `workspace:<id>` (SEC-03). */
  actingFor?: string;
  db: Db;
  gateway: Gateway;
  now?: () => number;
  redactor?: Redactor;
  /** Ends this run (not the task) when aborted; a run started by a job handler uses the job's signal by default. */
  signal?: AbortSignal;
}

/**
 * `waiting` is not terminal: run the task again once its approval is decided (D-85). `undone` is a completed task
 * whose actions were undone (D-118). `running`: another runner holds the task, so this call ran nothing.
 */
export type TaskStatus = "completed" | "failed" | "stopped" | "waiting" | "undone" | "running";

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
/** How long a runner's claim on a task lasts; it is renewed at a third of that while the run goes on. */
export const CLAIM_MS = 60_000;
/** How far past the task's time cap a step may run before the run is cut off (HAR-05, D-67). */
export const OVERRUN_GRACE_MS = 30_000;

const msInterval = (n: number) => sql`(${n}::double precision * interval '1 millisecond')`;
const inWorkspace = (ws: string | undefined) => (ws === undefined ? sql`` : sql`and workspace_id = ${ws}`);

/** A task of this app, and of this workspace when one is named: another app's task is not found (D-117). */
async function loadRow(db: Db, appId: string, id: string, ws?: string): Promise<TaskRow | undefined> {
  const rows = await db.execute(sql`select status, trace_id, workspace_id, input, state, result from bones.tasks where id = ${id} and app_id = ${appId} ${inWorkspace(ws)}`);
  return rows[0] as TaskRow | undefined;
}

/** Take a queued, running or waiting task for this runner, unless another runner's claim is still live. */
async function claim(db: Db, appId: string, id: string, runner: string, ws?: string): Promise<TaskRow | undefined> {
  const rows = await db.execute(sql`
    update bones.tasks set claimed_by = ${runner}, claim_until = now() + ${msInterval(CLAIM_MS)}, updated_at = now(),
      status = case when status in ('waiting', 'queued') then 'running' else status end
    where id = ${id} and app_id = ${appId} ${inWorkspace(ws)} and status in ('queued', 'running', 'waiting')
      and (claimed_by is null or claim_until is null or claim_until < now())
    returning status, trace_id, workspace_id, input, state, result`);
  return rows[0] as TaskRow | undefined;
}

/** What a caller gets when another runner holds the task: the counts so far, and nothing run. */
function busy<O>(taskId: string, row: TaskRow): TaskResult<O> {
  const used = (row.state as { budget?: { steps?: number; spendMicros?: number } } | null)?.budget;
  return { taskId, traceId: String(row.trace_id), status: "running", steps: Number(used?.steps ?? 0), spendMicros: Number(used?.spendMicros ?? 0) };
}

/** What a visitor may see of a failure: the skeleton's own typed errors say what went wrong; anything else is named only. */
function safeError(err: unknown, redact: Redactor): { class: string; message: string } {
  if (err instanceof OssuaryError) return { class: err.name, message: redact(err.message) };
  return { class: err instanceof Error ? err.name : "Error", message: "the task failed with an internal error" };
}

const hashOf = (value: unknown) => createHash("sha256").update(stableStringify(value ?? null)).digest("hex").slice(0, 16);

/** The action as the gate sees it: never more reversible or less external than the step declares. */
async function proposalFor(step: Step<unknown, unknown>, input: unknown, ctx: RunContext): Promise<ProposedAction> {
  const proposed = step.propose ? await step.propose(input, ctx) : { name: step.name, summary: `run ${step.name}`, reversible: step.reversible === true };
  const action = { ...proposed, reversible: step.reversible === true && proposed.reversible, external: step.external === true || proposed.external === true };
  // The approval covers this proposal only: approving one preview can't run a different action (D-126).
  const hash = hashOf({ name: action.name, summary: action.summary, reversible: action.reversible, external: action.external, preview: action.preview ?? null });
  return { ...action, instance: proposed.instance ? `${proposed.instance}:p${hash}` : `p${hash}` };
}

/** Where the first sentence or clause of `text` ends, or -1; a long run without one is cut at its last space. */
const releasePoint = (text: string) => {
  const m = /[.!?…;:,]["')\]]?\s|\n/.exec(text);
  if (m) return m.index + m[0].length;
  return text.length > 200 ? text.lastIndexOf(" ") + 1 || -1 : -1;
};

/**
 * Streamed text waits here until a sentence or clause is whole and everything released so far, plus it, has passed
 * the output filter; only then is it published (SEC-08, D-134). After a refusal nothing more is published.
 */
function streamGate(terms: readonly string[], out: (text: string) => void) {
  let buffer = "";
  let released = "";
  let blocked: string[] | undefined;
  const release = (chunk: string) => {
    if (blocked || !chunk) return;
    const matches = filterOutput(released + chunk, terms).matches;
    if (matches.length) {
      blocked = [...new Set(matches.map((m) => m.category))];
      buffer = "";
      return;
    }
    released += chunk;
    out(chunk);
  };
  return {
    push(text: string) {
      if (blocked) return;
      buffer += text;
      for (let end = releasePoint(buffer); end > 0; end = releasePoint(buffer)) {
        release(buffer.slice(0, end));
        buffer = buffer.slice(end);
      }
    },
    end() {
      release(buffer);
      buffer = "";
    },
    blocked: () => blocked,
  };
}

/** Throw OutputFiltered when a value about to be shown or saved matches the prohibited-content list. */
function assertClean(value: unknown, terms: readonly string[]): void {
  const matches = filterValue(value, terms);
  if (matches.length) throw new OutputFiltered([...new Set(matches.map((m) => m.category))]);
}

/** Create a task without running it: a `queued` row a worker's `run` job picks up (D-116). */
export async function createTask(
  app: AppDefinition<Pattern>,
  opts: { db: Db; input?: unknown; workspaceId: string; actingFor?: string; taskId?: string },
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
  // A realtime-split app is driven one turn at a time; only its optional task step runs as a task (D-112, D-167).
  if (app.pattern.kind === "realtime-split" && !app.pattern.task) throw new TaskStateError("(session)", "is a realtime-split session; drive it with runTurn, one voice turn at a time (D-112)");
  const now = opts.now ?? Date.now;
  const redact = opts.redactor ?? createRedactor(process.env);
  const taskId = opts.taskId ?? randomUUID();
  const runner = randomUUID();
  const row = opts.taskId ? await claim(db, app.id, taskId, runner, opts.workspaceId) : undefined;
  if (opts.taskId && !row) {
    const existing = await loadRow(db, app.id, taskId, opts.workspaceId);
    if (existing && TERMINAL.has(existing.status)) return existing.result as TaskResult<O>; // Requirement 20.5
    if (existing) return busy(taskId, existing); // another runner holds it: this call runs nothing
  }
  let state: TaskState;
  let traceId: string;
  let workspaceId: string;
  let input: unknown;
  if (row) {
    traceId = row.trace_id;
    workspaceId = row.workspace_id;
    input = row.input;
    try {
      state = parseState(row.state);
    } catch (err) {
      const result: TaskResult<O> = { taskId, traceId, status: "failed", error: safeError(err, redact), steps: 0, spendMicros: 0 };
      await db.execute(sql`
        update bones.tasks set status = 'failed', result = ${JSON.stringify(result)}::jsonb, error_class = ${result.error!.class}, error_message = ${result.error!.message},
          claimed_by = null, claim_until = null, updated_at = now()
        where id = ${taskId} and claimed_by = ${runner}`);
      return result;
    }
  } else {
    traceId = newTraceId();
    workspaceId = opts.workspaceId ?? "local";
    input = opts.input ?? null;
    state = initialState(app.pattern.kind);
    if (opts.actingFor) state.actingFor = opts.actingFor;
    const made = await db.execute(sql`
      insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state, claimed_by, claim_until)
      values (${taskId}, ${app.id}, ${workspaceId}, ${app.policy.code}, ${traceId}, 'running', ${JSON.stringify(toJsonOutput("input", input))}::jsonb, ${serializeState(state)}::jsonb,
              ${runner}, now() + ${msInterval(CLAIM_MS)})
      on conflict (id) do nothing returning id`);
    if (made.length === 0) {
      // Another runner made it first, or the ID is taken outside this app or workspace: never touched here.
      const existing = await loadRow(db, app.id, taskId, opts.workspaceId);
      if (existing && TERMINAL.has(existing.status)) return existing.result as TaskResult<O>;
      if (existing) return busy(taskId, existing);
      throw new TaskStateError("(start)", "names a task ID that is already in use");
    }
  }
  // Events from an earlier run of this task (before an approval wait) are not this run's stream.
  resetEvents(taskId);
  const actor = `agent:${app.id}`;
  const onBehalfOf = state.actingFor ?? opts.actingFor ?? `workspace:${workspaceId}`;
  // A stop asked for in this process is seen at once; one asked for elsewhere is read before each step.
  const stopAsked = async () =>
    stopRequested(taskId) || (await db.execute(sql`select stop_requested from bones.tasks where id = ${taskId} and app_id = ${app.id}`))[0]?.stop_requested === true;
  const limits = app.product.limits;
  const budget = new Budget(
    { steps: limits.max_steps, tokens: limits.max_tokens, activeMs: limits.max_seconds * 1000, spendMicros: capMicros(limits.max_spend_usd) },
    { now, used: state.budget },
  );

  // This run ends early when its claim is lost, its job stops, or a step runs on past the time cap (HAR-05).
  const ac = new AbortController();
  let aborted: BudgetExceeded | undefined;
  const abort = (why: BudgetExceeded) => {
    if (aborted) return;
    aborted = why;
    ac.abort(why);
  };
  const external = opts.signal ?? jobSignal();
  const onExternal = () => abort(new RunAborted("job"));
  if (external?.aborted) onExternal();
  else external?.addEventListener("abort", onExternal, { once: true });
  const renew = setInterval(() => {
    void db.execute(sql`update bones.tasks set claim_until = now() + ${msInterval(CLAIM_MS)} where id = ${taskId} and claimed_by = ${runner} returning id`).then(
      (rows) => {
        if (rows.length === 0) abort(new RunAborted("claim"));
      },
      () => undefined,
    );
  }, CLAIM_MS / 3);
  renew.unref?.();
  const deadline = setTimeout(() => abort(budget.timeExceeded()), budget.remainingMs() + OVERRUN_GRACE_MS);
  deadline.unref?.();
  /** Wait for `p`, unless the run is cut off first; a step left behind is no longer waited for. */
  const raced = <T>(p: Promise<T>): Promise<T> => {
    p.catch(() => undefined);
    if (aborted) return Promise.reject(aborted);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(aborted);
      ac.signal.addEventListener("abort", onAbort, { once: true });
      p.then(
        (v) => {
          ac.signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e: unknown) => {
          ac.signal.removeEventListener("abort", onAbort);
          reject(e);
        },
      );
    });
  };

  const done = new Map(state.completed.map((c) => [c.step, c]));
  const appPrivileged = privilegedNames(app.tools);
  const isTainted = () => state.tainted === true;
  // Every write is this runner's only while it holds the claim; a lost claim ends the run.
  const save = async () => {
    state.budget = budget.snapshot();
    const rows = await db.execute(sql`
      update bones.tasks set state = ${serializeState(state)}::jsonb, updated_at = now(), claim_until = now() + ${msInterval(CLAIM_MS)}
      where id = ${taskId} and claimed_by = ${runner} returning id`);
    if (rows.length === 0) {
      abort(new RunAborted("claim"));
      throw aborted!;
    }
  };
  const writeAudit = (event: string, detail?: unknown) => audit(db, { actor, onBehalfOf, event, taskId, workspaceId, detail }, redact).then(() => undefined);
  const gate = (stepKey: string) => (action: ProposedAction) => {
    // What a person is shown passes the output filter first (SEC-08).
    assertClean({ name: action.name, summary: action.summary, preview: action.preview ?? null }, app.filterTerms);
    return requireApproval({ db, policy: app.policy, taskId, workspaceId, stepKey, actor, onBehalfOf }, action);
  };

  const runStep: StepRunner = async (step, stepInput, o) => {
    const saved = done.get(o.key);
    if (saved) return saved.output as never; // replay a completed step on resume (Requirement 20.4)
    if (aborted) throw aborted;
    if (await stopAsked()) throw new StopRequested();
    const stepTools = [...app.tools, ...(o.tools ?? [])];
    const privileged = o.tools?.length ? privilegedNames(stepTools) : appPrivileged;
    const rerun = new Set((o.tools ?? []).map((t) => t.name));
    // Streamed deltas go to the task's event channel for the SSE route once they pass the filter (D-103).
    const stream = streamGate(app.filterTerms, (text) => publish(taskId, { type: "delta", step: step.name, text }));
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
      onDelta: (text) => stream.push(text),
      stopRequested: () => stopRequested(taskId) || ac.signal.aborted || stream.blocked() !== undefined,
      ...(o.exclude ? { exclude: o.exclude } : {}),
    });
    // An action a tool took is audited and kept for undo, like an action step (SEC-03, D-132).
    const onAction = async (a: ToolAction) => {
      state.actions = [...(state.actions ?? []), { key: o.key, tool: a.tool, callId: a.callId, input: toJsonOutput(a.tool, a.input), reversible: a.reversible }];
      await writeAudit("action.run", { step: step.name, key: o.key, tool: a.tool, callId: a.callId });
      await save();
    };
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
      approve: gate(o.key),
      audit: writeAudit,
      signal: ac.signal,
      loop: (req) => {
        const loopKey = `${o.key}/${loops++}`;
        return runToolLoop(
          {
            gateway: scoped,
            tools: ctx.tools,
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
            rerun: (name) => rerun.has(name),
          },
          req,
        );
      },
    };
    ctx.tools = createToolRegistry(stepTools, isTainted, () => ctx, { onAction });
    // An action step whose input calls for no action (monitor with nothing over its threshold) asks nobody.
    const noAction = step.kind === "action" && (step as { [NO_ACTION]?: (input: unknown) => boolean })[NO_ACTION]?.(stepInput) === true;
    if (step.kind === "action" && !noAction) {
      // The gate comes first: nothing of the action runs before its outcome is known (HAR-08).
      const action = await proposalFor(step as Step<unknown, unknown>, stepInput, ctx);
      // A proposal that changed since a person was asked replaces the old request, which is no longer listed.
      await db.execute(sql`
        update bones.approvals set status = 'rejected', decided_by = 'system', decided_at = now(), reason = 'the proposal changed'
        where task_id = ${taskId} and step = ${o.key} and action = ${action.name} and status = 'pending' and id <> ${approvalId({ taskId, stepKey: o.key }, action)}`);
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
    let output: Awaited<ReturnType<typeof step.run>>;
    try {
      output = await span(`step ${step.name}`, { [OSSUARY.step]: step.name, [OSSUARY.taskId]: taskId }, async () => {
        const result = await raced(step.run(stepInput, ctx));
        budget.check();
        return result;
      });
    } catch (err) {
      // A stream the filter refused ends the step however the step then failed.
      const refused = stream.blocked();
      if (refused && !aborted) throw new OutputFiltered(refused);
      throw err;
    }
    stream.end();
    const refused = stream.blocked();
    if (refused) throw new OutputFiltered(refused);
    // A step's output is saved, and may be shown, only once it has passed the filter too.
    assertClean(output, app.filterTerms);
    if (step.kind === "action" && !noAction) await writeAudit("action.run", { step: step.name, key: o.key });
    const entry = { step: o.key, output: toJsonOutput(step.name, output), served: [...scoped.served], ...(noAction ? { noAction: true } : {}) };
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

  /** Save the outcome and let the task go; a runner that lost its claim saves nothing. */
  const finish = async (result: TaskResult<O>, root: ActiveSpan): Promise<TaskResult<O>> => {
    state.budget = budget.snapshot();
    result.steps = state.budget.steps;
    result.spendMicros = state.budget.spendMicros;
    root.set({ "ossuary.task.status": result.status, ...(state.tainted ? { [OSSUARY.guardTainted]: true } : {}) });
    const rows = await db.execute(sql`
      update bones.tasks set status = ${result.status}, state = ${serializeState(state)}::jsonb, result = ${JSON.stringify(result)}::jsonb,
        stop_kind = ${result.stop?.kind ?? result.refusal?.kind ?? null}, error_class = ${result.error?.class ?? null}, error_message = ${result.error?.message ?? null},
        claimed_by = null, claim_until = null, updated_at = now()
      where id = ${taskId} and claimed_by = ${runner} returning id`);
    if (rows.length === 0) return { ...result, status: "running" };
    // A task that ended without its pending approvals closes them, so none is left listed (Requirement 13.4).
    if (result.status === "stopped" || result.status === "failed") await withdrawPending(db, { taskId, actor, onBehalfOf, reason: `the task ${result.status}` });
    publish(taskId, { type: "done", status: result.status });
    return result;
  };
  /** Let the task go without an outcome, for the next run to resume from its saved state. */
  const leave = async (): Promise<TaskResult<O>> => {
    await db.execute(sql`update bones.tasks set claimed_by = null, claim_until = null where id = ${taskId} and claimed_by = ${runner}`).catch(() => undefined);
    const used = budget.snapshot();
    return { taskId, traceId, status: "running", steps: used.steps, spendMicros: used.spendMicros };
  };

  try {
    return await withTrace({ sink: dbSpanSink(db), appId: app.id, taskId, traceId, now, redactor: redact }, async (root) => {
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
            // The pattern's task step (a transcript to grade, D-167) runs as a one-step pipeline: same budget, trace,
            // state and resume as any task, and never a turn.
            if (!pattern.task) throw new TaskStateError("(session)", "is a realtime-split session; drive it with runTurn, one voice turn at a time (D-112)");
            output = await runPipeline({ kind: "pipeline", steps: [pattern.task] }, input, runStep, { servedBy, isJudge: () => false });
            break;
        }
        // The output filter: nothing on the prohibited-content list leaves a task (SEC-08, D-86).
        assertClean(output, app.filterTerms);
        return await finish({ ...base, status: "completed", output: output as O }, root);
      } catch (caught) {
        // A run cut off ends as its cause says, whatever the step it interrupted threw on the way out.
        const err = aborted ?? caught;
        if (err instanceof RunAborted) return leave();
        if (err instanceof OutputFiltered) {
          root.set({ [OSSUARY.guardFiltered]: true, [OSSUARY.refusal]: "prohibited_content" });
          await writeAudit("guard.filtered", { categories: err.categories });
          return await finish({ ...base, status: "stopped", refusal: { kind: "prohibited_content", categories: err.categories } }, root);
        }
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
        // The trace keeps the redacted cause; the task result keeps only what a visitor may see.
        root.fail(err instanceof TaskStateError ? err : new Error(redact(err instanceof Error ? err.message : String(err))));
        return finish({ ...base, status: "failed", error: safeError(err, redact) }, root);
      }
    });
  } finally {
    clearInterval(renew);
    clearTimeout(deadline);
    external?.removeEventListener("abort", onExternal);
  }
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
      if (step?.kind !== "action" || entry.noAction) continue;
      if (step.reversible !== true || !step.undo) return false;
      actions += 1;
    }
    return actions > 0;
  } catch {
    return false;
  }
}

export type UndoResult = { ok: true; undone: number } | { ok: false; reason: "not_found" | "not_completed" | "not_undoable" | "nothing_left" };

/**
 * Undo a completed task (UX-05, D-118): every reversible action that ran, step or tool, newest first,
 * each audited as `action.undone`, and the task set to `undone`. Nothing changes when the task isn't
 * completed, took no action, or took one that can't be undone. An undo must be safe to run twice,
 * because a failure part-way leaves the task `completed` for another try.
 */
export async function undoTask(
  app: AppDefinition<Pattern>,
  opts: { db: Db; gateway: Gateway; taskId: string; workspaceId: string; now?: () => number; redactor?: Redactor },
): Promise<UndoResult> {
  const { db, taskId, workspaceId } = opts;
  const redact = opts.redactor ?? createRedactor(process.env);
  const row = (await db.execute(sql`select status, trace_id, state, result from bones.tasks where id = ${taskId} and app_id = ${app.id} and workspace_id = ${workspaceId}`))[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "completed") return { ok: false, reason: "not_completed" };
  const state = parseState(row.state);
  const tools = new Map(app.tools.map((t) => [t.name, t]));
  const todo: { name: string; key: string; run: (ctx: RunContext) => Promise<void | boolean> }[] = [];
  for (const entry of state.completed) {
    for (const a of (state.actions ?? []).filter((x) => x.key === entry.step)) {
      const undo = tools.get(a.tool)?.action?.undo;
      if (!a.reversible || !undo) return { ok: false, reason: "not_undoable" };
      // The recorded input is what the tool's run() received, after parsing, so undo acts on the same values.
      todo.push({ name: a.tool, key: entry.step, run: (ctx) => undo(a.input as never, ctx) });
    }
    const step = stepForKey(app.pattern, entry.step);
    if (step?.kind !== "action" || entry.noAction) continue;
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
  let undone = 0;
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
      const did = await span(`undo ${item.name}`, { [OSSUARY.step]: item.name, [OSSUARY.taskId]: taskId }, () => item.run(ctx));
      // An undo that found nothing left (a person changed it since) is audited, but doesn't count as undone.
      if (did === false) {
        await writeAudit("action.undo_skipped", { step: item.name, key: item.key, reason: "nothing left to undo" });
        continue;
      }
      undone++;
      await writeAudit("action.undone", { step: item.name, key: item.key });
    }
  });
  if (undone === 0) return { ok: false, reason: "nothing_left" };
  const result = { ...(row.result as Record<string, unknown>), status: "undone" };
  await db.execute(sql`update bones.tasks set status = 'undone', result = ${JSON.stringify(result)}::jsonb, updated_at = now() where id = ${taskId} and app_id = ${app.id} and status = 'completed'`);
  return { ok: true, undone };
}

/**
 * Delete a task of this app and workspace, with every row kept for it: approvals, jobs, spans, feedback and audit
 * events, in one statement. Eval results keep their scores but lose the link. False when there is no such task.
 * A run of it still in hand stops at its next save, because its claim is gone with the row (retention, D-117).
 */
export async function deleteTask(app: AppDefinition<Pattern>, o: { db: Db; taskId: string; workspaceId: string }): Promise<boolean> {
  const rows = await o.db.execute(sql`
    with t as (delete from bones.tasks where id = ${o.taskId} and app_id = ${app.id} and workspace_id = ${o.workspaceId} returning id, trace_id),
      a as (delete from bones.approvals where task_id in (select id from t)),
      j as (delete from bones.jobs where task_id in (select id from t)),
      s as (delete from bones.spans where task_id in (select id from t) or trace_id in (select trace_id from t)),
      f as (delete from bones.feedback where task_id in (select id from t)),
      e as (delete from bones.audit_events where task_id in (select id from t)),
      r as (update bones.eval_results set task_id = null where task_id in (select id from t))
    select count(*)::int as n from t`);
  const deleted = Number(rows[0]?.n ?? 0) > 0;
  if (deleted) resetEvents(o.taskId);
  return deleted;
}
