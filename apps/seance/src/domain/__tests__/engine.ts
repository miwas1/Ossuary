// A harness for the engine tests (not shipped; the bone count skips __tests__/): a real server on PGlite with the
// fake provider, Séance's own routes called directly, and a scripted model whose behaviour a test can change.
import { createFakeProvider, type FakeOutcome, type FakeScript, type ProviderRequest } from "@ossuary/skeleton";
import { script as baseScript } from "../../fake.ts";
import { createServer } from "../../server.ts";
import { createApi } from "../api.ts";
import type { Bank } from "../bank.ts";
import type { Helplines } from "../crisis.ts";
import { bindDeps, defaultDeps, deps } from "../deps.ts";
import { FEEDBACK_MARKER } from "../prompts-session.ts";
import type { Question } from "../schemas.ts";
import { getSession } from "../store/index.ts";

export interface Behaviour {
  /** Text the feedback model returns instead of the script's. */
  feedback?: string;
  /** A function called with each request; a returned outcome replaces the script's. */
  intercept?: (req: ProviderRequest) => FakeOutcome | undefined;
}

export function makeEngine(o: { bank?: Bank; helplines?: Helplines; demo?: boolean; now?: () => Date } = {}) {
  const env = { NODE_ENV: "test", OSSUARY_PROVIDER: "fake", WORKSPACE_SECRET: "test-workspace-secret-0123456789", OSSUARY_MCP_KEY: "test-key-0123456789", DEMO_MODE: o.demo === false ? "false" : "true" } as NodeJS.ProcessEnv;
  const behaviour: Behaviour = {};
  /** Changeable between calls: the helplines file a person would fill in. */
  const state: { helplines: Helplines | undefined } = { helplines: o.helplines };
  const script: FakeScript = (req, n) => {
    const hit = behaviour.intercept?.(req);
    if (hit) return hit;
    const system = req.segments.find((s) => s.kind === "system")?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
    if (behaviour.feedback !== undefined && system.startsWith(FEEDBACK_MARKER)) return { kind: "ok", text: behaviour.feedback };
    return (baseScript as (r: ProviderRequest, n: number) => FakeOutcome)(req, n);
  };
  const server = createServer(env, { provider: () => createFakeProvider(script, { chunk: 7 }), autoStart: false });
  const bind = () =>
    bindDeps({
      db: () => server.db(),
      ...defaultDeps(env),
      ...(o.bank ? { bank: () => o.bank! } : {}),
      helplines: () => state.helplines ?? defaultDeps(env).helplines(),
      ...(o.now ? { now: o.now } : {}),
    });
  bind();
  const api = createApi(server, { startWorker: false });

  /** One visitor: keeps its workspace cookie across calls. */
  function visitor() {
    let cookie = "";
    async function call(method: string, path: string, body?: unknown): Promise<Response> {
      const res = await api(new Request(`http://localhost${path}`, { method, headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0]!;
      return res;
    }
    const json = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      return { status: res.status, body: (await res.json()) as T };
    };
    /** One text turn: the streamed deltas joined, and the final event. */
    async function chat(session: string, text: string, requestId?: string) {
      const res = await call("POST", "/api/chat", { session, text, requestId });
      if (res.status !== 200) return { status: res.status, reply: "", deltas: [] as string[], done: undefined as Record<string, unknown> | undefined, error: undefined as string | undefined };
      const raw = await res.text();
      const deltas: string[] = [];
      let done: Record<string, unknown> | undefined;
      let error: string | undefined;
      for (const block of raw.split("\n\n").filter(Boolean)) {
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = JSON.parse(/^data: (.+)$/m.exec(block)![1]!) as Record<string, unknown>;
        if (event === "done") done = data;
        else if (event === "error") error = String(data.error);
        else deltas.push(String(data.delta));
      }
      return { status: 200, reply: deltas.join(""), deltas, done, error };
    }
    async function start(over: Record<string, unknown> = {}) {
      const r = await json<{ session: string; opening: string }>("POST", "/api/seance/start", { exam: "waec", subject: "mathematics", topics: "surprise", mode: "text", ...over });
      if (r.status !== 201) throw new Error(`start answered ${r.status}: ${JSON.stringify(r.body)}`);
      return r.body;
    }
    return { call, json, chat, start };
  }

  async function db() {
    return (await deps()).db();
  }
  /** The question the session is waiting on. */
  async function current(session: string): Promise<Question> {
    const s = (await getSession(await db(), session))!;
    return (await deps()).bank().get(s.currentQuestionId!);
  }
  const right = (q: Question) => q.key;
  const wrong = (q: Question) => (q.kind === "mcq" ? (["A", "B", "C", "D"].find((l) => l !== q.key) ?? "A") : String(Number(q.key) + 1));
  /** Let the background `plan` jobs run, as the worker would. */
  async function drain() {
    for (let i = 0; i < 20 && (await server.worker().tick()); i++);
  }
  return { server, api, env, behaviour, state, visitor, db, current, right, wrong, drain, bind };
}
