// The server side: one createAppServer call gives the task and approval routes with their worker, and the MCP,
// health and dashboard handlers. The steps get their database and blob store through bindDeps. Exhume adds the
// signer for the approval links its MCP tool hands out, and whether the background retention purge runs.
import { randomBytes } from "node:crypto";
import { createAppServer } from "@ossuary/skeleton";
import { createApp } from "./domain/app.ts";
import { draftLinks } from "./domain/clarify-flow.ts";
import { bindDeps, blobsFromEnv, fixturesFromEnv } from "./domain/deps.ts";
import { ComparisonInput } from "./domain/schemas.ts";
import { exhumeTools, type ToolServer } from "./domain/tools.ts";
import { fakeCanRead, fakeProvider } from "./fake.ts";

export interface ExhumeServer extends ToolServer {
  /** True when the routes may run the retention purge in the background (off under NODE_ENV=test). */
  readonly purges: boolean;
}

export function createServer(env: NodeJS.ProcessEnv = process.env): ExhumeServer {
  // Exhume's own errors carry a message written for the visitor ("this file type isn't supported"), so the task view
  // shows it; any other failure shows only its class and a fixed sentence.
  const visibleErrors = ["UnsupportedFileError", "FileTooLargeError", "FixtureError", "ExtractionUnavailableError"];
  const base = createAppServer({ app: (o) => createApp(o), fakeProvider, input: ComparisonInput, env, tools: exhumeTools(() => server), visibleErrors });
  // Links are signed with WORKSPACE_SECRET, like the cookie (with a key of their own). On the fake provider with no
  // secret, a key for this process only, as the skeleton does for cookies (D-120): links then end with the process.
  const secret = env.WORKSPACE_SECRET || (base.mode === "fake" ? randomBytes(32).toString("base64url") : undefined);
  const server: ExhumeServer = Object.assign(base, {
    links: secret ? draftLinks(secret) : undefined,
    // The site's public origin makes approval links absolute: PUBLIC_URL (set it on Lambda or Workers), or the
    // RENDER_EXTERNAL_URL Render sets. Without either, an approval link is a path on the site.
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL)?.replace(/\/+$/, "") || undefined,
    canRead: base.mode === "fake" ? fakeCanRead : undefined,
    purges: env.NODE_ENV !== "test",
  });
  bindDeps({ db: () => server.db(), blobs: blobsFromEnv(env), fixturesDir: fixturesFromEnv(env) });
  return server;
}
export const server = createServer();
