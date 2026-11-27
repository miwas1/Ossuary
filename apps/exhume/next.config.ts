// Next.js config for an Ossuary app: standalone output for the Dockerfile, the skeleton compiled from
// source, and the database drivers left to Node (D-35).
import path from "node:path";
import type { NextConfig } from "next";

const repoRoot = path.join(process.cwd(), "../..");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  transpilePackages: ["@ossuary/skeleton"],
  serverExternalPackages: ["@electric-sql/pglite", "pg", "exceljs", "unpdf", "pdf-lib"],
};

export default config;
