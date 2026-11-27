// The server side: one createAppServer call gives the session and approval routes with their worker, and the
// MCP (with Séance's four tools, and `run` grading a finished set of answers), health and dashboard handlers. The
// steps and Séance's own routes get their database, question bank and helplines through bindDeps; the bank follows
// the server's own provider mode, so the two can never disagree (D-168). The voice handler is mounted from it too.
import { createAppServer, type AppServer, type Provider } from "@ossuary/skeleton";
import { createApp } from "./domain/app.ts";
import { bank } from "./domain/bank.ts";
import { bindDeps, defaultDeps } from "./domain/deps.ts";
import { GradeInput } from "./domain/steps/grade.ts";
import { seanceTools } from "./domain/tools.ts";
import { fakeProvider } from "./fake.ts";

/** `provider` and `autoStart: false` are for tests: a scripted fake, and a worker the test ticks itself. */
export function createServer(env: NodeJS.ProcessEnv = process.env, opts: { provider?: () => Provider; autoStart?: boolean } = {}) {
  const server: AppServer = createAppServer({
    app: (o) => createApp(o),
    fakeProvider: opts.provider ?? fakeProvider,
    env,
    input: GradeInput,
    tools: seanceTools(),
    ...(opts.autoStart === undefined ? {} : { autoStart: opts.autoStart }),
  });
  bindDeps({ db: () => server.db(), ...defaultDeps(env), bank: () => bank(server.mode) });
  return server;
}

export const server = createServer();
