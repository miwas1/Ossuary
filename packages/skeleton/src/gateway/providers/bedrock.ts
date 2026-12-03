// Amazon Bedrock Converse API adapter (D-183). Plain fetch, no AWS SDK: the request is signed with
// SigV4 from the standard AWS environment variables (an IAM user, or the role credentials Lambda and ECS
// put there), or sent with a Bedrock API key (AWS_BEARER_TOKEN_BEDROCK). Profiles and SSO are not read.
// Cache order follows Converse (tools → system → messages): one cache point after the system blocks, or
// after the tools when there is no system prompt. Claude models get thinking through
// additionalModelRequestFields and the trimmed structured-output schema Anthropic accepts. Streaming
// (ConverseStream's binary event stream) isn't implemented; the gateway streams send() as one delta.
// https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html
// https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
import { createHash, createHmac } from "node:crypto";
import { ProviderError } from "../../errors.ts";
import type { Part, Provider, ProviderRequest, ProviderResponse, StopReason, ToolCall } from "../types.ts";
import { modelFamily, textOf } from "../types.ts";
import { anthropicSchema } from "./anthropic.ts";
import { toProviderError } from "./classify.ts";

const CACHE_POINT = { cachePoint: { type: "default" } } as const;
type Block = Record<string, unknown>;
export interface BedrockBody {
  system?: Block[];
  messages: { role: "user" | "assistant"; content: Block[] }[];
  toolConfig?: { tools: Block[] };
  inferenceConfig: { maxTokens: number };
  outputConfig: { effort: string; textFormat?: { type: "json_schema"; structure: { jsonSchema: { name: string; schema: string } } } };
  additionalModelRequestFields?: Record<string, unknown>;
}
const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
const IMAGE_FORMATS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp" };
/** Claude on Bedrock: a model ID such as `anthropic.claude-…` or an inference profile such as `us.anthropic.claude-…`. */
export const isClaude = (model: string) => /(^|\.)anthropic\./.test(model);

function block(p: Exclude<Part, { type: "replay" }>, docIndex: () => number): Block {
  switch (p.type) {
    case "text":
      return { text: p.text };
    case "image": {
      const format = IMAGE_FORMATS[p.mediaType];
      if (!format) throw new ProviderError("client", `bedrock does not accept ${p.mediaType} images`);
      return { image: { format, source: { bytes: b64(p.data) } } };
    }
    case "document":
      // Document names must be unique within a request.
      return { document: { format: "pdf", name: `document-${docIndex()}`, source: { bytes: b64(p.data) } } };
    case "tool_call":
      return { toolUse: { toolUseId: p.id, name: p.name, input: p.input ?? {} } };
    case "tool_result":
      return { toolResult: { toolUseId: p.id, content: [{ text: p.content }], ...(p.isError ? { status: "error" } : {}) } };
  }
}

/** Pure: the Converse request body for a provider request. */
export function buildBedrockRequest(req: Omit<ProviderRequest, "signal">): BedrockBody {
  let docs = 0;
  const docIndex = () => ++docs;
  const tools: Block[] = req.segments
    .filter((s) => s.kind === "tool" && s.tool)
    .map((s) => ({ toolSpec: { name: s.tool!.name, ...(s.tool!.description ? { description: s.tool!.description } : {}), inputSchema: { json: s.tool!.inputSchema } } }));
  const system: Block[] = req.segments.filter((s) => s.kind === "system" || s.kind === "skill" || s.kind === "reference").map((s) => ({ text: textOf(s.parts) }));
  const sameModel = (id: string | undefined) => id === undefined || modelFamily(id) === modelFamily(req.modelId);
  const messages = req.segments
    .filter((s) => s.kind === "turn")
    .map((s) => {
      // A turn that came back with reasoning blocks goes back unchanged, to the model that wrote it (D-127).
      const replay = s.parts.find((p) => p.type === "replay" && p.vendor === "bedrock" && sameModel(p.model));
      const content = replay?.type === "replay" ? (replay.blocks as Block[]) : s.parts.filter((p) => p.type !== "replay").map((p) => block(p, docIndex));
      return { role: s.role === "assistant" ? ("assistant" as const) : ("user" as const), content };
    });
  if (system.length) system.push({ ...CACHE_POINT });
  else if (tools.length) tools.push({ ...CACHE_POINT });
  const claude = isClaude(req.model);
  const schema = req.jsonSchema ? (claude ? anthropicSchema(req.jsonSchema) : req.jsonSchema) : undefined;
  return {
    ...(system.length ? { system } : {}),
    messages,
    ...(tools.length ? { toolConfig: { tools } } : {}),
    inferenceConfig: { maxTokens: req.maxOutputTokens },
    outputConfig: { effort: req.effort, ...(schema ? { textFormat: { type: "json_schema" as const, structure: { jsonSchema: { name: "output", schema: JSON.stringify(schema) } } } } : {}) },
    ...(claude ? { additionalModelRequestFields: { thinking: { type: req.thinking === "off" && req.thinkingOff ? req.thinkingOff : "adaptive" } } } : {}),
  };
}

interface ConverseResponse {
  output?: { message?: { role?: string; content?: Block[] } };
  stopReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number };
}
/** Pure: the gateway's reading of a Converse stopReason (D-100). A guardrail or content filter is a refusal. */
export function bedrockStop(reason: string | undefined): StopReason {
  if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "max_tokens";
  if (reason === "guardrail_intervened" || reason === "content_filtered") return "refusal";
  if (reason === "tool_use") return "tool_use";
  return "end";
}
/** Pure: Converse's inputTokens excludes cache reads and writes, so the total is the sum of the three. */
export function readBedrockResponse(res: ConverseResponse, model: string): ProviderResponse {
  const content = res.output?.message?.content ?? [];
  const read = res.usage?.cacheReadInputTokens ?? 0;
  const write = res.usage?.cacheWriteInputTokens ?? 0;
  const toolCalls: ToolCall[] = content.flatMap((b) => {
    const t = b.toolUse as { toolUseId?: string; name?: string; input?: unknown } | undefined;
    return t ? [{ id: t.toolUseId ?? "", name: t.name ?? "", input: t.input ?? {} }] : [];
  });
  const replay = content.some((b) => !("text" in b) && !("toolUse" in b));
  return {
    text: content.map((b) => (typeof b.text === "string" ? b.text : "")).join(""),
    model,
    finishReason: res.stopReason ?? "unknown",
    stop: bedrockStop(res.stopReason),
    toolCalls,
    ...(replay ? { replay: { vendor: "bedrock", blocks: content } } : {}),
    inputTokens: (res.usage?.inputTokens ?? 0) + read + write,
    cacheReadTokens: read,
    cacheWriteTokens: write,
    outputTokens: res.usage?.outputTokens ?? 0,
  };
}

// SigV4 (https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html).
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const hmac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();
/** RFC 3986 encoding, as SigV4 requires. */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** Pure: the SigV4 signing key for a day (yyyymmdd), region and service. */
export function signingKey(secretAccessKey: string, day: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), "aws4_request");
}
export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}
/**
 * Pure: SigV4 headers for a POST. `path` is the request path as sent (already encoded once); services
 * other than S3 sign each segment encoded a second time.
 */
export function signV4(o: { host: string; path: string; body: string; region: string; service: string; credentials: AwsCredentials; now: Date }): Record<string, string> {
  const amzDate = o.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(o.body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: o.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...(o.credentials.sessionToken ? { "x-amz-security-token": o.credentials.sessionToken } : {}),
  };
  const names = Object.keys(headers).sort();
  const canonicalUri = o.path.split("/").map(rfc3986).join("/");
  const canonical = ["POST", canonicalUri, "", names.map((n) => `${n}:${headers[n]!.trim()}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = signingKey(o.credentials.secretAccessKey, day, o.region, o.service);
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const { host: _host, ...sent } = headers;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${o.credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** How the adapter authenticates: a Bedrock API key, or AWS credentials from the environment. */
export function bedrockAuth(env: NodeJS.ProcessEnv): { region: string; token?: string; credentials?: AwsCredentials } {
  const region = env.AWS_REGION || env.AWS_DEFAULT_REGION;
  if (!region) throw new ProviderError("client", "AWS_REGION is not set");
  if (env.AWS_BEARER_TOKEN_BEDROCK) return { region, token: env.AWS_BEARER_TOKEN_BEDROCK };
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    return { region, credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}) } };
  }
  throw new ProviderError("client", "no Bedrock credentials: set AWS_BEARER_TOKEN_BEDROCK, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY");
}

export function createBedrockProvider(opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => Date } = {}): Provider {
  return {
    vendors: ["bedrock"],
    async send(req) {
      const auth = bedrockAuth(opts.env ?? process.env);
      const host = `bedrock-runtime.${auth.region}.amazonaws.com`;
      const path = `/model/${encodeURIComponent(req.model)}/converse`;
      const body = JSON.stringify(buildBedrockRequest(req));
      const headers = auth.token
        ? { "content-type": "application/json", authorization: `Bearer ${auth.token}` }
        : signV4({ host, path, body, region: auth.region, service: "bedrock", credentials: auth.credentials!, now: (opts.now ?? (() => new Date()))() });
      let res: Response;
      try {
        res = await (opts.fetch ?? fetch)(`https://${host}${path}`, { method: "POST", headers, body, signal: req.signal });
      } catch (err) {
        throw toProviderError("bedrock", err);
      }
      const json = (await res.json().catch(() => ({}))) as ConverseResponse & { message?: string };
      if (!res.ok) {
        const type = res.headers.get("x-amzn-errortype")?.split(":")[0];
        throw toProviderError("bedrock", { status: res.status, headers: res.headers, error: { type, message: json.message } });
      }
      return readBedrockResponse(json, req.model);
    },
  };
}
