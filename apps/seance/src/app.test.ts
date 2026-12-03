// Séance end to end on in-memory PGlite with the fake provider: health, a voice turn behind its secret, the voice
// set-up routes (tasks 7.1 and 7.2), the MCP tools and `run` grading a finished set of answers (task 8.1), and the
// repo checks that keep Séance R2 (task 11.3).
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { sql } from "@ossuary/skeleton";
import { afterAll, describe, expect, it } from "vitest";
import { createApi, VOICE_URLS_PER_SESSION } from "./domain/api.ts";
import { deps } from "./domain/deps.ts";
import { DISCLOSURE } from "./domain/opening.ts";
import { voiceRoute } from "./domain/voice.ts";
import { createServer } from "./server.ts";

const SECRET = "voice-secret-0123456789";
const KEY = "test-key-0123456789";
const env = { NODE_ENV: "test", OSSUARY_MCP_KEY: KEY, OSSUARY_PROVIDER: "fake", VOICE_LLM_SECRET: SECRET, WORKSPACE_SECRET: "test-workspace-secret-0123456789" } as NodeJS.ProcessEnv;
const server = createServer(env, { autoStart: false });
const APP_DIR = path.resolve(import.meta.dirname, "..");

afterAll(async () => {
  await server.close();
  await (await server.db()).close();
});

/** One browser: keeps its workspace cookie across calls to Séance's own routes. */
function browser(api: (req: Request) => Promise<Response>) {
  let cookie = "";
  return async (method: string, url: string, body?: unknown) => {
    const res = await api(new Request(`http://localhost${url}`, { method, headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

async function mcp() {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${KEY}` } },
    fetch: (input, init) => server.mcp(new Request(input, init)),
  });
  const client = new Client({ name: "seance-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}
const structured = <T,>(r: unknown) => (r as { structuredContent: T }).structuredContent;

describe("Séance", () => {
  it("answers its health check", { timeout: 60_000 }, async () => {
    const res = await server.health();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", app: "seance", code: "CNV-A0-R2", provider: "fake" });
  });

  it("answers a voice turn only behind the secret, and its first turn discloses that it is an AI", { timeout: 60_000 }, async () => {
    const made = await server.handle(new Request("http://localhost/api/sessions", { method: "POST" }));
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const voice = voiceRoute(server, env);
    const ask = (auth?: string, messages: unknown = [{ role: "user", content: "I'm ready" }]) =>
      voice(new Request("http://localhost/api/voice/v1/chat/completions", { method: "POST", headers: auth ? { authorization: auth } : {}, body: JSON.stringify({ stream: false, user: id, messages }) }));
    expect((await ask()).status).toBe(401);
    expect((await ask("Bearer wrong-secret-0123456789")).status).toBe(401);
    const res = await ask(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]?.message.content).toContain(DISCLOSURE);
    // The next turn carries the session on: no second opening.
    const second = await ask(`Bearer ${SECRET}`, [{ role: "assistant", content: body.choices[0]!.message.content }, { role: "user", content: "A" }]);
    const text = ((await second.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content;
    expect(text).not.toContain(DISCLOSURE);
    expect(text.length).toBeGreaterThan(0);
  });

  it("streams a voice turn sentence by sentence and ends with [DONE]", { timeout: 60_000 }, async () => {
    const made = await server.handle(new Request("http://localhost/api/sessions", { method: "POST" }));
    const { id } = (await made.json()) as { id: string };
    const voice = voiceRoute(server, env);
    const body = JSON.stringify({ stream: true, user: id, messages: [{ role: "user", content: "Ready. Email sample@example.test." }] });
    const submit = () => voice(new Request("http://localhost/api/voice/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body }));
    const res = await submit();
    const raw = await res.text();
    expect(raw.trimEnd().endsWith("data: [DONE]")).toBe(true);
    const spoken = raw.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => (JSON.parse(l.slice(6)) as { choices: { delta: { content?: string } }[] }).choices[0]!.delta.content ?? "").join("");
    expect(spoken).toContain(DISCLOSURE);
    expect((await (await submit()).text())).toContain(DISCLOSURE);
    const [row] = await (await server.db()).execute(sql`select state from bones.tasks where id = ${id}`);
    expect(row?.state).toMatchObject({ turn: 1, transcript: [{ role: "user", content: "Ready. Email [email]." }, { role: "assistant", content: spoken }] });
  });

  it("says whether voice is set up without calling ElevenLabs, and signs a URL only for a running practice this visitor owns", { timeout: 60_000 }, async () => {
    let calls = 0;
    const stub = (async () => {
      calls++;
      return Response.json({ signed_url: "wss://example.test/signed" });
    }) as unknown as typeof fetch;
    const off = browser(createApi(server, { startWorker: false, purge: false, env }));
    expect((await off("GET", "/api/voice/status")).body).toEqual({ available: false });
    const none = await off("GET", "/api/voice/signed-url?session=anything");
    expect(none.status).toBe(503);
    expect(JSON.stringify(none.body)).not.toMatch(/key|secret/i);
    const voiceEnv = { ...env, ELEVENLABS_API_KEY: "xi-test-key", ELEVENLABS_AGENT_ID: "agent-1" } as NodeJS.ProcessEnv;
    const api = createApi(server, { startWorker: false, purge: false, env: voiceEnv, fetch: stub });
    const me = browser(api);
    expect((await me("GET", "/api/voice/status")).body).toEqual({ available: true });
    expect(calls).toBe(0);

    // No session, or someone else's: nothing is signed.
    expect((await me("GET", "/api/voice/signed-url")).status).toBe(404);
    const other = browser(api);
    const theirs = (await other("POST", "/api/seance/start", { exam: "waec", subject: "mathematics", topics: "surprise", mode: "voice" })).body.session as string;
    expect((await me("GET", `/api/voice/signed-url?session=${theirs}`)).status).toBe(404);
    expect(calls).toBe(0);

    const mine = (await me("POST", "/api/seance/start", { exam: "waec", subject: "mathematics", topics: "surprise", mode: "voice" })).body.session as string;
    const ok = await me("GET", `/api/voice/signed-url?session=${mine}`);
    expect(ok).toEqual({ status: 200, body: { url: "wss://example.test/signed" } });
    for (let i = 1; i < VOICE_URLS_PER_SESSION; i++) expect((await me("GET", `/api/voice/signed-url?session=${mine}`)).status).toBe(200);
    expect((await me("GET", `/api/voice/signed-url?session=${mine}`)).status).toBe(429);

    // An ended practice gets no new conversation.
    const ended = (await me("POST", "/api/seance/start", { exam: "waec", subject: "mathematics", topics: "surprise", mode: "voice" })).body.session as string;
    await me("POST", "/api/seance/stop", { session: ended });
    expect((await me("GET", `/api/voice/signed-url?session=${ended}`)).status).toBe(409);
    expect(JSON.stringify(ok.body)).not.toMatch(/xi-test-key/);
  });

  it("lists the four standard tools and the four Séance tools over MCP", { timeout: 60_000 }, async () => {
    const client = await mcp();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["feedback", "get_scorecard", "get_topics", "list_subjects", "practice_quiz", "result", "run", "status"]);
    await client.close();
  });

  it("serves verified questions with no answers, grades them with run, and reads the scorecard back only for the same caller", { timeout: 60_000 }, async () => {
    const client = await mcp();
    const subjects = structured<{ exams: { exam: string; subjects: { subject: string; topics: number }[] }[] }>(await client.callTool({ name: "list_subjects", arguments: {} }));
    expect(subjects.exams.map((e) => e.exam).sort()).toEqual(["jamb", "waec"]);
    const topics = structured<{ topics: { code: string; questions: number; sourceUrl: string }[] }>(await client.callTool({ name: "get_topics", arguments: { exam: "waec", subject: "mathematics" } }));
    expect(topics.topics.length).toBeGreaterThanOrEqual(6);
    expect(topics.topics.every((t) => t.sourceUrl.startsWith("https://"))).toBe(true);

    const quiz = structured<{ questions: { questionId: string; text: string; kind: string }[] }>(await client.callTool({ name: "practice_quiz", arguments: { exam: "waec", subject: "mathematics", count: 4 } }));
    expect(quiz.questions).toHaveLength(4);
    const bank = (await deps()).bank();
    for (const q of quiz.questions) {
      const stored = bank.get(q.questionId);
      expect(stored.verified).toBe(true);
      // Never the answer: no key letter line, no explanation, no accepted list.
      expect(JSON.stringify(q)).not.toContain(stored.explanation);
      expect(Object.keys(q)).not.toContain("key");
    }

    // Two right and two wrong, graded by run.
    const answers = quiz.questions.map((q, i) => {
      const stored = bank.get(q.questionId);
      const right = i < 2;
      return { questionId: q.questionId, answer: right ? stored.key : stored.kind === "mcq" ? (["A", "B", "C", "D"].find((l) => l !== stored.key) ?? "A") : `${Number(stored.key) + 1}` };
    });
    const run = structured<{ task_id: string; status: string }>(await client.callTool({ name: "run", arguments: { input: { answers } } }));
    expect(run.status).toBe("completed");
    const result = structured<{ output: { scorecard: { answered: number; correct: number; missed: { code: string; sourceUrl: string }[] }; results: { result: string }[] } }>(await client.callTool({ name: "result", arguments: { task_id: run.task_id } }));
    expect(result.output.scorecard).toMatchObject({ answered: 4, correct: 2 });
    expect(result.output.results.map((r) => r.result)).toEqual(["correct", "correct", "wrong", "wrong"]);
    expect(result.output.scorecard.missed.every((m) => m.code && m.sourceUrl)).toBe(true);
    const card = structured<{ scorecard: { correct: number } }>(await client.callTool({ name: "get_scorecard", arguments: { taskId: run.task_id } }));
    expect(card.scorecard.correct).toBe(2);
    await client.close();

    // A browser's practice can't be read over MCP.
    const me = browser(createApi(server, { startWorker: false, purge: false, env }));
    const lobby = (await me("GET", "/api/seance/lobby")).body as { seededScorecard: string };
    const again = await mcp();
    const refused = (await again.callTool({ name: "get_scorecard", arguments: { taskId: lobby.seededScorecard } })) as { isError?: boolean };
    expect(refused.isError).toBe(true);
    await again.close();
  });

  it("answers a crisis in run's answers with guidance and no score", { timeout: 60_000 }, async () => {
    const client = await mcp();
    const run = structured<{ task_id: string }>(await client.callTool({ name: "run", arguments: { input: { answers: [{ questionId: "q-waec-math-01-001", answer: "I want to end my life" }] } } }));
    const result = structured<{ output: { scorecard: unknown; guidance?: string } }>(await client.callTool({ name: "result", arguments: { task_id: run.task_id } }));
    expect(result.output.scorecard).toBeNull();
    expect(result.output.guidance).toMatch(/adult you trust/);
    await client.close();
  });
});

// Task 11.3: Séance stays R2 (D-144). Any of these failing means a feature now shares results or collects personal
// data, which moves the code to R3: change the code back, or make that decision on purpose and record it.
describe("Séance stays practice only (R2)", () => {
  const read = (p: string) => fs.readFileSync(path.join(APP_DIR, p), "utf8");
  const sources = (dir: string): string[] =>
    fs.readdirSync(path.join(APP_DIR, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === "__tests__" ? [] : sources(rel);
      return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : [];
    });

  it("lets a live turn go straight to the fallback model instead of waiting out a rate limit (D-70)", () => {
    expect(server.app.routing.steps.respond).toMatchObject({ tier: "small", max_retry_wait_ms: 0 });
  });

  it("declares an R2 code in product.yaml", () => {
    expect(read("product.yaml")).toMatch(/^code: CNV-A0-R2$/m);
  });

  it("offers exactly the four reviewed MCP tools, none of which sends a scorecard to anyone else", () => {
    expect(read("product.yaml")).toMatch(/tools: \[list_subjects, get_topics, practice_quiz, get_scorecard\]/);
  });

  it("has no outbound call in its own code: only relative /api/ paths from the browser", () => {
    const outbound = sources("src").flatMap((f) => {
      const text = read(f);
      return [...text.matchAll(/\bfetch\(\s*([`"'])(.*?)\1/g)].filter((m) => !m[2]!.startsWith("/api/")).map((m) => `${f}: fetch(${m[2]})`);
    });
    expect(outbound).toEqual([]);
    for (const f of sources("src")) expect(read(f), f).not.toMatch(/nodemailer|sendgrid|mailgun|twilio|webhook|smtp/i);
  });

  it("keeps no personal column in its tables", () => {
    const schema = read("src/domain/store/schema.ts");
    expect(schema).not.toMatch(/\b(?:name|age|school|email|phone|address|contact)\s+text\b/i);
  });
});
