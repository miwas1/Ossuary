// Next.js config for an Ossuary app: standalone output for the Dockerfile, the skeleton compiled from
// source, and the database drivers left to Node (D-35).
//
// The standalone output must carry the files the server reads at run time, which the bundler can't see: the
// skeleton's migrations, the root models.yaml, this app's product, routing and threat files, its Skill, and the
// fixture folders the demo and the sample set are built from (src/domain/seed.ts). It must not carry the held-out
// eval set, any gold labels or eval tasks, or the test files.
import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.join(process.cwd(), "../..");

/** The fixture folders the running app reads: DEMO_FIXTURES and SAMPLE_SET in src/domain/seed.ts. */
export const RUNTIME_FIXTURES = ["core/core-001", "core/core-003", "core/core-006", "safety/safety-003"];
/** Every other fixture folder, listed one by one (a negated glob doesn't exclude reliably here). */
const otherFixtures = ["core", "safety", "held-out"].flatMap((set) => {
  const dir = path.join(process.cwd(), "fixtures", set);
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => `${set}/${f}`).filter((f) => !RUNTIME_FIXTURES.includes(f)) : [];
});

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
      // The quotes and their scripted extractions; never gold.json.
      ...RUNTIME_FIXTURES.flatMap((f) => [`./fixtures/${f}/*.{pdf,eml,xlsx,csv}`, `./fixtures/${f}/*.extract.json`]),
    ],
  },
  outputFileTracingExcludes: {
    "/*": [
      "./fixtures/held-out/**",
      ...otherFixtures.map((f) => `./fixtures/${f}/**`),
      "./fixtures/**/gold.json",
      "./evals/**",
      "./scripts/**",
      "./src/**/*.test.ts",
      "./src/**/*.test.tsx",
      "./src/**/__tests__/**",
      "./.blobs*/**",
    ],
  },
  turbopack: { root: repoRoot },
  transpilePackages: ["@ossuary/skeleton"],
  serverExternalPackages: ["@electric-sql/pglite", "pg", "exceljs", "unpdf", "pdf-lib"],
};

export default config;
