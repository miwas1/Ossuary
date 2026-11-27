// Can this server serve? (D-120, D-121.) A deployment missing a setting it needs answers 503 on its routes
// and its health check, so a host's health probe sees the problem instead of a site that looks up but
// refuses every request, spends without a cap, or keeps its data in memory. Pure: it reads only `env`.

/** Allows in-memory PGlite under NODE_ENV=production, for a throwaway demo that may lose its data. */
export const ALLOW_MEMORY_DB = "OSSUARY_ALLOW_MEMORY_DB";

/** Why this server can't serve, in words for the operator (never a value), or undefined when it can. */
export function servingProblem(env: NodeJS.ProcessEnv, mode: "fake" | "live"): string | undefined {
  if (mode === "live" && !env.WORKSPACE_SECRET) return "WORKSPACE_SECRET is not set, so tasks can't be tied to a visitor";
  if (mode === "live") {
    if (!env.DAILY_SPEND_CAP_USD) return "DAILY_SPEND_CAP_USD is not set, so live model spend would have no daily cap";
    if (!(Number(env.DAILY_SPEND_CAP_USD) > 0)) return "DAILY_SPEND_CAP_USD must be a positive number of US dollars";
  }
  // `next build` also runs with NODE_ENV=production; only a running server needs its database.
  const serving = env.NODE_ENV === "production" && env.NEXT_PHASE !== "phase-production-build";
  if (serving && !env.DATABASE_URL && !/^(1|true|yes)$/i.test(env[ALLOW_MEMORY_DB] ?? "")) {
    return `DATABASE_URL is not set, so this production server would keep its data in memory and lose it on restart (set ${ALLOW_MEMORY_DB}=true to allow that)`;
  }
  return undefined;
}
