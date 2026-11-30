// What `@electric-sql/pglite` resolves to in a Cloudflare Workers build (D-173). A Worker always reaches Postgres
// through Hyperdrive (DATABASE_URL), and PGlite's WebAssembly build would add megabytes and code a Worker may not run.
// drizzle-orm/pglite imports `PGlite` and `types` at load time, so both exist; neither is ever used on a Worker.
export class PGlite {
  constructor() {
    throw new Error("PGlite is not available on Cloudflare Workers; bind Hyperdrive so DATABASE_URL is set");
  }
}

/** The Postgres type OIDs drizzle-orm/pglite reads when it builds its session. */
export const types = { TIMESTAMP: 1114, TIMESTAMPTZ: 1184, INTERVAL: 1186, DATE: 1082 } as const;
