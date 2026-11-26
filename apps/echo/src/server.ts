// Echo's server side: one createAppServer call gives the task and approval routes with their worker,
// and the MCP, health and dashboard handlers.
import { createAppServer } from "@ossuary/skeleton";
import { createEchoApp, EchoInputSchema } from "./domain/app.ts";
import { tools } from "./domain/tools.ts";
import { echoFakeProvider } from "./fake.ts";

export function createEchoServer(env: NodeJS.ProcessEnv = process.env) {
  return createAppServer({ app: (o) => createEchoApp(o), fakeProvider: echoFakeProvider, tools, input: EchoInputSchema, env });
}

export const server = createEchoServer();
