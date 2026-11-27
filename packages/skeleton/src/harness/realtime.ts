// realtimeSplit (CNV, HAR-09, 03 Requirement 11, D-112): a voice session is one task. Each turn
// streams `respond` on the small tier using the next move saved by the last `plan`, then queues a
// `plan` job on the mid tier, which saves the next move. The person never waits on `plan`.
// The reply is released a sentence at a time, after the output filter has seen it, because speech
// can't be withheld once it is spoken (SEC-08, D-134).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { GuardError, ManifestError, TaskStateError } from "../errors.ts";
import type { Gateway } from "../gateway/gateway.ts";
import type { Message } from "../gateway/types.ts";
import { requireApproval } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput } from "../guard/filter.ts";
import { createToolRegistry } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { enqueue } from "../runtime/jobs.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { dbSpanSink, newTraceId, span, withTrace } from "../trace/trace.ts";
import { Budget } from "./budget.ts";
import type { AppDefinition } from "./define-app.ts";
import { initialState, parseState, serializeState, toJsonOutput, type TaskState } from "./task-state.ts";
import { runToolLoop } from "./tool-loop.ts";
import type { Pattern, RealtimeSplitPattern, RunContext, Step, TurnInput } from "./types.ts";

type Db = Pick<DbHandle, "execute">;
type Turn = { role: "user" | "assistant"; content: string };

/** A session's row status: open, never queued or running, so the sweep doesn't try to run it as a task. */
export const SESSION_STATUS = "open";

export function realtimeSplit(opts: { respond: Step<TurnInput, string>; plan: Step<TurnInput & { reply: string }, unknown> }): RealtimeSplitPattern {
  for (const [name, step] of [["respond", opts.respond], ["plan", opts.plan]] as const) {
    if (step.kind !== "model") throw new ManifestError("realtimeSplit", [{ path: name, message: `the ${name} step must be a model step (HAR-09)` }]);
  }
  return { kind: "realtime-split", respond: opts.respond, plan: opts.plan };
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
}

async function openSession(app: AppDefinition<Pattern>, o: SessionOptions, create: boolean): Promise<Session | undefined> {
  const taskId = o.taskId ?? randomUUID();
  const row = (await o.db.execute(sql`select status, trace_id, workspace_id, state from bones.tasks where id = ${taskId} and app_id = ${app.id}`))[0];
  if (row) {
    const state = parseState(row.state);
    if (state.pattern !== "realtime-split") throw new TaskStateError("(session)", "is not a realtime-split session");
    return { taskId, traceId: String(row.trace_id), workspaceId: String(row.workspace_id), state };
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

/** One step of a session under its own budget: a turn's limits on steps and time, the session's on tokens and spend. */
async function runStep<I, O>(app: AppDefinition<Pattern>, o: SessionOptions, s: Session, step: Step<I, O>, input: I, onDelta?: (text: string) => void) {
  const redact = o.redactor ?? createRedactor(process.env);
  const limits = app.product.limits;
  const budget = new Budget(
    { steps: limits.max_steps, tokens: limits.max_tokens, activeMs: limits.max_seconds * 1000, spendMicros: capMicros(limits.max_spend_usd) },
    { ...(o.now ? { now: o.now } : {}), used: { steps: 0, tokens: s.state.budget.tokens, activeMs: 0, spendMicros: s.state.budget.spendMicros, overrun: false } },
  );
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
  });
  const ctx: RunContext = {
    taskId: s.taskId,
    traceId: s.traceId,
    workspaceId: s.workspaceId,
    policy: app.policy,
    budget: budget.view(),
    gateway: scoped,
    span,
    step: step.name,
    round: (s.state.turn ?? 0) + 1,
    tainted: true,
    taint: () => undefined,
    tools: createToolRegistry(app.tools, () => true, () => ctx),
    approve: (action) => requireApproval({ db: o.db, policy: app.policy, taskId: s.taskId, workspaceId: s.workspaceId, stepKey: `${step.name}#${ctx.round}`, actor, onBehalfOf }, action),
    audit: (event, detail) => audit(o.db, { actor, onBehalfOf, event, taskId: s.taskId, workspaceId: s.workspaceId, detail }, redact).then(() => undefined),
    loop: (req) => runToolLoop({ gateway: scoped, tools: ctx.tools, approve: ctx.approve, taint: ctx.taint, startTurn: () => budget.startStep(), stepsLeft: () => budget.view().remaining().steps }, req),
  };
  const before = { tokens: s.state.budget.tokens, spendMicros: s.state.budget.spendMicros };
  const output = await withTrace({ sink: dbSpanSink(o.db), appId: app.id, taskId: s.taskId, traceId: s.traceId, ...(o.now ? { now: o.now } : {}), redactor: redact }, () =>
    span(`step ${step.name}`, { [OSSUARY.step]: step.name, [OSSUARY.taskId]: s.taskId }, async () => {
      budget.startStep();
      return step.run(input, ctx);
    }),
  );
  const after = budget.snapshot();
  return { output, ctx, used: { steps: after.steps, tokens: after.tokens - before.tokens, spendMicros: after.spendMicros - before.spendMicros } };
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
export async function* runTurn(app: AppDefinition<Pattern>, o: SessionOptions & { transcript: Message[] }): AsyncGenerator<string, { taskId: string; turn: number; reply: string; withheld: boolean }> {
  if (app.pattern.kind !== "realtime-split") throw new TaskStateError("(session)", `${app.id} is not a realtime-split app`);
  const pattern = app.pattern;
  const s = (await openSession(app, o, true))!;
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
  const release = (chunk: string) => {
    if (withheld || !chunk) return;
    if (!filterOutput(spoken + chunk, app.filterTerms).ok) {
      withheld = true;
      return;
    }
    spoken += chunk;
    ready.push(chunk);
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
  const running = runStep(app, o, s, pattern.respond, input, onDelta).then(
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
  try {
    while (!finished || ready.length) {
      if (ready.length) yield ready.shift()!;
      else await new Promise<void>((r) => (wake = r));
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
  while (ready.length) yield ready.shift()!;

  const said = [...transcript, { role: "assistant" as const, content: spoken }];
  await patch(o.db, s.taskId, { turn, transcript: said }, result.used);
  if (withheld) await result.ctx.audit("guard.filtered", { step: pattern.respond.name, turn });
  // The slow layer runs after the reply, as a tracked job (HAR-09).
  await enqueue(o.db, { appId: app.id, workspaceId: s.workspaceId, taskId: s.taskId, kind: "plan", payload: { turn } });
  return { taskId: s.taskId, turn, reply: spoken, withheld };
}

/** The `plan` job: work out the next move from the conversation so far and save it for the next turn. */
export async function runPlan(app: AppDefinition<Pattern>, o: SessionOptions & { taskId: string; turn?: number }): Promise<{ planned: boolean }> {
  if (app.pattern.kind !== "realtime-split") throw new TaskStateError("(session)", `${app.id} is not a realtime-split app`);
  const s = await openSession(app, o, false);
  if (!s) return { planned: false };
  const turn = s.state.turn ?? 0;
  const transcript = s.state.transcript ?? [];
  // A plan for a turn the conversation has already moved past would only be thrown away.
  if (turn === 0 || (o.turn !== undefined && o.turn < turn)) return { planned: false };
  const reply = transcript.at(-1)?.role === "assistant" ? transcript.at(-1)!.content : "";
  const r = await runStep(app, o, { ...s, state: { ...s.state, turn: turn - 1 } }, app.pattern.plan, { transcript, move: s.state.move ?? null, turn, reply });
  await patch(o.db, s.taskId, { move: toJsonOutput(app.pattern.plan.name, r.output) }, r.used);
  return { planned: true };
}
