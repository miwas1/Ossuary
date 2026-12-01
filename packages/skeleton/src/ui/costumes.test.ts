// Costume tokens meet WCAG 2.2 AA and the kit respects reduced motion (Requirement 19).
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const css = fs.readFileSync(new URL("./costumes.css", import.meta.url), "utf8");

function tokens(costume: string, app: boolean): Record<string, string> {
  const prefix = app ? "\\.bone-app" : "";
  const block = new RegExp(`^${prefix}\\[data-costume="${costume}"\\]\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/--bone-([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function luminance(hex: string): number {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  ["text", "bg"],
  ["text", "surface"],
  ["muted", "bg"],
  ["muted", "surface"],
  ["accent-text", "accent"],
  ["danger", "surface"],
  ["danger", "bg"],
  ["ok", "surface"],
  ["accent", "bg"],
  ["accent", "surface"],
];
const UI_PAIRS: [string, string][] = [
  ["focus", "bg"],
  ["focus", "surface"],
  ["border", "bg"],
  ["border", "surface"],
];

const costumes = ["crypt", "seance"].flatMap((costume) => [false, true].map((app) => ({ costume, app })));

describe.each(costumes)("costume $costume (app frame $app)", ({ costume, app }) => {
  const t = tokens(costume, app);

  it("defines every token", () => {
    for (const k of ["bg", "surface", "text", "muted", "accent", "accent-text", "danger", "ok", "focus", "border", "radius", "font"]) expect(t[k], k).toBeTruthy();
  });

  it.each(TEXT_PAIRS)("%s on %s reaches 4.5:1 (WCAG 1.4.3)", (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)("%s on %s reaches 3:1 (WCAG 1.4.11)", (fg, bg) => {
    expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3);
  });
});

describe("costumes.css", () => {
  it("styles the kit only through tokens: no colour literal outside the costume blocks", () => {
    const outside = css.replace(/\[data-costume="[a-z]+"\]\s*\{[^}]*\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(outside.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? []).toEqual([]);
  });

  it("turns off animation and transitions under prefers-reduced-motion", () => {
    const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(block).toMatch(/animation: none !important/);
    expect(block).toMatch(/transition: none !important/);
    expect(block).toMatch(/\.bone-spinner/);
  });

  it("gives every focusable kit element a visible focus ring", () => {
    expect(css).toMatch(/:focus-visible[\s\S]*?outline: 3px solid var\(--bone-focus\)/);
  });
});
