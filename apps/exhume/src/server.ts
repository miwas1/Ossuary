// The server side: one createAppServer call gives the task and approval routes with their worker, and the MCP,
// health and dashboard handlers. The steps get their database and blob store through bindDeps.
import { createAppServer, type AppServer } from "@ossuary/skeleton";
import { createApp } from "./domain/app.ts";
import { bindDeps, blobsFromEnv, fixturesFromEnv } from "./domain/deps.ts";
import { ComparisonInput } from "./domain/schemas.ts";
import { exhumeTools } from "./domain/tools.ts";
import { fakeProvider } from "./fake.ts";

export function createServer(env: NodeJS.ProcessEnv = process.env) {
  const server: AppServer = createAppServer({ app: (o) => createApp(o), fakeProvider, input: ComparisonInput, env, tools: exhumeTools(() => server) });
  bindDeps({ db: () => server.db(), blobs: blobsFromEnv(env), fixturesDir: fixturesFromEnv(env) });
  return server;
}
export const server = createServer();
