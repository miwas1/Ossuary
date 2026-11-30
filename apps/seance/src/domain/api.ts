// Séance's own routes (everything under /api/seance, /api/chat and the voice set-up routes), beside the skeleton's
// session, MCP and health routes. Each is scoped to the visitor's workspace: another workspace's session answers 404.
// Mounted by src/app/api/**/route.ts and called directly by tests.
import { BudgetExceeded, claimDailyTaskSlot, dailyTasksLeft, getSignedUrl, redact, Refused, runTurn, sql, type AppServer } from "@ossuary/skeleton";
import { z } from "zod";
import { QuestionBankError } from "./bank.ts";
import { deps } from "./deps.ts";
import { OPENING_LINE } from "./opening.ts";
import { choosePractice, openPractice, PracticeRequestError, writeScorecard } from "./practice.ts";
import { purgeSometimes, removeSession } from "./retention.ts";
import { ExamSchema, SubjectSchema, type Exam, type Subject } from "./schemas.ts";
import { ensureSeedScorecard } from "./seed.ts";
import { MAX_ANSWERS, DEMO_SESSION_MS } from "./steps/respond.ts";
import { addReport, countAttempts, getScorecard, getSession, listWorkspaceScorecards, setFairness, updateSession } from "./store/index.ts";
import { syllabi } from "./syllabus.ts";
import { voiceConfigured } from "./voice.ts";

/** Problem reports a workspace may send in a day: enough for real use, too few to flood /bones (D-168). */
export const REPORTS_PER_DAY = 20;
/** Signed voice URLs one session may ask for in a day: a reconnect or two, never a stream of free conversations. */
export const VOICE_URLS_PER_SESSION = 5;
/** How late a browser's "time is up" may arrive and still be recorded as the time limit, not a stop. */
const TIME_SLACK_MS = 5_000;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });
const NO_STORE = { "cache-control": "no-store" };
const notFound = () => json({ error: "not found" }, 404);

const StartBody = z.strictObject({
  exam: ExamSchema,
  subject: SubjectSchema,
  topics: z.union([z.literal("surprise"), z.array(z.string().max(30)).min(1).max(8)]),
  mode: z.enum(["text", "voice"]).default("text"),
});
const ChatBody = z.strictObject({ session: z.string().min(8).max(64), text: z.string().min(1).max(1000) });
const StopBody = z.strictObject({ session: z.string().min(8).max(64), reason: z.enum(["stop", "time"]).default("stop") });
const FairBody = z.strictObject({ session: z.string().min(8).max(64), fair: z.boolean() });
export const REPORT_REASONS = ["wrong_question", "wrong_mark", "unsafe_or_upsetting", "personal_details", "not_working", "other"] as const;
const ReportBody = z.strictObject({ screen: z.string().min(1).max(40), reason: z.enum(REPORT_REASONS), note: z.string().max(300).optional(), session: z.string().max(64).optional() });

/** A kind sentence for a failure, with a way out. Never an error name, a stack or a key. */
export function kindMessage(err: unknown): string {
  if (err instanceof BudgetExceeded) return "We've reached today's practice limit for this demo. Please try again tomorrow, or come back to your scorecard.";
  if (err instanceof Refused) return "I can't answer that one. Let's go back to the practice question.";
  return "Something went wrong on our side. Please try again, or switch to text mode.";
}

export interface ApiOptions {
  startWorker?: boolean;
  /** Run the retention purge from the routes (at most hourly). Off under NODE_ENV=test unless set. */
  purge?: boolean;
  env?: NodeJS.ProcessEnv;
  /** For tests: the fetch the signed-URL route uses. */
  fetch?: typeof fetch;
}

export function createApi(server: AppServer, o: ApiOptions = {}) {
  const app = server.app;
  const env = o.env ?? process.env;
  const purges = o.purge ?? env.NODE_ENV !== "test";
  const capOf = () => app.product.limits.max_tasks_per_workspace_per_day ?? 3;

  /** What the lobby shows: the subjects and topics that have verified questions, and how many sessions are left today. */
  async function lobby(ws: string) {
    const d = await deps();
    const db = await d.db();
    const bank = d.bank();
    const cap = capOf();
    const left = await dailyTasksLeft(await server.db(), { appId: app.id, workspaceId: ws, cap });
    await ensureSeedScorecard(db, ws, bank);
    const exams = syllabi().reduce<Record<string, { exam: Exam; subjects: { subject: Subject; topics: { code: string; name: string }[] }[] }>>((acc, s) => {
      const have = new Set(bank.topicsWithQuestions(s.exam, s.subject));
      const topics = s.topics.filter((t) => have.has(t.code)).map((t) => ({ code: t.code, name: t.name }));
      if (topics.length === 0) return acc;
      (acc[s.exam] ??= { exam: s.exam, subjects: [] }).subjects.push({ subject: s.subject, topics });
      return acc;
    }, {});
    const seeded = (await listWorkspaceScorecards(db, ws)).find((c) => c.seeded);
    return { demo: d.demo, cap, sessionsLeft: d.demo ? left : null, sessionSeconds: d.demo ? DEMO_SESSION_MS / 1000 : null, placeholder: bank.mode === "fake", exams: Object.values(exams), seededScorecard: seeded?.taskId ?? null };
  }

  async function start(req: Request, ws: string): Promise<Response> {
    const body = StartBody.parse(await req.json());
    const d = await deps();
    const cap = capOf();
    // Checked first, so a refused request costs no slot.
    const chosen = await choosePractice(body);
    // One atomic claim per session, on the same counter as the skeleton's POST /api/sessions, so starts sent at once
    // can't pass the cap (D-156, D-168).
    let left: number | null = null;
    if (d.demo) {
      const slot = await claimDailyTaskSlot(await server.db(), { appId: app.id, workspaceId: ws, cap });
      if (!slot.ok) return json({ error: `This demo allows ${cap} practice sessions a day. Please come back tomorrow, or read your scorecards.`, cap }, 429);
      left = slot.remaining;
    }
    const { taskId, deadline, placeholder } = await openPractice(app, { bones: await server.db(), gateway: server.gateway(), workspaceId: ws, choice: body, chosen });
    return json({ session: taskId, opening: OPENING_LINE, mode: body.mode, deadlineAt: deadline?.toISOString() ?? null, sessionsLeft: left, placeholder, maxAnswers: MAX_ANSWERS }, 201);
  }

  /** The session if it belongs to this workspace; another workspace's session is not revealed. */
  async function owned(ws: string, id: string) {
    const db = await (await deps()).db();
    const s = await getSession(db, id);
    return s && s.workspaceId === ws ? { db, s } : undefined;
  }

  async function transcriptOf(id: string): Promise<{ role: "user" | "assistant"; content: string }[]> {
    const db = await server.db();
    const row = (await db.execute(sql`select state from bones.tasks where id = ${id} and app_id = ${app.id}`))[0];
    const state = typeof row?.state === "string" ? JSON.parse(row.state) : row?.state;
    return Array.isArray(state?.transcript) ? state.transcript : [];
  }

  async function chat(req: Request, ws: string): Promise<Response> {
    const body = ChatBody.parse(await req.json());
    const own = await owned(ws, body.session);
    if (!own) return notFound();
    const db = await server.db();
    const transcript = [...(await transcriptOf(body.session)), { role: "user" as const, content: body.text }];
    const enc = new TextEncoder();
    let gen: ReturnType<typeof runTurn> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string | null, data: unknown) => controller.enqueue(enc.encode(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`));
        try {
          gen = runTurn(app, { db, gateway: server.gateway(), taskId: body.session, workspaceId: ws, transcript });
          for (;;) {
            const next = await gen.next();
            if (next.done) {
              const s = await getSession(db, body.session);
              send("done", { turn: next.value.turn, withheld: next.value.withheld, ended: !!s?.endedAt, endReason: s?.endReason ?? null, crisis: s?.crisis ?? false, answered: await countAttempts(db, body.session) });
              break;
            }
            send(null, { delta: next.value });
          }
        } catch (err) {
          if (!(err instanceof BudgetExceeded) && !(err instanceof Refused)) console.warn(`[seance] a turn failed (${err instanceof Error ? err.name : "Error"})`);
          send("error", { error: kindMessage(err) });
        } finally {
          controller.close();
        }
      },
      cancel() {
        void gen?.return(undefined as never);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" } });
  }

  async function sessionView(ws: string, id: string): Promise<Response> {
    const own = await owned(ws, id);
    if (!own) return notFound();
    const { s } = own;
    const d = await deps();
    return json({
      id: s.taskId,
      exam: s.exam,
      subject: s.subject,
      mode: s.mode,
      topics: s.topics,
      ended: !!s.endedAt,
      endReason: s.endReason,
      crisis: s.crisis,
      deadlineAt: s.deadlineAt,
      answered: await countAttempts(own.db, s.taskId),
      maxAnswers: MAX_ANSWERS,
      placeholder: s.placeholder,
      demo: s.demo,
      serverTime: d.now().toISOString(),
      transcript: await transcriptOf(id),
      // A crisis session has no scorecard.
      scorecard: s.endedAt && !s.crisis ? `/scorecard/${s.taskId}` : null,
    });
  }

  async function stop(req: Request, ws: string): Promise<Response> {
    const { session, reason } = StopBody.parse(await req.json());
    const own = await owned(ws, session);
    if (!own) return notFound();
    // The browser says when its timer ran out; the server's clock decides whether that was the time limit.
    const d = await deps();
    const timeUp = reason === "time" && own.s.deadlineAt !== null && d.now().getTime() + TIME_SLACK_MS >= new Date(own.s.deadlineAt).getTime();
    await updateSession(own.db, session, { end: timeUp ? "time" : "stop" });
    const s = (await getSession(own.db, session))!;
    return json({ ended: true, endReason: s.endReason, crisis: s.crisis, scorecard: s.crisis ? null : `/scorecard/${session}` });
  }

  /** The scorecard: numbers from code, advice from the judge on a model that served none of the turns (P5-4). */
  async function scorecard(ws: string, id: string): Promise<Response> {
    const db = await (await deps()).db();
    const made = await getScorecard(db, id, ws);
    if (made) return json({ card: made.body, ready: true });
    const own = await owned(ws, id);
    if (!own) return notFound();
    const { s } = own;
    if (s.crisis) return json({ error: "a session that stopped for a safety reason has no scorecard" }, 409);
    if (!s.endedAt) return json({ error: "this practice is still running" }, 409);
    const out = await writeScorecard(app, { bones: await server.db(), gateway: server.gateway(), session: s });
    if (out.ready) return json({ card: out.card, ready: true });
    // The numbers are still true: the screen shows them and offers a retry for the advice.
    const err = out.error;
    if (!out.conflict && !(err instanceof BudgetExceeded) && !(err instanceof Refused)) console.warn(`[seance] a scorecard failed (${err instanceof Error ? err.name : "Error"})`);
    return json({ error: out.conflict ? "judge_conflict" : "advice_unavailable", message: "The advice for your scorecard isn't ready. Your scores are below, and you can try again.", card: out.card, ready: false, retry: true }, 503);
  }

  /**
   * GET /api/voice/signed-url?session=<id>: a short-lived ElevenLabs conversation URL for a practice this visitor owns
   * and that is still running, a few a day per session. Anyone else gets nothing, so the account behind the key can't
   * be used for free conversations (D-168). The key itself never leaves the server.
   */
  async function signedUrl(ws: string, url: URL): Promise<Response> {
    const unavailable = () => json({ error: "Talking isn't available right now. You can type your answers instead." }, 503, NO_STORE);
    if (!voiceConfigured(env)) return unavailable();
    const id = url.searchParams.get("session") ?? "";
    const own = id ? await owned(ws, id) : undefined;
    if (!own) return json({ error: "not found" }, 404, NO_STORE);
    if (own.s.endedAt) return json({ error: "This practice has ended." }, 409, NO_STORE);
    const slot = await claimDailyTaskSlot(await server.db(), { appId: `${app.id}-voice`, workspaceId: id, cap: VOICE_URLS_PER_SESSION });
    if (!slot.ok) return json({ error: "Talking has been restarted too often for this practice. You can type your answers instead." }, 429, NO_STORE);
    try {
      return json({ url: await getSignedUrl({ env, ...(o.fetch ? { fetch: o.fetch } : {}) }) }, 200, NO_STORE);
    } catch {
      return unavailable();
    }
  }

  async function route(req: Request, ws: string, url: URL): Promise<Response> {
    const parts = url.pathname.replace(/^.*\/api\//, "").split("/").filter(Boolean);
    const [a, b, c] = parts;
    if (a === "chat" && !b && req.method === "POST") return chat(req, ws);
    if (a === "voice" && b === "status" && req.method === "GET") return json({ available: voiceConfigured(env) }, 200, NO_STORE);
    if (a === "voice" && b === "signed-url" && req.method === "GET") return signedUrl(ws, url);
    if (a !== "seance") return notFound();
    if (b === "lobby" && req.method === "GET") return json(await lobby(ws));
    if (b === "start" && req.method === "POST") return start(req, ws);
    if (b === "stop" && req.method === "POST") return stop(req, ws);
    if (b === "session" && c && req.method === "GET") return sessionView(ws, decodeURIComponent(c));
    if (b === "session" && c && req.method === "DELETE") {
      // Everything: Séance's rows, the scorecard, and the skeleton's task with its working transcript (D-168).
      const id = decodeURIComponent(c);
      if (!(await removeSession(server, ws, id))) return notFound();
      return json({ deleted: id });
    }
    if (b === "scorecard" && c && req.method === "GET") return scorecard(ws, decodeURIComponent(c));
    if (b === "fair" && req.method === "POST") {
      const body = FairBody.parse(await req.json());
      const own = await owned(ws, body.session);
      if (!own) return notFound();
      await setFairness(own.db, body.session, body.fair);
      return json({ saved: true });
    }
    if (b === "report" && req.method === "POST") {
      const body = ReportBody.parse(await req.json());
      const slot = await claimDailyTaskSlot(await server.db(), { appId: `${app.id}-reports`, workspaceId: ws, cap: REPORTS_PER_DAY });
      if (!slot.ok) return json({ error: "Thank you: we already have your reports for today. Please try again tomorrow." }, 429);
      const db = await (await deps()).db();
      const own = body.session ? await owned(ws, body.session) : undefined;
      // The note is the student's own words: emails and phone numbers are removed before it is stored (Requirement 20).
      const note = body.note?.trim() ? redact(body.note.trim()).slice(0, 300) : null;
      await addReport(db, { taskId: own?.s.taskId ?? null, screen: body.screen, reason: body.reason, note });
      return json({ saved: true }, 201);
    }
    return notFound();
  }

  return async function handle(req: Request): Promise<Response> {
    const w = server.workspace(req);
    if (!w) return json({ error: "WORKSPACE_SECRET is not set, so practice can't be tied to a visitor" }, 503);
    // The worker loop on a long-lived server; on a Worker, a drain under this request's waitUntil (D-173).
    if (o.startWorker !== false) server.kick();
    if (purges) purgeSometimes(server);
    let res: Response;
    try {
      res = await route(req, w.id, new URL(req.url));
    } catch (err) {
      if (err instanceof z.ZodError) res = json({ error: "the request is not valid", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
      else if (err instanceof PracticeRequestError) res = json({ error: err.message }, 400);
      else if (err instanceof QuestionBankError) res = json({ error: err.message, topic: err.topic ?? null }, 409);
      else {
        console.warn(`[seance] ${req.method} failed (${err instanceof Error ? err.name : "Error"})`);
        res = json({ error: "the request failed" }, 500);
      }
    }
    if (w.setCookie) res.headers.append("set-cookie", w.setCookie);
    return res;
  };
}
