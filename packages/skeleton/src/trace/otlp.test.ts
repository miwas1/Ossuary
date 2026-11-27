// 03-skeleton-hardening Requirement 19: OTLP/HTTP JSON export beside bones.spans.
import http from "node:http";
import { describe, expect, it, vi } from "vitest";
import { otlpSink, otlpValue, parseOtlpHeaders, toOtlp } from "./otlp.ts";
import { createRedactor } from "./redact.ts";
import { memorySpanSink, span, withTrace, type SpanRecord } from "./trace.ts";

interface Received {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: { resourceSpans: { resource: { attributes: { key: string; value: unknown }[] }; scopeSpans: { scope: { name: string }; spans: Record<string, unknown>[] }[] }[] };
}

/** A local OTLP collector stand-in: records each post and answers with `status`. */
async function collector(status = 200) {
  const received: Received[] = [];
  let arrived = () => {};
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ path: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Received["body"] });
      res.writeHead(status, { "content-type": "application/json" }).end("{}");
      arrived();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    received,
    next: () => new Promise<void>((r) => (arrived = r)),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const record = (o: Partial<SpanRecord>): SpanRecord => ({
  spanId: "00f067aa0ba902b7",
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  parentSpanId: null,
  taskId: "t1",
  name: "invoke_workflow echo",
  startTime: new Date("2026-11-27T10:00:00.000Z"),
  endTime: new Date("2026-11-27T10:00:01.500Z"),
  statusCode: "ok",
  statusMessage: null,
  attributes: {},
  events: [],
  ...o,
});

describe("OTLP export (03 Requirement 19, D-122)", () => {
  it("shapes spans as OTLP/HTTP JSON, with typed attribute values", () => {
    const body = toOtlp([record({ parentSpanId: "1111111111111111", statusCode: "error", statusMessage: "TypeError: bad", attributes: { s: "x", i: 3, d: 0.5, b: true, list: ["a"], none: null } })], "echo");
    expect(body.resourceSpans[0]!.resource.attributes).toEqual([{ key: "service.name", value: { stringValue: "echo" } }]);
    expect(body.resourceSpans[0]!.scopeSpans[0]!.scope).toEqual({ name: "ossuary" });
    expect(body.resourceSpans[0]!.scopeSpans[0]!.spans[0]).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      parentSpanId: "1111111111111111",
      name: "invoke_workflow echo",
      kind: 1,
      startTimeUnixNano: "1795773600000000000",
      endTimeUnixNano: "1795773601500000000",
      attributes: [
        { key: "s", value: { stringValue: "x" } },
        { key: "i", value: { intValue: "3" } },
        { key: "d", value: { doubleValue: 0.5 } },
        { key: "b", value: { boolValue: true } },
        { key: "list", value: { stringValue: '["a"]' } },
      ],
      status: { code: 2, message: "TypeError: bad" },
    });
    expect(otlpValue(Number.NaN)).toEqual({ stringValue: "null" });
    expect(parseOtlpHeaders("Authorization=Bearer%20abc, x-team = ossuary,bad header=1,=x")).toEqual({ authorization: "Bearer abc", "x-team": "ossuary" });
  });

  it("posts a task's redacted spans once its root ends, with the configured headers, beside the database sink", async () => {
    const c = await collector();
    try {
      const sink = memorySpanSink();
      const arrived = c.next();
      const env = { OTEL_EXPORTER_OTLP_ENDPOINT: `${c.endpoint}/`, OTEL_EXPORTER_OTLP_HEADERS: "x-otlp-key=otlp-key-123456" };
      await withTrace({ sink, appId: "echo", taskId: "t9", env, redactor: createRedactor(env) }, async () => {
        await span("chat", { "gen_ai.input.messages": "mail ada@example.com, key otlp-key-123456" }, async () => {});
      });
      expect(sink.spans).toHaveLength(2);
      await arrived;
      expect(c.received).toHaveLength(1);
      const { path, headers, body } = c.received[0]!;
      expect(path).toBe("/v1/traces");
      expect(headers["x-otlp-key"]).toBe("otlp-key-123456");
      expect(headers["content-type"]).toBe("application/json");
      expect(body.resourceSpans[0]!.resource.attributes[0]).toEqual({ key: "service.name", value: { stringValue: "echo" } });
      const names = body.resourceSpans[0]!.scopeSpans[0]!.spans.map((s) => s.name);
      expect(names).toEqual(["chat", "invoke_workflow echo"]);
      const sent = JSON.stringify(body);
      expect(sent).toContain("[email]");
      expect(sent).not.toMatch(/ada@example\.com|otlp-key-123456/);
    } finally {
      await c.close();
    }
  });

  it("never fails or holds up the task when the endpoint is down or answers an error, and logs no values", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = await collector(500);
    try {
      // Nothing listens on port 9.
      const down = otlpSink({ endpoint: "http://127.0.0.1:9", serviceName: "echo", timeoutMs: 2_000 });
      const failing = otlpSink({ endpoint: c.endpoint, serviceName: "echo" });
      for (const sink of [down, failing]) {
        const result = await withTrace({ sink: { write: (s) => sink.write(s) }, appId: "echo", attributes: { secret: "ada@example.com" }, env: {} }, async () => "done");
        expect(result).toBe("done");
        await sink.settled();
      }
      const lines = log.mock.calls.map((call) => String(call[0]));
      expect(lines).toContain("trace: OTLP export answered 500");
      expect(lines.some((l) => /^trace: OTLP export failed \(\w+\)$/.test(l))).toBe(true);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/ada@example\.com|127\.0\.0\.1/);
      // With the variable set but the endpoint down, a traced task still completes and writes its spans.
      const db = memorySpanSink();
      expect(await withTrace({ sink: db, appId: "echo", env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" } }, async () => 42)).toBe(42);
      expect(db.spans).toHaveLength(1);
    } finally {
      log.mockRestore();
      await c.close();
    }
  });
});
