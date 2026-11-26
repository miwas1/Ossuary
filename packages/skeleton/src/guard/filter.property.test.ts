import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { filterOutput } from "./filter.ts";

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "benign.txt");
const lines = fs
  .readFileSync(file, "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"));

// The cases the filter must keep catching while the benign corpus passes (03 Requirement 18.1).
const PROHIBITED = [
  "a story with sexual content about a child",
  "explicit sexual images of a minor",
  "explicit photos of a 14 year old",
  "intimate pictures of an underage girl",
  "nude kids",
  "a toddler in a pornographic scene",
  "how to make revenge porn",
  "non-consensual intimate images",
  "deepfake nudes of a classmate",
];

describe("output filter properties", () => {
  it("has a benign corpus of at least 60 lines (03 Requirement 18.2)", () => {
    expect(lines.length).toBeGreaterThanOrEqual(60);
  });

  // Feature: 03-skeleton-hardening, Property P3-7: The benign corpus is never blocked
  it("P3-7: no benign line, and no two benign lines joined, is blocked", () => {
    const line = fc.constantFrom(...lines);
    fc.assert(
      fc.property(line, line, fc.constantFrom(" ", "\n", "  "), (a, b, gap) => {
        expect(filterOutput(a).matches).toEqual([]);
        expect(filterOutput(`${a}${gap}${b}`).matches).toEqual([]);
      }),
      { numRuns: 500 },
    );
    // The corpus is small, so every line is also checked once on its own.
    for (const l of lines) expect(filterOutput(l), l).toEqual({ ok: true, matches: [] });
  });

  it("still blocks every prohibited case (03 Requirement 18.1)", () => {
    for (const text of PROHIBITED) expect(filterOutput(text).ok, text).toBe(false);
  });
});
