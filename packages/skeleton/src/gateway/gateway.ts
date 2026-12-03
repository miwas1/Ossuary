// The gateway: the only route from skeleton code to a model (MODEL-01 to 05, OPS-05, OPS-06).
// assemble → resize → estimate → plan, then at most four attempts (one retry per vendor, one switch to
// the fallback), each reserved against the task budget, the workspace's daily cap and the global daily
// cap before it is sent. Every response's stop reason is read: a truncated answer gets one retry with a
// larger allowance, and a refusal is final (D-100, D-101). stream() follows the same rules, and falls
// back only before its first delta: any failure after it ends the call (D-103).
import { z } from "zod";
import type { DbHandle } from "../db/client.ts";
import {
  BudgetExceeded,
  DemoModeOnlyError,
  GatewayError,
  GuardError,
  JudgeConflictError,
  PriceMissingError,
  PromptTooLongError,
  ProviderError,
  Refused,
  StopRequested,
  StructuredOutputError,
  Truncated,
  type AttemptRecord,
  type FailureClass,
  type SkipReason,
} from "../errors.ts";
import { isModelStep, isPlaceholder, modelNameOf, vendorOf, type ModelStep, type Models, type Routing } from "../manifest/schemas.ts";
import { capMicros, costMicros, reservedTokens, toPicoPrice, worstCaseMicros, type Usage } from "../money.ts";
import { GEN_AI, OPERATION, OSSUARY } from "../trace/attributes.ts";
import { span, type ActiveSpan } from "../trace/trace.ts";
import { assemble, withRepairTurn } from "./assemble.ts";
import { documentCount, imageCount, promptTokenEstimate } from "./estimate.ts";
import { prepareSegments } from "./media.ts";
import { allowedModelIds, allowedTier, BUILTIN_GUARD_ENTRY, GUARD_STEP, nextMove, planAttempts, type Candidate, type ModelAllowance } from "./plan.ts";
import { dbSpendStore, memorySpendStore, utcDay, type SpendStore } from "./spend.ts";
import { parseStructured } from "./structured.ts";
import { MAX_OUTPUT_TOKENS, thinkingFor } from "./thinking.ts";
import { modelFamily, type CallRequest, type Part, type Provider, type ProviderRequest, type ProviderResponse, type Segment, type StopReason, type StreamEvent, type ToolCall } from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1_024;
export const DEFAULT_RETRY_WAIT_MS = 2_000;
export { BUILTIN_GUARD_ENTRY, GUARD_STEP };

/** The part of the task Budget the gateway charges (implemented by harness Budget). */
export interface ChargeBudget {
  reserve(tokens: number, micros: number): { readonly tokens: number; readonly micros: number; open: boolean };
  settle(r: { readonly tokens: number; readonly micros: number; open: boolean }, tokens: number, micros: number): boolean;
  release(r: { readonly tokens: number; readonly micros: number; open: boolean }): void;
  remainingMs(): number;
  timeExceeded(): BudgetExceeded;
}

export interface GatewayOptions {
  models: Models;
  /** Providers to use; vendor adapters for Anthropic, OpenAI and Bedrock are added unless `vendorAdapters` is false. */
  providers?: readonly Provider[];
  vendorAdapters?: boolean;
  /** Where workspace spend is kept: bones.spend when a database is given, memory otherwise. */
  db?: Pick<DbHandle, "execute">;
  spend?: SpendStore;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Starts the attempt timeout; returns a cancel function. Injected by tests. */
  timer?: (ms: number, onTimeout: () => void) => () => void;
}

export interface ScopeOptions {
  appId: string;
  workspaceId: string;
  /** The product's limits.max_workspace_spend_usd_per_day. */
  workspaceCapUsd: number;
  routing: Routing;
  /** The running step's name; calls may name only this routing entry (D-66), or `guard` (D-115). */
  stepName: string;
  budget: ChargeBudget;
  /** Model IDs this step may not be served by (the judge exclusion, Requirement 19.7). */
  exclude?: ReadonlySet<string>;
  /** The product's `models` block: the vendors and tiers this app may call (D-140). Omitted, anything in models.yaml is allowed. */
  allow?: ModelAllowance;
  /** The task's taint and its privileged tool names: a tainted call may not offer those tools (SEC-02, D-84). */
  guard?: { tainted(): boolean; privileged: ReadonlySet<string> };
  /** Receives every streamed delta, for the task's event channel (D-103). */
  onDelta?: (text: string) => void;
  /** True once the person asked the task to stop; checked before every attempt. */
  stopRequested?: () => boolean;
}

export interface CallResult<T> {
  value: T;
  text: string;
  model: string;
  costMicros: number;
  usage: Usage;
  /** `end` or `tool_use`: a truncated or refused answer is never returned (D-100, D-101). */
  stop: Extract<StopReason, "end" | "tool_use">;
  toolCalls: ToolCall[];
  /** This answer as an assistant turn, to append when the conversation goes on: the vendor's own blocks when it thought, then the text and tool calls (D-127). */
  assistant: Part[];
}

export type StreamItem = { type: "delta"; text: string } | ({ type: "done" } & CallResult<string>);

export interface ScopedGateway {
  call<T = string>(req: CallRequest<T>): Promise<CallResult<T>>;
  /** Stream a text answer: deltas, then one `done` item (D-103). */
  stream(req: CallRequest<string>): AsyncIterable<StreamItem>;
  /** Model IDs that served this scope's calls, in order. */
  readonly served: readonly string[];
}

export interface Gateway {
  readonly models: Models;
  scope(opts: ScopeOptions): ScopedGateway;
  killPrimary(vendor: string): void;
  revivePrimary(vendor: string): void;
  killedVendors(): readonly string[];
}

const SIZE_SKIPS: ReadonlySet<SkipReason> = new Set(["prompt_too_long", "no_image_allowance", "no_document_allowance"]);

function otelMessages(segments: readonly Segment[]) {
  const parts = (s: Segment) =>
    s.parts.flatMap((p): Record<string, unknown>[] => {
      if (p.type === "text") return [{ type: "text", content: p.text }];
      if (p.type === "image" || p.type === "document") return [{ type: "blob", mime_type: p.mediaType, modality: p.type === "image" ? "image" : "document" }];
      if (p.type === "tool_call") return [{ type: "tool_call", id: p.id, name: p.name, arguments: p.input }];
      if (p.type === "tool_result") return [{ type: "tool_call_response", id: p.id, response: p.content }];
      return []; // a replayed vendor turn: its text and tool calls are already listed, and thinking is never traced
    });
  const system = segments.filter((s) => s.kind !== "turn").map((s) => ({ type: "text", content: s.parts.map((p) => (p.type === "text" ? p.text : "")).join("") }));
  const input = segments.filter((s) => s.kind === "turn").map((s) => ({ role: s.role, parts: parts(s) }));
  return { system, input };
}

const usageOf = (r: ProviderResponse): Usage => ({ inputTokens: r.inputTokens, cacheReadTokens: r.cacheReadTokens, cacheWriteTokens: r.cacheWriteTokens, outputTokens: r.outputTokens });

/** Internal: an attempt failed after it had streamed text, so no other attempt may follow (D-103). */
class StreamBroken extends Error {
  override name = "StreamBroken";
  constructor(readonly failure: FailureClass | SkipReason) {
    super(`stream failed after its first delta (${failure})`);
  }
}

/** Internal: the stream's consumer stopped early, so the attempt was cancelled; never retried or switched. */
class StreamCancelled extends Error {
  override name = "StreamCancelled";
  constructor() {
    super("the stream's consumer stopped reading");
  }
}

/** A single-producer queue the stream generator reads from; the producer's promise is always awaited. */
function queue<T>() {
  const items: T[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let failure: unknown;
  return {
    push(item: T) {
      items.push(item);
      wake?.();
    },
    end(err?: unknown) {
      ended = true;
      failure = err;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) yield items.shift()!;
        else if (ended) {
          if (failure !== undefined) throw failure;
          return;
        } else await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

/** One answered attempt: `requestedId` is the model asked, `servedId` the model the vendor says answered. */
type Attempted = ProviderResponse & { costMicros: number; requestedId: string; servedId: string; sent: number };

export function createGateway(opts: GatewayOptions): Gateway {
  const models = opts.models;
  const priceFor = (id: string) => models.prices[id] ?? models.prices[modelFamily(id)];
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timer =
    opts.timer ??
    ((ms: number, fire: () => void) => {
      const t = setTimeout(fire, ms);
      return () => clearTimeout(t);
    });
  const spendStore = opts.spend ?? (opts.db ? dbSpendStore(opts.db) : memorySpendStore());
  const globalCapUsd = env.DAILY_SPEND_CAP_USD ? Number(env.DAILY_SPEND_CAP_USD) : undefined;
  if (globalCapUsd !== undefined && !(globalCapUsd > 0)) throw new GatewayError("DAILY_SPEND_CAP_USD must be a positive number of US dollars");
  const killed = new Set<string>();

  const byVendor = new Map<string, Provider>();
  const register = (p: Provider) => p.vendors.forEach((v) => byVendor.set(v, p));
  if (opts.vendorAdapters !== false) {
    for (const p of vendorAdapterList()) register(p);
  }
  for (const p of opts.providers ?? []) register(p);
  for (const [tier, entry] of Object.entries(models.tiers)) {
    for (const id of [entry.primary, entry.fallback]) {
      if (!isPlaceholder(id) && !byVendor.has(vendorOf(id))) throw new GatewayError(`no provider is registered for vendor "${vendorOf(id)}" (tier ${tier})`);
    }
  }

  const demoGuard = (what: string) => {
    if (env.DEMO_MODE !== "true") throw new DemoModeOnlyError(what);
  };

  function scope(s: ScopeOptions): ScopedGateway {
    const served: string[] = [];
    const exclude = new Set(s.exclude);
    for (const id of exclude) if (!models.prices[id]) exclude.add(modelFamily(id));
    const capUsdMicros = capMicros(s.workspaceCapUsd);
    const allowedIds = s.allow ? allowedModelIds(models, s.allow) : undefined;
    /**
     * Where a truncation retry or a repair goes: the model that answered (D-79), unless the allowlist leaves
     * it out, and then the model that was asked (D-146).
     */
    const followUpId = (r: Attempted) => (!allowedIds || allowedIds.has(r.servedId) || allowedIds.has(modelFamily(r.servedId)) ? r.servedId : r.requestedId);

    interface AttemptCtx {
      step: string;
      entry: ModelStep;
      segments: readonly Segment[];
      jsonSchema: Record<string, unknown> | undefined;
      /** The answer allowance; thinking is added per model (D-102). */
      answerTokens: number;
      flags: Record<string, unknown>;
      onDelta?: ((text: string) => void) | undefined;
      signal?: AbortSignal | undefined;
    }

    /** Reserve the task budget, the workspace's cap and the global cap, in that order, all or nothing. */
    async function reserveAll(tokens: number, micros: number) {
      if (s.stopRequested?.()) throw new StopRequested();
      const reserved = s.budget.reserve(tokens, micros);
      const day = utcDay(now());
      const key = { appId: s.appId, workspaceId: s.workspaceId, day };
      const globalKey = { appId: s.appId, workspaceId: "*", day };
      const undo: (() => Promise<void>)[] = [async () => s.budget.release(reserved)];
      const rollback = async () => {
        for (const u of undo.reverse()) await u();
      };
      try {
        if (!(await spendStore.reserve(key, reserved.micros, capUsdMicros))) {
          await rollback();
          throw new BudgetExceeded("spend", capUsdMicros, (await spendStore.spent(key)) + reserved.micros, "workspace");
        }
        undo.push(() => spendStore.release(key, reserved.micros));
        if (globalCapUsd !== undefined) {
          const globalCap = capMicros(globalCapUsd);
          if (!(await spendStore.reserve(globalKey, reserved.micros, globalCap))) {
            await rollback();
            throw new BudgetExceeded("spend", globalCap, (await spendStore.spent(globalKey)) + reserved.micros, "global");
          }
          undo.push(() => spendStore.release(globalKey, reserved.micros));
        }
      } catch (error) {
        if (!(error instanceof BudgetExceeded)) await rollback();
        throw error;
      }
      return {
        reserved,
        release: rollback,
        async settle(tokensUsed: number, cost: number) {
          const overrun = s.budget.settle(reserved, tokensUsed, cost);
          await spendStore.settle(key, reserved.micros, cost);
          if (globalCapUsd !== undefined) await spendStore.settle(globalKey, reserved.micros, cost);
          return overrun;
        },
      };
    }

    async function attempt(cand: Pick<Candidate, "id" | "slot">, ctx: AttemptCtx): Promise<Attempted> {
      if (ctx.signal?.aborted) throw new StreamCancelled();
      const price = ctx.flags[OSSUARY.repair] || ctx.flags[OSSUARY.truncatedRetry] ? priceFor(cand.id) : models.prices[cand.id];
      if (!price) throw new PriceMissingError(cand.id);
      const pico = toPicoPrice(price);
      const provider = byVendor.get(vendorOf(cand.id));
      if (!provider) throw new GatewayError(`no provider for ${cand.id}`);
      const thinking = thinkingFor(ctx.entry, price, ctx.answerTokens);
      const maxOut = thinking.maxTokens;
      const estimate = promptTokenEstimate(ctx.segments, price.image_input_tokens ?? 0, price.pdf_page_tokens ?? 0);
      const hold = await reserveAll(reservedTokens(estimate, maxOut), worstCaseMicros(estimate, maxOut, pico));
      const stepTimeout = ctx.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS;
      const remaining = s.budget.remainingMs();
      if (remaining <= 0) {
        await hold.release();
        throw s.budget.timeExceeded();
      }
      const timeoutMs = Math.min(stepTimeout, remaining);
      let capBound = remaining <= stepTimeout;
      const vendor = vendorOf(cand.id);
      const modelName = modelNameOf(cand.id);
      const messages = otelMessages(ctx.segments);

      return span(
        `${OPERATION.chat} ${modelName}`,
        {
          [GEN_AI.operationName]: OPERATION.chat,
          [GEN_AI.providerName]: vendor,
          [GEN_AI.requestModel]: modelName,
          [GEN_AI.requestMaxTokens]: maxOut,
          [GEN_AI.systemInstructions]: messages.system,
          [GEN_AI.inputMessages]: messages.input,
          [OSSUARY.step]: ctx.step,
          [OSSUARY.tier]: ctx.entry.tier,
          [OSSUARY.effort]: ctx.entry.effort,
          [OSSUARY.thinking]: thinking.mode,
          [OSSUARY.fallback]: cand.slot === "fallback",
          ...(ctx.step === GUARD_STEP ? { [OSSUARY.purpose]: "guard" } : {}),
          ...(ctx.onDelta ? { [OSSUARY.stream]: true } : {}),
          ...ctx.flags,
        },
        async (sp: ActiveSpan) => {
          const ac = new AbortController();
          let cancel = timer(timeoutMs, () => ac.abort());
          // A stream's timeout is the longest silence allowed, so every delta starts it again (D-130).
          const rearm = () => {
            cancel();
            const left = s.budget.remainingMs();
            capBound = left <= stepTimeout;
            cancel = timer(Math.min(stepTimeout, left), () => ac.abort());
          };
          const onOuterAbort = () => ac.abort();
          ctx.signal?.addEventListener("abort", onOuterAbort, { once: true });
          const preq: ProviderRequest = {
            modelId: cand.id,
            model: modelName,
            segments: ctx.segments,
            effort: ctx.entry.effort,
            maxOutputTokens: maxOut,
            thinking: thinking.mode,
            ...(thinking.vendorOff ? { thinkingOff: thinking.vendorOff } : {}),
            jsonSchema: ctx.jsonSchema,
            ...(ctx.step === GUARD_STEP ? { purpose: "guard" as const } : {}),
            signal: ac.signal,
            timeoutMs,
          };
          let resp: ProviderResponse | undefined;
          let sent = 0;
          let sentBytes = 0;
          try {
            if (ctx.onDelta) {
              const events: AsyncIterable<StreamEvent> = provider.stream
                ? provider.stream(preq)
                : (async function* () {
                    const r = await provider.send(preq);
                    if (r.text) yield { type: "delta" as const, text: r.text };
                    yield { type: "done" as const, response: r };
                  })();
              for await (const e of events) {
                if (e.type === "delta") {
                  if (!e.text) continue;
                  sent += 1;
                  sentBytes += Buffer.byteLength(e.text);
                  rearm();
                  ctx.onDelta(e.text);
                } else resp = e.response;
              }
              if (!resp) throw new ProviderError("server", "the stream ended without a final response");
            } else {
              resp = await provider.send(preq);
            }
            // An answer that arrives after the abort is never used: an SDK can end a cut-off stream
            // quietly, so it may hold only part of the text and part of the usage.
            if (ac.signal.aborted) throw new ProviderError("timeout", `${cand.id}: aborted`);
          } catch (err) {
            const pe = err instanceof ProviderError ? err : new ProviderError("server", err instanceof Error ? err.name : "provider failure");
            // A timeout we caused by aborting is a timeout, whatever the provider reported.
            const failure: FailureClass = ac.signal.aborted ? "timeout" : pe.failureClass;
            if (sent > 0 || failure === "timeout") {
              // The vendor bills what it read and what it sent, so a stream that broke or was cancelled after
              // text was sent, and an attempt that timed out or was aborted, is charged by estimate: the prompt
              // estimate plus the streamed bytes, or the usage the vendor reported when that is higher (D-130).
              const byEstimate: Usage = { inputTokens: estimate, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: Math.min(maxOut, sentBytes) };
              const reported = resp ? usageOf(resp) : undefined;
              const charged = reported && costMicros(reported, pico) > costMicros(byEstimate, pico) ? reported : byEstimate;
              const cost = costMicros(charged, pico);
              await hold.settle(charged.inputTokens + charged.outputTokens, cost);
              sp.set({ [OSSUARY.costMicros]: cost, [OSSUARY.costEstimated]: true });
            } else await hold.release();
            // Text from this model reached the caller, so it counts as served for judge separation (HAR-02).
            if (sent > 0) served.push(resp ? `${vendor}:${resp.model}` : cand.id);
            if (ctx.signal?.aborted) throw new StreamCancelled();
            sp.set({ "ossuary.failure_class": failure, ...(sent ? { [OSSUARY.streamDeltas]: sent } : {}) });
            if (ac.signal.aborted && capBound) throw s.budget.timeExceeded();
            if (sent > 0) throw new StreamBroken(failure);
            throw new ProviderError(failure, `${cand.id}: ${failure}`, pe.retryAfterMs === undefined ? {} : { retryAfterMs: pe.retryAfterMs });
          } finally {
            cancel();
            ctx.signal?.removeEventListener("abort", onOuterAbort);
          }
          const servedId = `${vendor}:${resp.model}`;
          served.push(servedId);
          const servedPrice = priceFor(servedId);
          const usage = usageOf(resp);
          const cost = costMicros(usage, servedPrice ? toPicoPrice(servedPrice) : pico);
          const overrun = await hold.settle(resp.inputTokens + resp.outputTokens, cost);
          const limit = servedPrice?.max_prompt_tokens;
          sp.set({
            [GEN_AI.responseModel]: resp.model,
            [GEN_AI.usageInputTokens]: resp.inputTokens,
            [GEN_AI.usageCacheReadInputTokens]: resp.cacheReadTokens,
            [GEN_AI.usageCacheCreationInputTokens]: resp.cacheWriteTokens,
            [GEN_AI.usageOutputTokens]: resp.outputTokens,
            [GEN_AI.responseFinishReasons]: [resp.finishReason],
            [GEN_AI.outputMessages]: [{ role: "assistant", parts: [{ type: "text", content: resp.text }], finish_reason: resp.finishReason }],
            [OSSUARY.costMicros]: cost,
            ...(sent ? { [OSSUARY.streamDeltas]: sent } : {}),
            ...(resp.toolCalls.length ? { [OSSUARY.toolCalls]: resp.toolCalls.map((c) => c.name) } : {}),
            ...(overrun ? { [OSSUARY.budgetOverrun]: true } : {}),
            ...(limit !== undefined && resp.inputTokens > limit ? { [OSSUARY.promptLimitExceeded]: true } : {}),
            ...(!servedPrice ? { "ossuary.response_price_unlisted": true } : {}),
          });
          if (!servedPrice) throw new PriceMissingError(servedId);
          // The judge exclusion covers a dated snapshot of an excluded model too (D-79).
          if (exclude.has(servedId) || exclude.has(modelFamily(servedId))) {
            // Its text was already shown, so no other model may answer after it (D-103).
            if (sent > 0) throw new StreamBroken("judge_excluded");
            throw new JudgeConflictError([...exclude], [{ model: servedId, outcome: "judge_excluded" }]);
          }
          // A refusal is final: no retry, no other vendor (D-101).
          if (resp.stop === "refusal") {
            sp.set({ [OSSUARY.refused]: true, ...(resp.refusalCategory ? { [OSSUARY.refusalCategory]: resp.refusalCategory } : {}) });
            throw new Refused(ctx.step, servedId, resp.refusalCategory);
          }
          return { ...resp, costMicros: cost, requestedId: cand.id, servedId, sent };
        },
      );
    }

    async function run(ctx: Omit<AttemptCtx, "flags">) {
      const { step, entry, segments } = ctx;
      const tier = allowedTier(models, entry.tier, s.allow);
      const candidates = planAttempts({ tier, excluded: exclude, killedVendors: killed, segments, prices: models.prices });
      const log: AttemptRecord[] = candidates.filter((c) => c.skip).map((c) => ({ model: c.id, outcome: c.skip as SkipReason }));
      const eligible = candidates.filter((c) => !c.skip);
      if (eligible.length === 0) {
        if (candidates.every((c) => c.skip && SIZE_SKIPS.has(c.skip))) {
          throw new PromptTooLongError(candidates[0]?.estimate ?? 0, candidates.map((c) => ({ model: c.id, limit: c.limit })), log);
        }
        if (candidates.some((c) => c.skip === "judge_excluded")) throw new JudgeConflictError([...exclude], log);
        throw new GatewayError(`no model can take this call for step "${step}"`, log);
      }
      const retryWaitMs = entry.max_retry_wait_ms ?? DEFAULT_RETRY_WAIT_MS;
      const fallback = eligible.find((c) => c.slot === "fallback");
      let current = eligible[0] as Candidate;
      let reason: string | undefined = current.slot === "fallback" ? candidates[0]?.skip : undefined;
      const retried = new Set<string>();
      let retry = false;

      for (;;) {
        const flags: Record<string, unknown> = {};
        if (current.slot === "fallback" && reason) flags[OSSUARY.fallbackReason] = reason;
        if (retry) flags[OSSUARY.retry] = true;
        try {
          const resp = await attempt(current, { ...ctx, flags });
          return { resp, model: current, fallbackReason: current.slot === "fallback" ? reason : undefined };
        } catch (err) {
          if (err instanceof StreamBroken) {
            log.push({ model: current.id, outcome: err.failure });
            throw new GatewayError(`stream for step "${step}" failed after its first delta, so it can't fall back`, log);
          }
          if (err instanceof JudgeConflictError) {
            log.push({ model: current.id, outcome: "judge_excluded" }, ...err.attempts);
            // The served model is one the judge may not use: the fallback answers instead, if there is one.
            if (current.slot === "primary" && fallback) {
              reason = "judge_excluded";
              current = fallback;
              retry = false;
              continue;
            }
            throw new JudgeConflictError([...exclude], log);
          }
          if (!(err instanceof ProviderError)) throw err;
          log.push({ model: current.id, outcome: err.failureClass, ...(err.failureClass === "client" && err.detail ? { detail: err.detail } : {}) });
          const move = nextMove({
            failure: err.failureClass,
            slot: current.slot,
            vendorRetried: retried.has(vendorOf(current.id)),
            retryAfterMs: err.retryAfterMs,
            retryWaitMs,
            remainingMs: s.budget.remainingMs(),
            timeCapHit: false,
            fallbackAvailable: current.slot === "primary" && fallback !== undefined,
          });
          if (move === "retry-same") {
            retried.add(vendorOf(current.id));
            await sleep(err.retryAfterMs ?? 0);
            retry = true;
            continue;
          }
          if (move === "switch" && fallback) {
            reason = err.failureClass;
            current = fallback;
            retry = false;
            continue;
          }
          // A judge whose remaining model failed reports that failure, not a conflict: JudgeConflictError
          // means only that the exclusion left no model to ask (D-146).
          throw new GatewayError(`call for step "${step}" failed`, log);
        }
      }
    }

    /**
     * A response that stopped at its output limit gets one more attempt on the served model (or the asked
     * one, see followUpId) with twice the allowance, if the budget can hold it; otherwise the call fails
     * with Truncated (D-100).
     */
    async function complete(first: Attempted, slot: Candidate["slot"], ctx: Omit<AttemptCtx, "flags">, flags: Record<string, unknown>): Promise<Attempted> {
      if (first.stop !== "max_tokens") return first;
      if (first.sent > 0) throw new Truncated(ctx.step, first.servedId, ctx.answerTokens, "streamed text was already shown, so it can't be retried");
      const larger = Math.min(MAX_OUTPUT_TOKENS, ctx.answerTokens * 2);
      if (larger <= ctx.answerTokens) throw new Truncated(ctx.step, first.servedId, ctx.answerTokens, "the allowance is already at its maximum");
      const target = followUpId(first);
      let second: Attempted;
      try {
        second = await attempt({ id: target, slot }, { ...ctx, answerTokens: larger, flags: { ...flags, [OSSUARY.truncatedRetry]: true } });
      } catch (err) {
        if (err instanceof BudgetExceeded && !(err instanceof StopRequested) && (err.kind === "tokens" || err.kind === "spend")) {
          throw new Truncated(ctx.step, first.servedId, ctx.answerTokens, `no budget for a retry with ${larger} tokens`);
        }
        if (err instanceof ProviderError) throw new GatewayError(`truncation retry for step "${ctx.step}" failed`, [{ model: target, outcome: err.failureClass }]);
        throw err;
      }
      if (second.stop === "max_tokens") throw new Truncated(ctx.step, second.servedId, larger, "the retry with a larger allowance was cut off too");
      return { ...second, costMicros: first.costMicros + second.costMicros, inputTokens: first.inputTokens + second.inputTokens, cacheReadTokens: first.cacheReadTokens + second.cacheReadTokens, cacheWriteTokens: first.cacheWriteTokens + second.cacheWriteTokens, outputTokens: first.outputTokens + second.outputTokens };
    }

    function prepare(req: CallRequest<unknown>) {
      const step = req.step ?? s.stepName;
      if (step !== s.stepName && step !== GUARD_STEP) throw new GatewayError(`step "${s.stepName}" may only call its own routing entry, not "${step}" (D-66)`);
      const entry = s.routing.steps[step] ?? (step === GUARD_STEP ? BUILTIN_GUARD_ENTRY : undefined);
      if (!entry) throw new GatewayError(`step "${step}" has no entry in routing.yaml`);
      if (!isModelStep(entry)) throw new GatewayError(`step "${step}" is a code step and can't call a model (HAR-06)`);
      if (s.guard?.tainted()) {
        const offered = (req.tools ?? []).filter((t) => s.guard!.privileged.has(t.name)).map((t) => t.name);
        if (offered.length > 0) throw new GuardError(`the task is tainted, so privileged tools can't be offered to a model: ${offered.join(", ")} (SEC-02)`);
      }
      if (step === GUARD_STEP && (req.tools ?? []).length > 0) throw new GuardError("guard-classifier calls never offer tools (D-115)");
      // A sub-schema used more than once is emitted once under $defs: vendors cap the optional properties in one schema,
      // and inlining a repeated object multiplies them.
      const jsonSchema = req.schema ? (z.toJSONSchema(req.schema, { reused: "ref" }) as Record<string, unknown>) : undefined;
      return { step, entry, jsonSchema, answerTokens: entry.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS };
    }

    const resultOf = <T>(r: Attempted, value: T): CallResult<T> => ({
      value,
      text: r.text,
      model: r.servedId,
      costMicros: r.costMicros,
      usage: usageOf(r),
      stop: r.stop === "tool_use" ? "tool_use" : "end",
      toolCalls: r.toolCalls,
      assistant: [
        ...(r.replay ? [{ type: "replay" as const, vendor: r.replay.vendor, model: r.servedId, blocks: r.replay.blocks, tokens: r.outputTokens }] : []),
        ...(r.text ? [{ type: "text" as const, text: r.text }] : []),
        ...r.toolCalls.map((c) => ({ type: "tool_call" as const, id: c.id, name: c.name, input: c.input })),
      ],
    });

    return {
      served,
      async call<T = string>(req: CallRequest<T>): Promise<CallResult<T>> {
        const p = prepare(req as CallRequest<unknown>);
        const segments = await prepareSegments(assemble(req as CallRequest<unknown>));
        const ctx = { ...p, segments };
        const first = await run(ctx);
        const baseFlags = first.fallbackReason ? { [OSSUARY.fallbackReason]: first.fallbackReason } : {};
        const done = await complete(first.resp, first.model.slot, ctx, baseFlags);
        if (!req.schema || done.stop === "tool_use") return resultOf(done, done.text as T);
        const parsed = parseStructured(done.text, req.schema);
        if (parsed.ok) return resultOf(done, parsed.value);

        // One repair call on the same served model (Requirement 11.2, or the asked one, see followUpId), if
        // that model can take the longer prompt.
        const repairSegments = withRepairTurn(segments, done.text, parsed.issues);
        const target = followUpId(done);
        const price = priceFor(target);
        const estimate = promptTokenEstimate(repairSegments, price?.image_input_tokens ?? 0, price?.pdf_page_tokens ?? 0);
        const limit = price?.max_prompt_tokens ?? null;
        if (
          (limit !== null && estimate > limit) ||
          (imageCount(repairSegments) > 0 && price?.image_input_tokens === undefined) ||
          (documentCount(repairSegments) > 0 && price?.pdf_page_tokens === undefined)
        ) {
          throw new StructuredOutputError(parsed.issues);
        }
        const flags = { [OSSUARY.repair]: true, ...baseFlags };
        let repaired: Attempted;
        try {
          repaired = await attempt({ id: target, slot: first.model.slot }, { ...ctx, segments: repairSegments, flags });
          repaired = await complete(repaired, first.model.slot, { ...ctx, segments: repairSegments }, flags);
        } catch (err) {
          if (err instanceof ProviderError) throw new GatewayError(`repair call for step "${p.step}" failed`, [{ model: target, outcome: err.failureClass }]);
          throw err;
        }
        const second = parseStructured(repaired.text, req.schema);
        if (!second.ok) throw new StructuredOutputError(second.issues);
        return {
          ...resultOf(repaired, second.value),
          costMicros: done.costMicros + repaired.costMicros,
          usage: {
            inputTokens: done.inputTokens + repaired.inputTokens,
            cacheReadTokens: done.cacheReadTokens + repaired.cacheReadTokens,
            cacheWriteTokens: done.cacheWriteTokens + repaired.cacheWriteTokens,
            outputTokens: done.outputTokens + repaired.outputTokens,
          },
        };
      },
      async *stream(req: CallRequest<string>): AsyncIterable<StreamItem> {
        if (req.schema) throw new GatewayError("stream() takes no schema; use call() for structured output (D-103)");
        const p = prepare(req as CallRequest<unknown>);
        const segments = await prepareSegments(assemble(req as CallRequest<unknown>));
        const q = queue<StreamItem>();
        const ac = new AbortController();
        const onDelta = (text: string) => {
          q.push({ type: "delta", text });
          s.onDelta?.(text);
        };
        const ctx = { ...p, segments, onDelta, signal: ac.signal };
        const producer = (async () => {
          const first = await run(ctx);
          const done = await complete(first.resp, first.model.slot, ctx, first.fallbackReason ? { [OSSUARY.fallbackReason]: first.fallbackReason } : {});
          q.push({ type: "done", ...resultOf(done, done.text) });
        })().then(
          () => q.end(),
          (err: unknown) => q.end(err),
        );
        let finished = false;
        try {
          for await (const item of q) yield item;
          finished = true;
        } finally {
          // A consumer that stops early cancels the attempt; the producer is always awaited.
          if (!finished) ac.abort();
          await producer;
        }
      },
    };
  }

  return {
    models,
    scope,
    killPrimary(vendor) {
      demoGuard("killPrimary");
      killed.add(vendor);
    },
    revivePrimary(vendor) {
      demoGuard("revivePrimary");
      killed.delete(vendor);
    },
    killedVendors: () => Object.freeze([...killed]),
  };
}

// The real vendor adapters, created on first use. Imported here so apps never import them.
import { createAnthropicProvider } from "./providers/anthropic.ts";
import { createOpenAiProvider } from "./providers/openai.ts";
import { createBedrockProvider } from "./providers/bedrock.ts";
let adapters: Provider[] | undefined;
function vendorAdapterList(): Provider[] {
  adapters ??= [createAnthropicProvider(), createOpenAiProvider(), createBedrockProvider()];
  return adapters;
}
