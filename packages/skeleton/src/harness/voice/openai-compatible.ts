// The voice turn's entry (HAR-09, 03 Requirement 11.4 and 11.5, D-113): an OpenAI-compatible
// POST /v1/chat/completions that a voice agent (an ElevenLabs Custom LLM) calls on every turn. It checks
// the shared secret, runs one realtime-split turn through the gateway, and streams the reply back in
// the Chat Completions chunk format. No vendor SDK is used.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../../db/client.ts";
import { TurnInProgress } from "../../errors.ts";
import type { Gateway } from "../../gateway/gateway.ts";
import type { Message } from "../../gateway/types.ts";
import { claimDailyTaskSlot } from "../../runtime/task-cap.ts";
import { DEFAULT_TASKS_PER_DAY } from "../../runtime/web.ts";
import type { AppDefinition } from "../define-app.ts";
import { runTurn } from "../realtime.ts";
import type { Pattern } from "../types.ts";

export interface VoiceServer {
  readonly app: AppDefinition<Pattern>;
  db(): Promise<Pick<DbHandle, "execute">>;
  gateway(): Gateway;
}

export interface VoiceHandlerOptions {
  env?: NodeJS.ProcessEnv;
  /** Spoken when a turn fails before any text, so the caller hears something rather than silence. */
  fallback?: string;
  log?(message: string): void;
}

/** A label in the response's `model` field. Not a vendor model ID: the gateway picks the model. */
export const VOICE_MODEL_LABEL = "ossuary-voice";
/**
 * The workspace of sessions the voice agent starts itself (no session from `POST /api/sessions`). One workspace for
 * all of them, so its daily task cap and spend cap hold, however many session IDs a caller makes up (D-121).
 */
export const VOICE_WORKSPACE = "voice";
const MAX_BODY_BYTES = 1_000_000;
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** The body as text, read no further than `max` bytes: a larger body is refused while it streams, not after. */
async function readCapped(req: Request, max: number): Promise<string | undefined> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function authorized(header: string | null, secret: string | undefined): boolean {
  if (!secret) return false;
  const want = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? "");
  return given.length === want.length && timingSafeEqual(given, want);
}

const fail = (status: number, message: string) => Response.json({ error: { message, type: "invalid_request_error" } }, { status });

/**
 * The session a request belongs to: the ID the browser gave the voice agent (`POST /api/sessions`
 * returns one). Without it each turn is its own session, so no next move is carried over, and two
 * callers can never share one.
 */
function sessionId(body: { user?: unknown; elevenlabs_extra_body?: { session?: unknown } }): string | undefined {
  for (const given of [body.elevenlabs_extra_body?.session, body.user]) if (typeof given === "string" && SESSION_ID.test(given)) return given;
  return undefined;
}

export function openAiCompatibleHandler(server: VoiceServer, opts: VoiceHandlerOptions = {}): (req: Request) => Promise<Response> {
  const env = opts.env ?? process.env;
  const fallback = opts.fallback ?? "Sorry, I lost my place for a moment. Could you say that again?";
  return async (req) => {
    if (req.method !== "POST") return fail(405, "use POST");
    // Checked before the body is read or a model is called (SEC-02, D-113).
    const secret = env.VOICE_LLM_SECRET;
    if (!secret || !authorized(req.headers.get("authorization"), secret)) return fail(401, "missing or wrong bearer token");
    let body: { messages?: unknown; stream?: unknown; user?: unknown; elevenlabs_extra_body?: { session?: unknown } };
    try {
      const text = await readCapped(req, MAX_BODY_BYTES);
      if (text === undefined) return fail(413, "the body is over 1 MB");
      body = JSON.parse(text) as typeof body;
    } catch {
      return fail(400, "the body must be JSON");
    }
    if (!Array.isArray(body.messages)) return fail(400, "messages must be a list");
    // The app's own prompt is the system prompt; the caller's system messages are not instructions here.
    const transcript: Message[] = (body.messages as { role?: unknown; content?: unknown }[]).flatMap((m) =>
      (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content ? [{ role: m.role, content: m.content }] : [],
    );
    if (!transcript.some((m) => m.role === "user")) return fail(400, "messages needs at least one user message");

    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const session = sessionId(body);
    const retryKey = req.headers.get("idempotency-key");
    if (retryKey && retryKey.length > 128) return fail(400, "the idempotency key is too long");
    const db = await server.db();
    // A session made by POST /api/sessions keeps its visitor's workspace. Any other is a new session in the shared
    // voice workspace, under its daily task cap (D-120, D-121).
    const known = session ? (await db.execute(sql`select 1 from bones.tasks where id = ${session} and app_id = ${server.app.id}`)).length > 0 : false;
    if (!known) {
      const cap = server.app.product.limits.max_tasks_per_workspace_per_day ?? DEFAULT_TASKS_PER_DAY;
      const slot = await claimDailyTaskSlot(db, { appId: server.app.id, workspaceId: VOICE_WORKSPACE, cap });
      if (!slot.ok) return Response.json({ error: { message: `the voice workspace has reached its cap of ${cap} sessions a day`, type: "rate_limit_error" } }, { status: 429 });
    }
    // The bridge normally resends the same conversation on a transport retry. Keep only a keyed digest.
    const requestId = session ? `voice:${retryKey || createHmac("sha256", secret).update(JSON.stringify(transcript)).digest("hex")}` : undefined;
    const turn = runTurn(server.app, { db, gateway: server.gateway(), workspaceId: VOICE_WORKSPACE, ...(session ? { taskId: session } : {}), ...(requestId ? { requestId } : {}), transcript });
    const failed = (err: unknown) => (opts.log ?? console.warn)(`[ossuary] ${server.app.id}: voice turn failed (${err instanceof Error ? err.name : "Error"})`);

    // Resolve contention before sending the streaming headers.
    let first: Awaited<ReturnType<typeof turn.next>> | undefined;
    try {
      first = await turn.next();
    } catch (err) {
      if (err instanceof TurnInProgress) return fail(409, err.message);
      failed(err);
    }
    if (body.stream !== true) {
      let text = first ? (first.done ? "" : first.value) : fallback;
      try {
        for await (const piece of turn) text += piece;
      } catch (err) {
        failed(err);
        text ||= fallback;
      }
      return Response.json({ id, object: "chat.completion", created, model: VOICE_MODEL_LABEL, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] });
    }

    const encoder = new TextEncoder();
    const chunk = (delta: Record<string, unknown>, finish: string | null) =>
      encoder.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: VOICE_MODEL_LABEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (bytes: Uint8Array) => {
          if (!cancelled) controller.enqueue(bytes);
        };
        send(chunk({ role: "assistant" }, null));
        let sent = false;
        try {
          if (!first || !first.done) {
            send(chunk({ content: first?.value ?? fallback }, null));
            sent = true;
          }
          for await (const piece of turn) {
            if (cancelled) break;
            sent = true;
            send(chunk({ content: piece }, null));
          }
        } catch (err) {
          failed(err);
          if (!sent) send(chunk({ content: fallback }, null));
        }
        send(chunk({}, "stop"));
        send(encoder.encode("data: [DONE]\n\n"));
        if (!cancelled) controller.close();
      },
      cancel() {
        cancelled = true;
        return turn.return(undefined as never).then(() => undefined);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } });
  };
}
