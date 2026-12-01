// MODEL-07 and house rule 3: model IDs and prices live only in models.yaml (Req 16.3, 12.5, 14.3).
// docs/ holds the source documents and the decision record, which discuss models by name.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { walkFiles } from "../lib/walk.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const THIS_FILE = "scripts/test/model-register.test.ts";
// A live eval run's results file records the models that actually served it, which is a fact about that run.
const ALLOWED = (f: string) =>
  f === "models.yaml" || f.startsWith("docs/") || f === THIS_FILE || f === "pnpm-lock.yaml" || /(^|\/)evals\/results\/[^/]+\.json$/.test(f);

const MODEL_ID = /\b(?:claude|gpt|gemini|deepseek|mistral|llama|grok|command-r|qwen)-[a-z0-9.-]*\d/i;
const MODEL_NAME = /\b(?:haiku|sonnet|opus|fable|mythos|astra|hydrogen|argon|carbon)\s+\d+(?:\.\d+)?\b/i;
const PRICE = /\$\s?\d+(?:\.\d+)?\s*\/\s*\$\s?\d+(?:\.\d+)?|\bper (?:million|M) tokens\b.*\$\d/i;

describe("volatile register", () => {
  it("keeps model IDs and prices out of every file except models.yaml and docs/", () => {
    const files = walkFiles(root, [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json", ".md", ".yaml", ".yml"]).filter(
      (f) => !ALLOWED(f),
    );
    const hits: string[] = [];
    for (const f of files) {
      fs.readFileSync(path.join(root, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (MODEL_ID.test(line) || MODEL_NAME.test(line) || PRICE.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
    }
    expect(hits).toEqual([]);
  });

  it("every app's model steps set thinking explicitly, and the register records thinking_off (03 Requirement 3.6, D-102)", () => {
    const routingFiles = ["apps", "examples"].flatMap((top) =>
      fs.existsSync(path.join(root, top))
        ? fs
            .readdirSync(path.join(root, top))
            .map((app) => `${top}/${app}/routing.yaml`)
            .filter((f) => fs.existsSync(path.join(root, f)))
        : [],
    );
    expect(routingFiles.length).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const f of routingFiles) {
      const steps = (parse(fs.readFileSync(path.join(root, f), "utf8")) as { steps: Record<string, Record<string, unknown>> }).steps;
      for (const [name, step] of Object.entries(steps)) if (!("kind" in step) && !("thinking" in step)) missing.push(`${f}: ${name}`);
    }
    expect(missing).toEqual([]);
    const models = parse(fs.readFileSync(path.join(root, "models.yaml"), "utf8")) as { tiers: Record<string, { primary: string; fallback: string }>; prices: Record<string, { thinking_off?: string }> };
    // The small tier on both vendors can turn thinking off (D-102 sources); the register must say so.
    expect(models.prices[models.tiers.small!.primary]?.thinking_off).toBeDefined();
    expect(models.prices[models.tiers.small!.fallback]?.thinking_off).toBeDefined();
  });
  it("models.yaml has the three tiers and a dated, sourced price for every tier model", () => {
    const text = fs.readFileSync(path.join(root, "models.yaml"), "utf8");
    const ids: string[] = [];
    for (const tier of ["small", "mid", "frontier"]) {
      const m = text.match(new RegExp(`^\\s+${tier}:\\s+\\{\\s*primary: "([a-z]+:[^"]+)",\\s*fallback: "([a-z]+:[^"]+)"\\s*\\}`, "m"));
      expect(m, tier).not.toBeNull();
      ids.push(m![1]!, m![2]!);
    }
    const priceLines = text.split("\n").filter((l) => /^\s+"[a-z]+:[^"]+":\s*\{/.test(l));
    expect(priceLines.length).toBeGreaterThan(0);
    for (const line of priceLines) expect(line).toMatch(/source: "https:\/\/[^"]+", checked: \d{4}-\d{2}-\d{2}/);
    for (const id of ids) expect(priceLines.some((l) => l.trimStart().startsWith(`"${id}":`)), id).toBe(true);
  });
});
