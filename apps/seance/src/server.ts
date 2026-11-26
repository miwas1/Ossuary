// The server side: one createAppServer call gives the session and approval routes with their worker, and the
// MCP, health and dashboard handlers. The voice handler is mounted from this server in spec 05, group 6.
import { createAppServer } from "@ossuary/skeleton";
import { createApp } from "./domain/app.ts";
import { fakeProvider } from "./fake.ts";
export function createServer(env: NodeJS.ProcessEnv = process.env) {
  return createAppServer({ app: (o) => createApp(o), fakeProvider, env });
}
export const server = createServer();
