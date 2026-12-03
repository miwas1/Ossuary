// realtimeSplit (CNV, HAR-09, 03 Requirement 11, D-112): a voice session is one task. Each turn
// streams `respond` on the small tier using the next move saved by the last `plan`, then queues a
// `plan` job on the mid tier, which saves the next move. The person never waits on `plan`.
// The reply is released a sentence at a time, after the output filter has seen it, because speech
// can't be withheld once it is spoken (SEC-08, D-134).
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { GuardError, ManifestError, StopRequested, TaskStateError, TurnInProgress } from "../errors.ts";
import type { ChargeBudget, Gateway } from "../gateway/gateway.ts";
import type { Message } from "../gateway/types.ts";
import { requireApproval } from "../guard/approval.ts";
import { audit } from "../guard/audit.ts";
import { filterOutput } from "../guard/filter.ts";
import { createToolRegistry } from "../guard/tools.ts";
import { capMicros } from "../money.ts";
import { stopRequested } from "../runtime/events.ts";
import { notifyJobEnqueued } from "../runtime/jobs.ts";
import { OSSUARY } from "../trace/attributes.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";
import { dbSpanSink, newTraceId, span, withTrace } from "../trace/trace.ts";
import { Budget, type BudgetView } from "./budget.ts";
import type { AppDefinition } from "./define-app.ts";
import { initialState, parseState, serializeState, toJsonOutput, type TaskState, type TurnReceipt } from "./task-state.ts";
import { runToolLoop } from "./tool-loop.ts";
import type { Pattern, RealtimeSplitPattern, RunContext, Step, TranscriptMessage, TurnInput } from "./types.ts";

type Db = Pick<DbHandle, "execute">;
type SessionPatch = Partial<Pick<TaskState, "move" | "turn" | "transcript" | "transcriptRedacted" | "turnReceipts">>;
type TurnCommit = NonNullable<RunContext["onTurnCommit"]>;

/** A session's row status: open, never queued or running, so the sweep doesn't try to run it as a task. */
export const SESSION_STATUS = "open";

export function realtimeSplit(opts: {
  respond: Step<TurnInput, string>;
  plan: Step<TurnInput & { reply: string }, unknown>;
  evaluate?: Step<never, unknown>;
  task?: Step<never, unknown>;
  screen?: (sentence: string) => boolean;
  redactTranscript?: RealtimeSplitPattern["redactTranscript"];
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
    ...(opts.redactTranscript ? { redactTranscript: opts.redactTranscript } : {}),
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
  if (row) return sessionOf(taskId, row);
  if (!create) return undefined;
  const state = initialState("realtime-split");
  // What the person says is untrusted content, so a session is tainted from its first turn (SEC-02).
  state.tainted = true;
  state.taintSources = ["speech"];
  const traceId = newTraceId();
  const workspaceId = o.workspaceId ?? `voice:${taskId}`;
  const inserted = await o.db.execute(sql`
    insert into bones.tasks (id, app_id, workspace_id, code, trace_id, status, input, state)
    values (${taskId}, ${app.id}, ${workspaceId}, ${app.policy.code}, ${traceId}, ${SESSION_STATUS}, 'null'::jsonb, ${serializeState(state)}::jsonb)
    on conflict (id) do nothing returning id`);
  if (inserted.length > 0) return { taskId, traceId, workspaceId, state };
  return openSession(app, { ...o, taskId }, false);
}

function sessionOf(taskId: string, row: Record<string, unknown>): Session {
  const state = parseState(row.state);
  if (state.pattern !== "realtime-split") throw new TaskStateError("(session)", "is not a realtime-split session");
  const stopped = row.stop_requested === true || row.status !== SESSION_STATUS || stopRequested(taskId);
  return { taskId, traceId: String(row.trace_id), workspaceId: String(row.workspace_id), state, stopped };
}

/** Create a session in a workspace before its first turn, so a browser can name it to the voice agent. */
export async function createSession(app: AppDefinition<Pattern>, o: SessionOptions & { workspaceId: string }): Promise<{ taskId: string }> {
  const s = await openSession(app, o, true);
  if (!s) throw new TaskStateError("(session)", "could not be opened");
  return { taskId: s.taskId };
}

/** Change only the named parts of a session's state, so a turn and a plan job never overwrite each other. */
function sessionUpdate(set: SessionPatch, used: { steps: number; tokens: number; spendMicros: number }, forTurn?: number) {
  let state = sql`state`;
  for (const [key, value] of Object.entries(set)) {
    if (value === undefined) continue;
    const next = sql`jsonb_set(${state}, ${`{${key}}`}::text[], ${JSON.stringify(value)}::jsonb)`;
    state = key === "move" && forTurn !== undefined ? sql`case when state->>'turn' = ${String(forTurn)} then ${next} else ${state} end` : next;
  }
  for (const [key, add] of Object.entries(used)) {
    state = sql`jsonb_set(${state}, ${`{budget,${key}}`}::text[], to_jsonb(coalesce((state->'budget'->>${key}::text)::bigint, 0) + ${Math.round(add)}::bigint))`;
  }
  return state;
}

async function patch(db: Db, taskId: string, set: SessionPatch, used: { steps: number; tokens: number; spendMicros: number }, forTurn?: number) {
  await db.execute(sql`update bones.tasks set state = ${sessionUpdate(set, used, forTurn)}, updated_at = now() where id = ${taskId}`);
}

/** A stopped session ends: its row leaves `open`, so no turn or plan runs on it again (03 Requirement 13.4). */
async function endSession(db: Db, taskId: string): Promise<void> {
  await db.execute(sql`update bones.tasks set status = 'stopped', updated_at = now() where id = ${taskId} and status = ${SESSION_STATUS}`);
}

/**
 * The tokens and spend of a session's steps running in this process. Every step of the session that runs at the
 * same time charges the one budget, read from the row when the first of them starts (D-135).
 * Each step adds what it used to the row before it lets go, so the next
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
  hooks: { onDelta?: (text: string) => void; say?: (text: string) => void; withheld?: () => boolean; released?: () => string; onTurnCommit?: TurnCommit; exclude?: ReadonlySet<string> } = {},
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
    ...(hooks.onTurnCommit ? { onTurnCommit: hooks.onTurnCommit } : {}),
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

function redactMessage(pattern: RealtimeSplitPattern, message: TranscriptMessage): TranscriptMessage {
  return pattern.redactTranscript ? { ...message, content: pattern.redactTranscript(message) } : message;
}

/** Resume a session's history with the app's current policy, including rows saved before it was enabled. */
export async function readSessionTranscript(app: AppDefinition<Pattern>, o: { db: Db; taskId: string; workspaceId: string }): Promise<TranscriptMessage[]> {
  if (app.pattern.kind !== "realtime-split") return [];
  const pattern = app.pattern;
  const [row] = await o.db.execute(sql`
    select state from bones.tasks where id = ${o.taskId} and app_id = ${app.id} and workspace_id = ${o.workspaceId}
      and state->>'pattern' = 'realtime-split'`);
  return (row ? parseState(row.state).transcript ?? [] : []).map((message) => redactMessage(pattern, message));
}

/** Rewrite a batch of legacy rows. The comparison keeps a newer turn's transcript from being overwritten. */
export async function scrubSessionTranscripts(app: AppDefinition<Pattern>, db: Db, limit = 200): Promise<void> {
  if (app.pattern.kind !== "realtime-split" || !app.pattern.redactTranscript) return;
  const pattern = app.pattern;
  const rows = await db.execute(sql`
    select id, state from bones.tasks where app_id = ${app.id} and state->>'pattern' = 'realtime-split'
      and state ? 'transcript' and state->>'transcriptRedacted' is distinct from 'true'
    order by created_at limit ${limit}`);
  for (const row of rows) {
    const original = parseState(row.state).transcript ?? [];
    const transcript = original.map((message) => redactMessage(pattern, message));
    await db.execute(sql`update bones.tasks
      set state = jsonb_set(jsonb_set(state, '{transcript}', ${JSON.stringify(transcript)}::jsonb), '{transcriptRedacted}', 'true'::jsonb)
      where id = ${String(row.id)} and app_id = ${app.id} and state->'transcript' = ${JSON.stringify(original)}::jsonb
        and state->>'transcriptRedacted' is distinct from 'true'`);
  }
}

type TurnOptions = SessionOptions & {
  db: Db & Partial<Pick<DbHandle, "transaction">>;
  /** Stable, opaque key for resending the same submission. It is scoped to this session. */
  requestId?: string;
} & ({ transcript: Message[] } | { text: string; taskId: string; workspaceId: string });
type TurnResult = TurnReceipt & { taskId: string };

async function claimTurn(app: AppDefinition<Pattern>, o: TurnOptions, taskId: string, claim: string): Promise<Session> {
  // The gateway bounds each turn. Leave time for the final writes, and let a dead process's claim expire.
  const leaseSeconds = app.product.limits.max_seconds + 30;
  const inWorkspace = "text" in o ? sql`and workspace_id = ${o.workspaceId}` : sql``;
  const claimRow = () => o.db.execute(sql`update bones.tasks
    set claimed_by = ${claim}, claim_until = now() + ${leaseSeconds} * interval '1 second'
    where id = ${taskId} and app_id = ${app.id} ${inWorkspace} and status = ${SESSION_STATUS}
      and not stop_requested and state->>'pattern' = 'realtime-split'
      and (claimed_by is null or claim_until is null or claim_until <= now())
    returning status, trace_id, workspace_id, state, stop_requested`);
  let [row] = await claimRow();
  if (row) return sessionOf(taskId, row);
  const session = await openSession(app, { ...o, taskId }, !("text" in o));
  if (!session || ("text" in o && session.workspaceId !== o.workspaceId)) throw new TaskStateError("(session)", "could not be opened");
  if (session.stopped) {
    await endSession(o.db, taskId);
    throw new StopRequested();
  }
  [row] = await claimRow();
  if (!row) throw new TurnInProgress();
  return sessionOf(taskId, row);
}

function turnTranscript(pattern: RealtimeSplitPattern, s: Session, o: TurnOptions): TranscriptMessage[] {
  if ("text" in o) return [
    ...(s.state.transcript ?? []).map((message) => redactMessage(pattern, message)),
    { role: "user", content: o.text },
  ];
  const messages: TranscriptMessage[] = o.transcript.flatMap((m) => {
    const content = typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
    return content ? [{ role: m.role, content }] : [];
  });
  // Voice supplies what was actually heard before the student interrupted. Keep the latest answer intact for safety checks.
  const latestUser = messages.findLastIndex((m) => m.role === "user");
  return messages.map((m, i) => i === latestUser ? m : redactMessage(pattern, m));
}

/**
 * Run one turn: streams the reply as text, a sentence at a time, and ends when the reply is complete.
 * Text callers append an answer to saved history. Voice callers provide the transcript the person heard.
 */
export async function* runTurn(app: AppDefinition<Pattern>, o: TurnOptions): AsyncGenerator<string, TurnResult> {
  if (app.pattern.kind !== "realtime-split") throw new TaskStateError("(session)", `${app.id} is not a realtime-split app`);
  const pattern = app.pattern;
  const taskId = o.taskId ?? randomUUID();
  const claim = randomUUID();
  const key = o.requestId ? createHash("sha256").update(o.requestId).digest("hex") : undefined;
  try {
    const s = await claimTurn(app, o, taskId, claim);
    if (s.stopped) {
      await endSession(o.db, taskId);
      throw new StopRequested();
    }
    const receipt = key ? s.state.turnReceipts?.[key] : undefined;
    if (receipt) {
      const reply = redactMessage(pattern, { role: "assistant", content: receipt.reply }).content;
      if (reply) yield reply;
      return { ...receipt, taskId, reply };
    }
    return yield* respondTurn(app, pattern, o, s, claim, key);
  } finally {
    await o.db.execute(sql`update bones.tasks set claimed_by = null, claim_until = null where id = ${taskId} and claimed_by = ${claim}`);
  }
}

async function* respondTurn(app: AppDefinition<Pattern>, pattern: RealtimeSplitPattern, o: TurnOptions, s: Session, claim: string, key: string | undefined): AsyncGenerator<string, TurnResult> {
  const turn = (s.state.turn ?? 0) + 1;
  const transcript = turnTranscript(pattern, s, o);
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
  const writes: Parameters<TurnCommit>[0][] = [];
  const running = runStep(app, o, s, pattern.respond, input, { onDelta, say, withheld: () => withheld, released: () => spoken, onTurnCommit: (write) => writes.push(write) }).then(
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
      const saved = [...transcript, { role: "assistant" as const, content: heard }].map((message) => redactMessage(pattern, message));
      const receipt = { turn, reply: saved.at(-1)!.content, withheld, served: result.served };
      const set: SessionPatch = {
        turn,
        transcript: saved,
        ...(pattern.redactTranscript ? { transcriptRedacted: true } : {}),
        ...(key ? { turnReceipts: { ...s.state.turnReceipts, [key]: receipt } } : {}),
      };
      const commit = async (db: Db) => {
        // Claim ownership fences off an expired runner. The reply and its planner job become visible together.
        const job = await db.execute(sql`with saved as (
          update bones.tasks set state = ${sessionUpdate(set, result.used)}, updated_at = now()
          where id = ${s.taskId} and claimed_by = ${claim} and claim_until > now() returning id
        ) insert into bones.jobs (id, app_id, workspace_id, task_id, kind, payload)
          select ${randomUUID()}, ${app.id}, ${s.workspaceId}, id, 'plan', ${JSON.stringify({ turn })}::jsonb from saved returning id`);
        if (job.length === 0) throw new TurnInProgress();
        for (const write of writes) await write(db);
      };
      if (writes.length > 0) {
        if (!o.db.transaction) throw new TaskStateError("(session)", "needs a transaction to save the turn");
        await o.db.transaction(commit);
      } else await commit(o.db);
      notifyJobEnqueued(app.id);
    } finally {
      result.leave();
    }
    if (withheld) await result.ctx.audit("guard.filtered", { step: pattern.respond.name, turn });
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
  const pattern = app.pattern;
  const transcript = (s.state.transcript ?? []).map((message) => redactMessage(pattern, message));
  // A plan for a turn the conversation has already moved past would only be thrown away.
  if (turn === 0 || (o.turn !== undefined && o.turn < turn)) return { planned: false };
  const reply = transcript.at(-1)?.role === "assistant" ? transcript.at(-1)!.content : "";
  const r = await runStep(app, o, { ...s, state: { ...s.state, turn: turn - 1 } }, app.pattern.plan, { transcript, move: s.state.move ?? null, turn, reply });
  try {
    await patch(o.db, s.taskId, { move: toJsonOutput(app.pattern.plan.name, r.output) }, r.used, turn);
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
