// realtimeSplit (CNV, HAR-09, 03 Requirement 11, D-112): a voice session is one task. Each turn
// streams `respond` on the small tier using the next move saved by the last `plan`, then queues a
// `plan` job on the mid tier, which saves the next move. The person never waits on `plan`.
// The reply is released a sentence at a time, after the output filter has seen it, because speech
// can't be withheld once it is spoken (SEC-08, D-134).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { GuardError, ManifestError, StopRequested, TaskStateError } from "../errors.ts";
import type { ChargeBudget, Gateway } from "../gateway/gateway.ts";
import type { Message } from "../gateway/types.ts";
import { requireApproval } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput } from "../guard/filter.ts";
import { createToolRegistry } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { stopRequested } from "../runtime/events.ts";
import { enqueue } from "../runtime/jobs.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { dbSpanSink, newTraceId, span, withTrace } from "../trace/trace.ts";
import { Budget, type BudgetView } from "./budget.ts";
import type { AppDefinition } from "./define-app.ts";
import { initialState, parseState, serializeState, toJsonOutput, type TaskState } from "./task-state.ts";
import { runToolLoop } from "./tool-loop.ts";
import type { Pattern, RealtimeSplitPattern, RunContext, Step, TurnInput } from "./types.ts";

type Db = Pick<DbHandle, "execute">;
type Turn = { role: "user" | "assistant"; content: string };

/** A session's row status: open, never queued or running, so the sweep doesn't try to run it as a task. */
export const SESSION_STATUS = "open";

export function realtimeSplit(opts: {
  respond: Step<TurnInput, string>;
  plan: Step<TurnInput & { reply: string }, unknown>;
  evaluate?: Step<never, unknown>;
  task?: Step<never, unknown>;
  screen?: (sentence: string) => boolean;
}): RealtimeSplitPattern {
  for (const [name, step] of [["respond", opts.respond], ["plan", opts.plan], ...(opts.evaluate ? [["evaluate", opts.evaluate] as const] : [])] as const) {
    if (step.kind !== "model") throw new ManifestError("realtimeSplit", [{ path: name, message: `the ${name} step must be a model step (HAR-09)` }]);
  }
  // The task step reads a finished record; it never acts (D-167).
  if (opts.task && opts.task.kind === "action") throw new ManifestError("realtimeSplit", [{ path: "task", message: "the task step must be a model or code step, never an action (D-167)" }]);
  return {
    kind: "realtime-split",
    respond: opts.respond,
    plan: opts.plan,
    ...(opts.evaluate ? { evaluate: opts.evaluate } : {}),
    ...(opts.task ? { task: opts.task } : {}),
    ...(opts.screen ? { screen: opts.screen } : {}),
  };
}

export interface SessionOptions {
  db: Db;
  gateway: Gateway;
  /** The session's task ID; a new session gets one when omitted. */
  taskId?: string;
  /** Used only when the session is created here. */
  workspaceId?: string;
  now?: () => number;
  redactor?: Redactor;
}

interface Session {
  taskId: string;
  traceId: string;
  workspaceId: string;
  state: TaskState;
  /** A person asked the session to stop, or it already has (03 Requirement 13.4). */
  stopped?: boolean;
}

async function openSession(app: AppDefinition<Pattern>, o: SessionOptions, create: boolean): Promise<Session | undefined> {
  const taskId = o.taskId ?? randomUUID();
  const row = (await o.db.execute(sql`select status, trace_id, workspace_id, state, stop_requested from bones.tasks where id = ${taskId} and app_id = ${app.id}`))[0];
  if (row) {
    const state = parseState(row.state);
    if (state.pattern !== "realtime-split") throw new TaskStateError("(session)", "is not a realtime-split session");
    const stopped = row.stop_requested === true || row.status !== SESSION_STATUS || stopRequested(taskId);
    return { taskId, traceId: String(row.trace_id), workspaceId: String(row.workspace_id), state, stopped };
  }
  if (!create) return undefined;
  const state = initialState("realtime-split");
  // What the person says is untrusted content, so a session is tainted from its first turn (SEC-02).
  state.tainted = true;
  state.taintSources = ["speech"];
  const traceId = newTraceId();
  const workspaceId = o.workspaceId ?? `voice:${taskId}`;
  await o.db.execute(sql`
    insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state)
    values (${taskId}, ${app.id}, ${workspaceId}, ${app.policy.code}, ${traceId}, ${SESSION_STATUS}, 'null'::jsonb, ${serializeState(state)}::jsonb)`);
  return { taskId, traceId, workspaceId, state };
}

/** Create a session in a workspace before its first turn, so a browser can name it to the voice agent. */
export async function createSession(app: AppDefinition<Pattern>, o: SessionOptions & { workspaceId: string }): Promise<{ taskId: string }> {
  const s = await openSession(app, o, true);
  return { taskId: s!.taskId };
}

/** Change only the named parts of a session's state, so a turn and a plan job never overwrite each other. */
async function patch(db: Db, taskId: string, set: { move?: unknown; turn?: number; transcript?: Turn[] }, used: { steps: number; tokens: number; spendMicros: number }) {
  let state = sql`state`;
  for (const [key, value] of Object.entries(set)) if (value !== undefined) state = sql`jsonb_set(${state}, ${`{${key}}`}::text[], ${JSON.stringify(value)}::jsonb)`;
  for (const [key, add] of Object.entries(used)) {
    state = sql`jsonb_set(${state}, ${`{budget,${key}}`}::text[], to_jsonb(coalesce((state->'budget'->>${key}::text)::bigint, 0) + ${Math.round(add)}::bigint))`;
  }
  await db.execute(sql`update bones.tasks set state = ${state}, updated_at = now() where id = ${taskId}`);
}

/** A stopped session ends: its row leaves `open`, so no turn or plan runs on it again (03 Requirement 13.4). */
async function endSession(db: Db, taskId: string): Promise<void> {
  await db.execute(sql`update bones.tasks set status = 'stopped', updated_at = now() where id = ${taskId} and status = ${SESSION_STATUS}`);
}

/**
 * The tokens and spend of a session's steps running in this process. Every step of the session that runs at the
 * same time charges the one budget, read from the row when the first of them starts, so two turns at once can't
 * both spend the same headroom (D-135). Each step adds what it used to the row before it lets go, so the next
 * account, made when none is running, starts from a row that holds everything spent.
 */
const accounts = new Map<string, { ready: Promise<Budget>; live: number }>();

function joinAccount(app: AppDefinition<Pattern>, o: SessionOptions, taskId: string): { ready: Promise<Budget>; leave(): void } {
  let a = accounts.get(taskId);
  if (!a) {
    const limits = app.product.limits;
    const ready = o.db.execute(sql`select state->'budget' as budget from bones.tasks where id = ${taskId}`).then((rows) => {
      const b = (rows[0]?.budget ?? {}) as { tokens?: unknown; spendMicros?: unknown };
      return new Budget(
        { steps: Number.MAX_SAFE_INTEGER, tokens: limits.max_tokens, activeMs: Number.MAX_SAFE_INTEGER, spendMicros: capMicros(limits.max_spend_usd) },
        { ...(o.now ? { now: o.now } : {}), used: { steps: 0, tokens: Number(b.tokens ?? 0), activeMs: 0, spendMicros: Number(b.spendMicros ?? 0), overrun: false } },
      );
    });
    a = { ready, live: 0 };
    accounts.set(taskId, a);
  }
  const account = a;
  account.live += 1;
  let left = false;
  return {
    ready: account.ready,
    leave() {
      if (left) return;
      left = true;
      account.live -= 1;
      if (account.live === 0 && accounts.get(taskId) === account) accounts.delete(taskId);
    },
  };
}

/** One step of a session under its own budget: a turn's limits on steps and time, the session's on tokens and spend. */
async function runStep<I, O>(
  app: AppDefinition<Pattern>,
  o: SessionOptions,
  s: Session,
  step: Step<I, O>,
  input: I,
  hooks: { onDelta?: (text: string) => void; say?: (text: string) => void; withheld?: () => boolean; released?: () => string; exclude?: ReadonlySet<string> } = {},
) {
  const { onDelta } = hooks;
  const redact = o.redactor ?? createRedactor(process.env);
  const limits = app.product.limits;
  const account = joinAccount(app, o, s.taskId);
  let shared: Budget;
  try {
    shared = await account.ready;
  } catch (err) {
    account.leave();
    throw err;
  }
  // The turn's own steps and time; tokens and spend go to the session's shared account.
  const turnBudget = new Budget(
    { steps: limits.max_steps, tokens: Number.MAX_SAFE_INTEGER, activeMs: limits.max_seconds * 1000, spendMicros: Number.MAX_SAFE_INTEGER },
    o.now ? { now: o.now } : {},
  );
  const own = { tokens: 0, spendMicros: 0 };
  const budget: ChargeBudget = {
    reserve: (tokens, micros) => {
      turnBudget.check();
      return shared.reserve(tokens, micros);
    },
    settle: (r, tokens, micros) => {
      if (r.open) {
        own.tokens += tokens;
        own.spendMicros += micros;
      }
      return shared.settle(r, tokens, micros);
    },
    release: (r) => shared.release(r),
    remainingMs: () => turnBudget.remainingMs(),
    timeExceeded: () => turnBudget.timeExceeded(),
  };
  const caps = Object.freeze({ steps: turnBudget.caps.steps, tokens: shared.caps.tokens, activeMs: turnBudget.caps.activeMs, spendMicros: shared.caps.spendMicros });
  const usedNow = () => {
    const t = turnBudget.snapshot();
    const sh = shared.snapshot();
    return Object.freeze({ steps: t.steps, tokens: sh.tokens, activeMs: t.activeMs, spendMicros: sh.spendMicros, overrun: sh.overrun });
  };
  const view: BudgetView = Object.freeze({
    caps,
    used: usedNow,
    remaining: () => {
      const u = usedNow();
      return Object.freeze({ steps: caps.steps - u.steps, tokens: caps.tokens - u.tokens, activeMs: turnBudget.remainingMs(), spendMicros: caps.spendMicros - u.spendMicros });
    },
    check: () => turnBudget.check(),
  });
  const used = () => ({ steps: turnBudget.snapshot().steps, tokens: own.tokens, spendMicros: own.spendMicros });
  const actor = `agent:${app.id}`;
  const onBehalfOf = `workspace:${s.workspaceId}`;
  const scoped = o.gateway.scope({
    appId: app.id,
    workspaceId: s.workspaceId,
    workspaceCapUsd: limits.max_workspace_spend_usd_per_day,
    ...(app.product.models ? { allow: app.product.models } : {}),
    routing: app.routing,
    stepName: step.name,
    budget,
    guard: { tainted: () => true, privileged: new Set(app.tools.filter((t) => t.privileged).map((t) => t.name)) },
    ...(onDelta ? { onDelta } : {}),
    ...(hooks.exclude ? { exclude: hooks.exclude } : {}),
    stopRequested: () => stopRequested(s.taskId),
  });
  const ctx: RunContext = {
    taskId: s.taskId,
    traceId: s.traceId,
    workspaceId: s.workspaceId,
    policy: app.policy,
    budget: view,
    gateway: scoped,
    span,
    step: step.name,
    round: (s.state.turn ?? 0) + 1,
    tainted: true,
    taint: () => undefined,
    ...(hooks.say ? { say: hooks.say } : {}),
    ...(hooks.withheld ? { withheld: hooks.withheld } : {}),
    ...(hooks.released ? { released: hooks.released } : {}),
    tools: createToolRegistry(app.tools, () => true, () => ctx),
    approve: (action) => requireApproval({ db: o.db, policy: app.policy, taskId: s.taskId, workspaceId: s.workspaceId, stepKey: `${step.name}#${ctx.round}`, actor, onBehalfOf }, action),
    audit: (event, detail) => audit(o.db, { actor, onBehalfOf, event, taskId: s.taskId, workspaceId: s.workspaceId, detail }, redact).then(() => undefined),
    loop: (req) => runToolLoop({ gateway: scoped, tools: ctx.tools, taint: ctx.taint, startTurn: () => turnBudget.startStep(), stepsLeft: () => turnBudget.view().remaining().steps }, req),
  };
  let output: O;
  try {
    output = await withTrace({ sink: dbSpanSink(o.db), appId: app.id, taskId: s.taskId, traceId: s.traceId, ...(o.now ? { now: o.now } : {}), redactor: redact }, () =>
      span(`step ${step.name}`, { [OSSUARY.step]: step.name, [OSSUARY.taskId]: s.taskId }, async () => {
        turnBudget.startStep();
        return step.run(input, ctx);
      }),
    );
  } catch (err) {
    // What a failed step spent still counts against the session.
    try {
      await patch(o.db, s.taskId, {}, used());
    } finally {
      account.leave();
    }
    throw err;
  }
  /** The caller adds `used` to the row, then lets go of the account. */
  return { output, ctx, served: [...scoped.served], used: used(), leave: () => account.leave() };
}

/** Where the first whole sentence of `text` ends, or -1. */
const sentenceEnd = (text: string) => {
  const m = /[.!?…]["')\]]?\s|\n/.exec(text);
  return m ? m.index + m[0].length : -1;
};

/**
 * Run one turn: streams the reply as text, a sentence at a time, and ends when the reply is complete.
 * The transcript is the whole conversation so far, ending with what the person just said.
 */
export async function* runTurn(app: AppDefinition<Pattern>, o: SessionOptions & { transcript: Message[] }): AsyncGenerator<string, { taskId: string; turn: number; reply: string; withheld: boolean; served: string[] }> {
  if (app.pattern.kind !== "realtime-split") throw new TaskStateError("(session)", `${app.id} is not a realtime-split app`);
  const pattern = app.pattern;
  const s = (await openSession(app, o, true))!;
  if (s.stopped) {
    await endSession(o.db, s.taskId);
    throw new StopRequested();
  }
  const turn = (s.state.turn ?? 0) + 1;
  const transcript: Turn[] = o.transcript.flatMap((m) => {
    const content = typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    return content ? [{ role: m.role, content }] : [];
  });
  const input: TurnInput = { transcript, move: s.state.move ?? null, turn };

  // Deltas wait here until a whole sentence has passed the output filter.
  const ready: string[] = [];
  let buffer = "";
  let spoken = "";
  let withheld = false;
  let wake: (() => void) | undefined;
  const screen = pattern.screen;
  const release = (chunk: string) => {
    if (withheld || !chunk) return;
    if (!filterOutput(spoken + chunk, app.filterTerms).ok || (screen && !screen(chunk))) {
      withheld = true;
      return;
    }
    spoken += chunk;
    ready.push(chunk);
  };
  // Fixed text from the step (code, not a model) goes through the output filter too, but one refused sentence of model text doesn't silence it.
  const say = (text: string) => {
    if (!text) return;
    if (buffer) {
      release(buffer);
      buffer = "";
    }
    if (!filterOutput(spoken + text, app.filterTerms).ok) return;
    spoken += text;
    ready.push(text);
    wake?.();
  };
  const onDelta = (text: string) => {
    buffer += text;
    for (let end = sentenceEnd(buffer); end >= 0; end = sentenceEnd(buffer)) {
      release(buffer.slice(0, end));
      buffer = buffer.slice(end);
    }
    wake?.();
  };

  let finished = false;
  let failure: unknown;
  const running = runStep(app, o, s, pattern.respond, input, { onDelta, say, withheld: () => withheld, released: () => spoken }).then(
    (r) => r,
    (err: unknown) => {
      failure = err ?? new GuardError("the respond step failed");
      return undefined;
    },
  );
  const done = running.then(() => {
    finished = true;
    wake?.();
  });
  // What the listener was given, which is what the transcript keeps if it goes away mid-reply.
  let heard = "";
  let recorded = false;
  /** Save the turn once, however it ended: what was said, the usage and the turn number, then queue the plan. */
  const record = async () => {
    if (recorded) return;
    recorded = true;
    const result = await running;
    if (!result) {
      if (failure instanceof StopRequested) await endSession(o.db, s.taskId);
      return;
    }
    try {
      await patch(o.db, s.taskId, { turn, transcript: [...transcript, { role: "assistant" as const, content: heard }] }, result.used);
    } finally {
      result.leave();
    }
    if (withheld) await result.ctx.audit("guard.filtered", { step: pattern.respond.name, turn });
    // The slow layer runs after the reply, as a tracked job (HAR-09).
    await enqueue(o.db, { appId: app.id, workspaceId: s.workspaceId, taskId: s.taskId, kind: "plan", payload: { turn } });
  };
  try {
    try {
      while (!finished || ready.length) {
        if (ready.length) {
          const piece = ready.shift()!;
          heard += piece;
          yield piece;
        } else await new Promise<void>((r) => (wake = r));
      }
    } finally {
      // A listener that goes away mid-reply doesn't leave the step running untracked.
      await done;
    }
    const result = await running;
    if (failure !== undefined || !result) throw failure;

    // A step that streamed nothing (it used call()) still has its reply spoken, through the same filter.
    if (!spoken && !buffer && !withheld) buffer = result.output;
    release(buffer);
    while (ready.length) {
      const piece = ready.shift()!;
      heard += piece;
      yield piece;
    }
    await record();
    return { taskId: s.taskId, turn, reply: spoken, withheld, served: result.served };
  } finally {
    // A listener that stopped the turn early (gen.return()) still has its spend, transcript and plan job recorded.
    await record();
  }
}

/** The `plan` job: work out the next move from the conversation so far and save it for the next turn. */
export async function runPlan(app: AppDefinition<Pattern>, o: SessionOptions & { taskId: string; turn?: number }): Promise<{ planned: boolean }> {
  if (app.pattern.kind !== "realtime-split") throw new TaskStateError("(session)", `${app.id} is not a realtime-split app`);
  const s = await openSession(app, o, false);
  if (!s || s.stopped) return { planned: false };
  const turn = s.state.turn ?? 0;
  const transcript = s.state.transcript ?? [];
  // A plan for a turn the conversation has already moved past would only be thrown away.
  if (turn === 0 || (o.turn !== undefined && o.turn < turn)) return { planned: false };
  const reply = transcript.at(-1)?.role === "assistant" ? transcript.at(-1)!.content : "";
  const r = await runStep(app, o, { ...s, state: { ...s.state, turn: turn - 1 } }, app.pattern.plan, { transcript, move: s.state.move ?? null, turn, reply });
  try {
    await patch(o.db, s.taskId, { move: toJsonOutput(app.pattern.plan.name, r.output) }, r.used);
  } finally {
    r.leave();
  }
  return { planned: true };
}

/**
 * Run the pattern's `evaluate` step on a session (a scorecard). `exclude` names the models that served the session's
 * turns, so the judge is a different model (HAR-02); with none left the gateway throws JudgeConflictError (D-148).
 */
export async function runEvaluate<I, O = unknown>(app: AppDefinition<Pattern>, o: SessionOptions & { taskId: string; input: I; exclude?: Iterable<string> }): Promise<{ output: O; served: string[] }> {
  if (app.pattern.kind !== "realtime-split" || !app.pattern.evaluate) throw new TaskStateError("(session)", `${app.id} has no evaluate step`);
  const s = await openSession(app, o, false);
  if (!s) throw new TaskStateError(o.taskId, "is not a session of this app");
  const r = await runStep(app, o, s, app.pattern.evaluate as Step<I, O>, o.input, { exclude: new Set(o.exclude ?? []) });
  try {
    await patch(o.db, s.taskId, {}, r.used);
  } finally {
    r.leave();
  }
  return { output: r.output, served: r.served };
}
