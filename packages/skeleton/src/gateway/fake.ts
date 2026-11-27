// The scripted fake provider (Requirement 24; 03 Requirement 1). It makes no network call and serves
// only `fake` vendors, so every automated test runs without keys, network or spend.
import { ProviderError } from "../errors.ts";
import type { Models } from "../manifest/schemas.ts";
import type { Usage } from "../money.ts";
import { promptTokenEstimate } from "./estimate.ts";
import { textOf, type Provider, type ProviderRequest, type ProviderResponse, type StreamEvent, type ToolCall } from "./types.ts";

export type FakeOutcome =
  | { kind: "ok"; text: string; usage?: Partial<Usage> }
  | { kind: "server" }
  | { kind: "client" }
  | { kind: "rate_limited"; retryAfterMs?: number }
  | { kind: "timeout" }
  /**
   * Some text, then a failure. `quiet` stalls until the attempt is aborted and then ends as if it had
   * finished, with only the partial text: what an SDK that returns quietly on abort looks like to an
   * adapter that doesn't check for the end of the message.
   */
  | { kind: "partial"; text: string; then: "server" | "timeout" | "quiet" }
  /** Stopped at the output limit (03 Requirement 1.1). */
  | { kind: "truncated"; text: string; usage?: Partial<Usage> }
  /** The model declined; `text` is any explanation it gave. */
  | { kind: "refused"; text?: string; category?: string }
  /** `blocks` stands in for a vendor's own content (thinking), returned for replay (D-127). */
  | { kind: "tool_calls"; calls: readonly ToolCall[]; text?: string; blocks?: readonly unknown[] };

export type FakeScript = readonly FakeOutcome[] | ((req: ProviderRequest, n: number) => FakeOutcome);

export interface FakeTokenCount {
  /** The prompt's text, all segments joined with "\n". */
  text: string;
  inputTokens: number;
}

export interface FakeProviderOptions {
  tokenCounts?: readonly FakeTokenCount[];
  /** Answers guard-classifier calls (purpose "guard"); unflagged when omitted (D-115). */
  guard?: (text: string) => { flagged: boolean; categories?: string[]; signals?: string[] };
  /** Characters per streamed delta; 0 sends the whole text as one delta. */
  chunk?: number;
}

export interface FakeProvider extends Provider {
  readonly requests: ProviderRequest[];
  stream(req: ProviderRequest): AsyncIterable<StreamEvent>;
}

export const FAKE_VENDORS = ["fake", "fake-b"] as const;

export function promptText(req: Pick<ProviderRequest, "segments">): string {
  return req.segments.map((s) => textOf(s.parts)).join("\n");
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));
}

/** The last user turn's text: what a guard call is asked to classify. */
function lastTurnText(req: ProviderRequest): string {
  const turns = req.segments.filter((s) => s.kind === "turn");
  return turns.length ? textOf(turns[turns.length - 1]!.parts) : "";
}

export function createFakeProvider(script: FakeScript, opts: FakeProviderOptions = {}): FakeProvider {
  const requests: ProviderRequest[] = [];
  const counts = new Map((opts.tokenCounts ?? []).map((c) => [c.text, c.inputTokens]));

  /** One outcome to either a response or a thrown ProviderError, after any wait it needs. */
  async function resolve(req: ProviderRequest): Promise<{ response: ProviderResponse } | { partial: string; error: ProviderError } | { quiet: string; response: ProviderResponse }> {
    if (!(FAKE_VENDORS as readonly string[]).includes(req.modelId.slice(0, req.modelId.indexOf(":")))) {
      throw new ProviderError("client", `the fake provider serves only fake vendors, not ${req.modelId}`, { status: 400 });
    }
    // Guard calls are answered apart from the script and don't move its position (D-115).
    const n = requests.filter((r) => r.purpose !== "guard").length;
    requests.push(req);
    if (req.signal.aborted) throw new ProviderError("timeout", "aborted before the call");
    let outcome: FakeOutcome | undefined;
    if (req.purpose === "guard") {
      const verdict = opts.guard?.(lastTurnText(req)) ?? { flagged: false };
      outcome = { kind: "ok", text: JSON.stringify({ flagged: verdict.flagged, categories: verdict.categories ?? [], signals: verdict.signals ?? [] }) };
    } else {
      outcome = typeof script === "function" ? script(req, n) : script[n % Math.max(script.length, 1)];
    }
    if (!outcome) throw new ProviderError("client", "fake script is empty", { status: 400 });
    const usage = (text: string, u?: Partial<Usage>) => {
      const recorded = counts.get(promptText(req));
      return {
        inputTokens: u?.inputTokens ?? recorded ?? promptTokenEstimate(req.segments),
        cacheReadTokens: u?.cacheReadTokens ?? 0,
        cacheWriteTokens: u?.cacheWriteTokens ?? 0,
        outputTokens: u?.outputTokens ?? Math.min(req.maxOutputTokens, Math.max(1, Math.ceil(text.length / 4))),
      };
    };
    const base = { model: req.model, toolCalls: [] as ToolCall[] };
    switch (outcome.kind) {
      case "ok":
        return { response: { ...base, text: outcome.text, finishReason: "stop", stop: "end", ...usage(outcome.text, outcome.usage) } };
      case "truncated":
        return { response: { ...base, text: outcome.text, finishReason: "max_tokens", stop: "max_tokens", ...usage(outcome.text, { outputTokens: req.maxOutputTokens, ...outcome.usage }) } };
      case "refused":
        return {
          response: { ...base, text: outcome.text ?? "", finishReason: "refusal", stop: "refusal", ...(outcome.category ? { refusalCategory: outcome.category } : {}), ...usage(outcome.text ?? "") },
        };
      case "tool_calls":
        return {
          response: {
            ...base,
            text: outcome.text ?? "",
            finishReason: "tool_use",
            stop: "tool_use",
            toolCalls: [...outcome.calls],
            ...(outcome.blocks ? { replay: { vendor: req.modelId.slice(0, req.modelId.indexOf(":")), blocks: [...outcome.blocks] } } : {}),
            ...usage(JSON.stringify(outcome.calls)),
          },
        };
      case "server":
        throw new ProviderError("server", "fake server error", { status: 500 });
      case "client":
        throw new ProviderError("client", "fake client error", { status: 400 });
      case "rate_limited":
        throw new ProviderError("rate_limited", "fake rate limit", outcome.retryAfterMs === undefined ? { status: 429 } : { status: 429, retryAfterMs: outcome.retryAfterMs });
      case "timeout":
        await waitForAbort(req.signal);
        throw new ProviderError("timeout", "fake timeout");
      case "partial": {
        // Only the first output token is counted, as a stream's opening event reports it.
        if (outcome.then === "quiet") return { quiet: outcome.text, response: { ...base, text: outcome.text, finishReason: "unknown", stop: "end", ...usage(outcome.text, { outputTokens: 1 }) } };
        if (outcome.then === "timeout") await waitForAbort(req.signal);
        const error = new ProviderError(outcome.then, "fake failure after a partial response", { partialText: outcome.text });
        return { partial: outcome.text, error };
      }
    }
  }

  function chunks(text: string): string[] {
    const size = opts.chunk ?? 8;
    if (!text) return [];
    if (size <= 0) return [text];
    const out: string[] = [];
    for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
    return out;
  }

  return {
    vendors: FAKE_VENDORS,
    requests,
    async send(req) {
      const r = await resolve(req);
      if ("error" in r) throw r.error;
      if ("quiet" in r) await waitForAbort(req.signal);
      return r.response;
    },
    async *stream(req) {
      const r = await resolve(req);
      if ("error" in r) {
        for (const text of chunks(r.partial)) yield { type: "delta", text };
        throw r.error;
      }
      if ("quiet" in r) {
        for (const text of chunks(r.quiet)) yield { type: "delta", text };
        await waitForAbort(req.signal);
        yield { type: "done", response: r.response };
        return;
      }
      for (const text of chunks(r.response.text)) yield { type: "delta", text };
      yield { type: "done", response: r.response };
    },
  };
}

const FAKE_PRICE = {
  input: 1,
  cached_input: 0.1,
  cache_write_input: 1.25,
  output: 2,
  image_input_tokens: 1_600,
  pdf_page_tokens: 4_600,
  thinking_off: "disabled" as const,
  currency: "USD" as const,
  source: "https://example.invalid/fake-prices",
  checked: "2026-11-26",
};

/** A valid model register on fake vendors, for --fake runs and tests (D-64). */
export function fakeModelRegister(): Models {
  return {
    tiers: {
      small: { primary: "fake:small", fallback: "fake-b:small" },
      mid: { primary: "fake:mid", fallback: "fake-b:mid" },
      frontier: { primary: "fake:frontier", fallback: "fake-b:frontier" },
    },
    prices: Object.fromEntries(
      ["fake:small", "fake-b:small", "fake:mid", "fake-b:mid", "fake:frontier", "fake-b:frontier"].map((id) => [id, { ...FAKE_PRICE }]),
    ),
  };
}
