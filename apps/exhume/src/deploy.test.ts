// The deploy files agree with the code: the standalone output and the Docker image carry the fixture folders the
// demo and "Try a sample" read, and never the held-out set, gold labels or eval tasks.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import config, { RUNTIME_FIXTURES } from "../next.config.ts";
import { DEMO_FIXTURES, SAMPLE_SET } from "./domain/seed.ts";
import { FIXTURE_TODAY } from "./domain/seed-tables.ts";

const APP = path.resolve(import.meta.dirname, "..");

describe("deploy files", () => {
  it("trace exactly the fixture folders the app reads, plus the files the server needs at run time", () => {
    expect([...RUNTIME_FIXTURES].sort()).toEqual([...DEMO_FIXTURES, SAMPLE_SET].sort());
    const includes = Object.values(config.outputFileTracingIncludes ?? {}).flat();
    for (const need of ["../../packages/skeleton/src/db/migrations/**/*", "../../models.yaml", "./product.yaml", "./routing.yaml", "./THREATS.md"]) expect(includes).toContain(need);
    const excludes = Object.values(config.outputFileTracingExcludes ?? {}).flat();
    for (const never of ["./fixtures/held-out/**", "./fixtures/**/gold.json", "./evals/**"]) expect(excludes).toContain(never);
  });
  it("keep the held-out set, gold labels and eval tasks out of the Docker build context", () => {
    const ignore = fs.readFileSync(path.join(APP, "Dockerfile.dockerignore"), "utf8").split("\n").map((l) => l.trim());
    expect(ignore).toContain("apps/exhume/fixtures/*/*");
    expect(ignore).toContain("apps/exhume/fixtures/**/gold.json");
    expect(ignore).toContain("apps/exhume/evals/tasks");
    expect(ignore.filter((l) => l.startsWith("!apps/exhume/fixtures/")).map((l) => l.slice("!apps/exhume/fixtures/".length)).sort()).toEqual([...RUNTIME_FIXTURES].sort());
    // The rule re-excluding gold labels comes after the folders it re-includes.
    expect(ignore.lastIndexOf("apps/exhume/fixtures/**/gold.json")).toBeGreaterThan(Math.max(...ignore.map((l, i) => (l.startsWith("!apps/exhume/fixtures/") ? i : -1))));
  });
  it("run the container as a user that can write its blob folder", () => {
    const docker = fs.readFileSync(path.join(APP, "Dockerfile"), "utf8");
    expect(docker).toMatch(/BLOB_DIR=\/app\/data\/blobs/);
    expect(docker).toMatch(/chown -R node:node \/app/);
    expect(docker.indexOf("chown -R node:node /app")).toBeLessThan(docker.indexOf("USER node"));
  });
  it("date the demo by the day the quotes were written for", () => {
    for (const rel of [...DEMO_FIXTURES, SAMPLE_SET]) expect((JSON.parse(fs.readFileSync(path.join(APP, "fixtures", rel, "gold.json"), "utf8")) as { today: string }).today).toBe(FIXTURE_TODAY);
  });
});
