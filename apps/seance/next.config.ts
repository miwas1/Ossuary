// Next.js config for an Ossuary app: standalone output for the Dockerfile, the skeleton compiled from
// source, and the database drivers left to Node (D-35).
//
// The standalone output must carry the files the server reads at run time, which the bundler can't see: the
// skeleton's migrations, the root models.yaml, this app's product, routing and threat files, its Skill, and its
// syllabus, verified question bank and helplines under data/. It must not carry eval tasks or test files (D-171).
import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.join(process.cwd(), "../..");
/** `pnpm cf:build` sets this for the Cloudflare Workers build (D-173). */
const workers = process.env.OSSUARY_TARGET === "workers";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    "/*": [
      "../../packages/skeleton/src/db/migrations/**/*",
      "../../packages/skeleton/src/gateway/fixtures/token-counts.json",
      "../../models.yaml",
      "./product.yaml",
      "./routing.yaml",
      "./THREATS.md",
      "./skills/**/*",
      "./data/**/*",
    ],
  },
  outputFileTracingExcludes: {
    "/*": [
      "./evals/**",
      "./scripts/**",
      "./src/**/*.test.ts",
      "./src/**/*.test.tsx",
      "./src/**/__tests__/**",
    ],
  },
  turbopack: {
    root: repoRoot,
    // The Cloudflare Workers build (`pnpm cf:build`, D-173) can't carry sharp, a native module (the Images binding
    // resizes there), and has no use for PGlite (Hyperdrive always supplies DATABASE_URL), so both resolve to stubs.
    ...(workers ? { resolveAlias: { sharp: "../../packages/skeleton/src/workers/sharp-stub.ts", "@electric-sql/pglite": "../../packages/skeleton/src/workers/pglite-stub.ts" } } : {}),
  },
  transpilePackages: ["@ossuary/skeleton"],
  serverExternalPackages: [...(workers ? [] : ["@electric-sql/pglite"]), "pg"],
};

export default config;
