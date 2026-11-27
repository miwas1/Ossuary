// Boundary lint bypasses from the review: package aliases, createRequire and module.require, non-constant
// imports, absolute paths, paths into node_modules and `#` subpath imports (Requirement 7, MODEL-01, ARCH-02).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aliasViolations, checkFile, findImports, packageAliases, resolveImportsField, type CheckContext } from "../lib/boundaries.ts";
import { lintBoundaries } from "../lint-boundaries.ts";

const ctx: CheckContext = { skeletonExports: [".", "./ui", "./costumes.css"] };
const APP = "apps/exhume/src/domain/x.ts";
const PROVIDER = "packages/skeleton/src/gateway/providers/x.ts";
const rules = (file: string, text: string, c: CheckContext = ctx) => checkFile(file, text, c).map((v) => v.rule);

describe("boundary lint: following imports back to what they load", () => {
  it("folds constant specifiers and reports the rest", () => {
    const found = findImports(APP, `const a = "open"; const b = a + "ai"; await import(b); await import(process.env.X!); require(\`@anthropic-ai/\${"sdk"}\`);`);
    expect(found).toEqual([
      { specifier: "openai", line: 1, constant: true },
      { specifier: "process.env.X!", line: 1, constant: false },
      { specifier: "@anthropic-ai/sdk", line: 1, constant: true },
    ]);
    // A name declared twice isn't folded.
    expect(findImports(APP, `{ const a = "x"; } { const a = "openai"; } await import(a);`)[0]).toMatchObject({ constant: false });
  });

  it("reports a non-constant import or require outside the providers and the allowed loaders", () => {
    const text = `const name = String(Math.random());\nawait import(name);\nrequire(name);`;
    expect(rules(APP, text)).toEqual(["dynamic-import", "dynamic-import"]);
    expect(rules("packages/skeleton/src/harness/x.ts", text)).toEqual(["dynamic-import", "dynamic-import"]);
    expect(rules(PROVIDER, text)).toEqual([]);
    expect(rules("packages/skeleton/src/evals/run.ts", text)).toEqual([]);
  });

  it("follows createRequire, module.require and process.mainModule.require", () => {
    expect(rules(APP, `import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nconst again = req;\nagain("openai");`)).toEqual(["model-vendor-sdk"]);
    expect(rules(APP, `import * as m from "node:module";\nm.createRequire(import.meta.url)("@anthropic-ai/sdk");`)).toEqual(["model-vendor-sdk"]);
    expect(rules(APP, `process.mainModule!.require("openai");`)).toEqual(["model-vendor-sdk"]);
    expect(rules(PROVIDER, `module.require("openai");`)).toEqual([]);
    // createRequire's own argument is not an import.
    expect(rules(APP, `import { createRequire } from "node:module";\nexport const r = createRequire(import.meta.url);`)).toEqual([]);
  });

  it("reports absolute paths and file URLs into the skeleton from an app", () => {
    expect(rules(APP, `import { runTask } from "/home/x/Ossuary/packages/skeleton/src/harness/run-task.ts";`)).toEqual(["skeleton-internals"]);
    expect(rules(APP, `await import("file:///C:/r/packages/skeleton/src/index.ts");`)).toEqual(["skeleton-internals"]);
    expect(rules("scripts/x.ts", `import "/home/x/Ossuary/packages/skeleton/src/index.ts";`)).toEqual([]);
  });

  it("reports a vendor SDK loaded by a path into node_modules", () => {
    expect(rules(APP, `import OpenAI from "../../node_modules/openai/index.mjs";`)).toEqual(["model-vendor-sdk"]);
    expect(rules(APP, `import x from "/repo/node_modules/.pnpm/openai@7/node_modules/openai/index.js";`)).toEqual(["model-vendor-sdk"]);
    expect(rules(PROVIDER, `import OpenAI from "../../../node_modules/openai/index.mjs";`)).toEqual([]);
  });

  it("follows package aliases to the package they install", () => {
    const withAlias: CheckContext = { ...ctx, aliases: new Map([["oai", "openai"]]) };
    expect(rules(APP, `import OpenAI from "oai";`, withAlias)).toEqual(["model-vendor-sdk"]);
    expect(rules(PROVIDER, `import OpenAI from "oai";`, withAlias)).toEqual([]);
  });

  it("follows # subpath imports through package.json imports", () => {
    const resolveSubpath = (_file: string, spec: string) =>
      spec === "#sk/run" ? ["./packages/skeleton/src/harness/run-task.ts"] : spec === "#llm" ? ["openai"] : spec === "#ok" ? ["./apps/exhume/src/ok.ts"] : null;
    const c: CheckContext = { ...ctx, resolveSubpath };
    expect(rules(APP, `import { runTask } from "#sk/run";`, c)).toEqual(["skeleton-internals"]);
    expect(rules(APP, `import OpenAI from "#llm";`, c)).toEqual(["model-vendor-sdk"]);
    expect(rules(APP, `import ok from "#ok";`, c)).toEqual([]);
    expect(rules(APP, `import x from "#unmapped";`, c)).toEqual(["skeleton-internals"]);
    expect(rules("packages/skeleton/src/harness/x.ts", `import OpenAI from "#llm";`, c)).toEqual(["model-vendor-sdk"]);
  });
});

describe("boundary lint: manifests", () => {
  it("finds npm: aliases and reports the ones that hide a restricted package", () => {
    const text = JSON.stringify({ dependencies: { zod: "4.6.7", oai: "npm:openai@7", z4: "npm:zod@4" }, devDependencies: { claude: "npm:@anthropic-ai/sdk" } }, null, 2);
    const aliases = packageAliases(text);
    expect(aliases.map(([a, t]) => [a, t])).toEqual([
      ["oai", "openai"],
      ["z4", "zod"],
      ["claude", "@anthropic-ai/sdk"],
    ]);
    expect(aliasViolations("apps/x/package.json", aliases).map((v) => [v.specifier, v.rule, v.line])).toEqual([
      ["oai → npm:openai", "model-vendor-sdk", 4],
      ["claude → npm:@anthropic-ai/sdk", "model-vendor-sdk", 8],
    ]);
  });

  it("matches # imports exactly, then by pattern, through conditions", () => {
    const imports = { "#db": { node: "./src/db.ts", default: "./src/db-browser.ts" }, "#sk/*": "../../packages/skeleton/src/*", "#x": null };
    expect(resolveImportsField(imports, "#db")).toEqual(["./src/db.ts", "./src/db-browser.ts"]);
    expect(resolveImportsField(imports, "#sk/harness/run-task.ts")).toEqual(["../../packages/skeleton/src/harness/run-task.ts"]);
    expect(resolveImportsField(imports, "#x")).toEqual([]);
    expect(resolveImportsField(imports, "#nope")).toBeNull();
    expect(resolveImportsField(undefined, "#db")).toBeNull();
  });
});

describe("lintBoundaries over a repo", () => {
  let root: string;
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "boundaries-"));
    write("pnpm-workspace.yaml", "packages: [apps/*]\ncatalog:\n  gem: npm:@google/genai@1\n");
    write("packages/skeleton/package.json", JSON.stringify({ name: "@ossuary/skeleton", exports: { ".": "./src/index.ts" } }));
    write("apps/x/package.json", JSON.stringify({ name: "x", imports: { "#sk/*": "../../packages/skeleton/src/*" }, dependencies: { oai: "npm:openai@7", gem: "catalog:" } }, null, 2));
    write("apps/x/src/a.ts", `import OpenAI from "oai";\nimport { runTask } from "#sk/harness/run-task.ts";\nimport { GoogleGenAI } from "gem";\nexport { OpenAI, runTask, GoogleGenAI };\n`);
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reports the aliases where they are declared and where they are imported, and the # import", () => {
    const { violations } = lintBoundaries(root);
    expect(violations.map((v) => `${v.file}:${v.line} ${v.rule}`).sort()).toEqual([
      "apps/x/package.json:7 model-vendor-sdk",
      "apps/x/src/a.ts:1 model-vendor-sdk",
      "apps/x/src/a.ts:2 skeleton-internals",
      "apps/x/src/a.ts:3 model-vendor-sdk",
      "pnpm-workspace.yaml:3 model-vendor-sdk",
    ]);
  });
});
