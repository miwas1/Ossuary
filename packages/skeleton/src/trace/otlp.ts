// OTLP export (03 Requirement 19, D-122): when OTEL_EXPORTER_OTLP_ENDPOINT is set, each task's spans,
// already redacted, are also posted as OTLP/HTTP JSON to <endpoint>/v1/traces when its root span ends.
// bones.spans stays the store of record. The post runs in the background with a timeout: it never holds
// up a task and never throws into one, and a failure is logged by class or HTTP status, without values.
import type { SpanRecord, SpanSink } from "./trace.ts";

type AnyValue = { stringValue: string } | { boolValue: boolean } | { intValue: string } | { doubleValue: number };

/** Pure: one OTLP attribute value. Strings, ints, doubles and bools as themselves; anything else as JSON. */
export function otlpValue(v: unknown): AnyValue {
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "bigint") return { intValue: v.toString() };
  if (typeof v === "number" && Number.isFinite(v)) return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  return { stringValue: JSON.stringify(v) ?? String(v) };
}

const nanos = (d: Date) => (BigInt(d.getTime()) * 1_000_000n).toString();
const attributes = (attrs: Record<string, unknown>) =>
  Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([key, v]) => ({ key, value: otlpValue(v) }));

/** Pure: an ExportTraceServiceRequest in OTLP/HTTP JSON for one app's spans. IDs are hex, times are nanosecond strings. */
export function toOtlp(spans: readonly SpanRecord[], serviceName: string) {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
        scopeSpans: [
          {
            scope: { name: "ossuary" },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              kind: 1, // SPAN_KIND_INTERNAL
              startTimeUnixNano: nanos(s.startTime),
              endTimeUnixNano: nanos(s.endTime),
              attributes: attributes(s.attributes),
              status: s.statusCode === "error" ? { code: 2, ...(s.statusMessage ? { message: s.statusMessage } : {}) } : { code: 1 },
            })),
          },
        ],
      },
    ],
  };
}

/** Pure: OTEL_EXPORTER_OTLP_HEADERS, `name=value,name=value` with URL-encoded values, as headers. */
export function parseOtlpHeaders(value: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (value ?? "").split(",")) {
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq).trim().toLowerCase();
    if (eq < 1 || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) continue;
    let v = pair.slice(eq + 1).trim();
    try {
      v = decodeURIComponent(v);
    } catch {
      // kept as written
    }
    headers[name] = v;
  }
  return headers;
}

export interface OtlpSinkOptions {
  /** The OTLP/HTTP base URL; spans go to `<endpoint>/v1/traces`. */
  endpoint: string;
  headers?: Record<string, string>;
  serviceName: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?(message: string): void;
}

const MAX_SPANS = 2_000;

/** Buffers one trace's spans and posts them, in the background, when its root span (no parent) arrives. */
export function otlpSink(o: OtlpSinkOptions): SpanSink & { settled(): Promise<void> } {
  const url = `${o.endpoint.replace(/\/+$/, "")}/v1/traces`;
  const send = o.fetch ?? fetch;
  const log = o.log ?? ((m: string) => console.warn(m));
  let buffer: SpanRecord[] = [];
  const inFlight = new Set<Promise<void>>();
  const post = async (spans: SpanRecord[]) => {
    try {
      const res = await send(url, {
        method: "POST",
        headers: { ...o.headers, "content-type": "application/json" },
        body: JSON.stringify(toOtlp(spans, o.serviceName)),
        signal: AbortSignal.timeout(o.timeoutMs ?? 5_000),
      });
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) log(`trace: OTLP export answered ${res.status}`);
    } catch (err) {
      log(`trace: OTLP export failed (${err instanceof Error ? err.name : "error"})`);
    }
  };
  return {
    async write(span) {
      if (buffer.length < MAX_SPANS) buffer.push(span);
      if (span.parentSpanId !== null) return;
      const spans = buffer;
      buffer = [];
      const p = post(spans).finally(() => inFlight.delete(p));
      inFlight.add(p);
    },
    /** For tests and shutdown: wait for the posts already started. */
    async settled() {
      await Promise.all([...inFlight]);
    },
  };
}

/** Both sinks get every span; the second (an exporter) can never fail or delay the first's write. */
export function teeSink(primary: SpanSink, secondary: SpanSink): SpanSink {
  return {
    async write(span) {
      try {
        void secondary.write(span).catch(() => undefined);
      } catch {
        // an exporter's failure is never the task's
      }
      await primary.write(span);
    },
  };
}

/** The OTLP sink the environment asks for, or undefined when OTEL_EXPORTER_OTLP_ENDPOINT is not set. */
export function otlpSinkFromEnv(env: NodeJS.ProcessEnv, serviceName: string, fetchImpl?: typeof fetch): ReturnType<typeof otlpSink> | undefined {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint) return undefined;
  return otlpSink({ endpoint, headers: parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS), serviceName, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}
