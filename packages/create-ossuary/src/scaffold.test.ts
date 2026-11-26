// create-ossuary (02-skeleton-complete Requirement 22): the pure file map, the refusals and the writer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseArgs, write } from "./index.ts";
import { scaffold } from "./scaffold.ts";
import { VERSIONS } from "./templates.ts";

const base = { name: "epitaph", code: "GEN-A1-R1", purpose: "writes a short, funny epitaph for a retired piece of software", samples: ["Windows XP", "Flash Player", "Google Reader", "a fax machine", "Clippy"] };

describe("scaffold (Requirement 22)", () => {
  it("writes every file a GEN app needs, under apps/ or examples/", () => {
    const { dir, files } = scaffold(base);
    expect(dir).toBe("apps/epitaph");
    expect(scaffold({ ...base, example: true }).dir).toBe("examples/epitaph");
    for (const f of [
      "package.json",
      "tsconfig.json",
      "next.config.ts",
      "turbo.json",
      "product.yaml",
      "routing.yaml",
      "prompts/generate.md",
      "prompts/rubric.md",
      "skills/epitaph-style/SKILL.md",
      "evals/eval.config.ts",
      "src/domain/app.ts",
      "src/fake.ts",
      "src/server.ts",
      "src/app/api/mcp/route.ts",
      "src/app/api/health/route.ts",
      "src/app/bones/page.tsx",
      "src/app.test.ts",
      "README.md",
      "Dockerfile",
    ]) {
      expect(files.has(f), f).toBe(true);
    }
    expect([...files.keys()].filter((f) => f.startsWith("evals/tasks/core/"))).toHaveLength(5);
    expect([...files.keys()].some((f) => f.endsWith("thresholds.yaml"))).toBe(false); // D-97
    expect(files.has("THREATS.md")).toBe(false);
  });

  it("fills product.yaml, routing.yaml and the seed tasks from the options", () => {
    const { files } = scaffold(base);
    const product = parse(files.get("product.yaml")!) as Record<string, unknown>;
    expect(product).toMatchObject({ id: "epitaph", name: "Epitaph", code: "GEN-A1-R1", interfaces: { skills: ["epitaph-style"] } });
    expect(parse(files.get("routing.yaml")!)).toEqual({
      steps: { generate: { tier: "small", effort: "low", max_output_tokens: 300 }, evaluate: { tier: "mid", effort: "low", role: "judge", max_output_tokens: 300 } },
    });
    expect(parse(files.get("evals/tasks/core/core-002.yaml")!)).toMatchObject({ id: "core-002", input: { subject: "Flash Player" } });
    expect(files.get("prompts/generate.md")).toContain("writes a short, funny epitaph for a retired piece of software");
    const turbo = JSON.parse(files.get("turbo.json")!) as { tasks: Record<string, { inputs: string[] }> };
    expect(turbo.tasks.test!.inputs).toEqual(["$TURBO_DEFAULT$", "product.yaml", "routing.yaml", "evals/**"]);
  });

  it("writes THREATS.md for R2 and R3, and an A0 release target", () => {
    expect(scaffold({ ...base, code: "GEN-A1-R2" }).files.get("THREATS.md")).toMatch(/OWASP/);
    expect(scaffold({ ...base, code: "EXT-A2-R3" }).files.has("THREATS.md")).toBe(true);
    expect(parse(scaffold({ ...base, code: "GEN-A0-R1" }).files.get("product.yaml")!)).toMatchObject({ release: { threshold: 0.5 } });
    expect(scaffold({ ...base, code: "EXT-A2-R1" }).files.get("src/domain/app.ts")).toMatch(/quarantine\(ctx/);
  });

  it("writes a multi-stage, non-root Dockerfile with a health check", () => {
    const docker = scaffold({ ...base, example: true }).files.get("Dockerfile")!;
    expect(docker.match(/^FROM /gm)).toHaveLength(3);
    expect(docker).toMatch(/\.next\/standalone/);
    expect(docker).toMatch(/^USER node$/m);
    expect(docker).toMatch(/^HEALTHCHECK .*\/api\/health/m);
    expect(docker).toMatch(/CMD \["node", "examples\/epitaph\/server\.js"\]/);
  });

  it.each([
    [{ ...base, name: "Bad_Name" }, /kebab-case/],
    [{ ...base, code: "GEN-A1-R4" }, /R4/],
    [{ ...base, code: "CNV-A0-R2" }, /isn't built yet/],
    [{ ...base, code: "nope" }, /archetype/],
    [{ ...base, purpose: " " }, /--purpose is required/],
  ])("refuses %o", (opts, re) => {
    expect(() => scaffold(opts)).toThrow(re);
  });

  it("pins the same versions as Echo", () => {
    const echo = JSON.parse(fs.readFileSync(new URL("../../../apps/echo/package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const all = { ...echo.dependencies, ...echo.devDependencies };
    for (const [pkg, v] of Object.entries(VERSIONS)) expect(all[pkg], pkg).toBe(v);
  });
});

describe("the CLI", () => {
  it("parses its flags", () => {
    expect(parseArgs(["epitaph", "--code", "GEN-A1-R1", "--example", "--purpose", "p", "--samples", "a|b"])).toMatchObject({ name: "epitaph", code: "GEN-A1-R1", example: true, purpose: "p", samples: ["a", "b"] });
    expect(() => parseArgs(["x"])).toThrow(/--code is required/);
    expect(() => parseArgs(["x", "--wat"])).toThrow(/unknown flag/);
  });

  it("writes the files and refuses an existing folder", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "create-ossuary-"));
    const { dir, count } = write(root, { ...base, example: true });
    expect(dir).toBe("examples/epitaph");
    expect(fs.readdirSync(path.join(root, dir, "evals/tasks/core"))).toHaveLength(5);
    expect(count).toBe(scaffold({ ...base, example: true }).files.size);
    expect(() => write(root, { ...base, example: true })).toThrow(/already exists/);
  });
});
