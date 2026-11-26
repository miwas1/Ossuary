// The server side: one createAppServer call gives the task and approval routes with their worker, and
// the MCP, health and dashboard handlers.
import { createAppServer } from "@ossuary/skeleton";
import { createApp, InputSchema } from "./domain/app.ts";
import { fakeProvider } from "./fake.ts";

export function createServer(env: NodeJS.ProcessEnv = process.env) {
  return createAppServer({ app: (o) => createApp(o), fakeProvider, input: InputSchema, env });
}

export const server = createServer();
