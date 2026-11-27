// Task 6.5: the screens' style rules. Colours come only from the costume tokens, nothing animates under reduced
// motion, and the seance costume's tokens meet AA (the skeleton's costumes test checks the ratios themselves).
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { percentile } from "../domain/stats.ts";

const css = fs.readFileSync(new URL("./globals.css", import.meta.url), "utf8");

describe("globals.css", () => {
  it("uses no colour literal: every colour is a --bone-* token", () => {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? []).toEqual([]);
    expect(stripped).toMatch(/var\(--bone-/);
  });
  it("has no animation or transition of its own, so reduced motion is already respected", () => {
    expect(css).not.toMatch(/animation|transition|@keyframes/);
  });
});

describe("percentile", () => {
  it("uses the nearest-rank method", () => {
    expect(percentile([], 95)).toBeUndefined();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([10, 1, 5], 0)).toBe(1);
  });
});
