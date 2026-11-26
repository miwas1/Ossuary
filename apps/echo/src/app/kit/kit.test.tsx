// /kit renders every UI kit component in both costumes (02-skeleton-complete Requirement 21.5).
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import KitPage from "./page.tsx";

const COMPONENTS = ["ai-badge", "approval-card", "action-preview", "diff-view", "citations", "progress-tracker", "feedback-control", "stop-button", "bones-dashboard"];

describe("/kit", () => {
  const html = renderToStaticMarkup(<KitPage />);
  const sections = html.split(/(?=<section data-costume=")/).filter((s) => s.startsWith("<section data-costume="));

  it("has one section per costume", () => {
    expect(sections.map((s) => /data-costume="([a-z]+)"/.exec(s)![1])).toEqual(["crypt", "seance"]);
  });

  it.each(["crypt", "seance"])("renders every component in the %s costume", (costume) => {
    const section = sections.find((s) => s.startsWith(`<section data-costume="${costume}"`))!;
    for (const c of COMPONENTS) expect(section, `${costume}: ${c}`).toContain(`data-bone="${c}"`);
  });

  it.each(["loading", "empty", "error"])("shows the %s state in both costumes", (state) => {
    for (const s of sections) expect(s).toContain(`data-state="${state}"`);
  });
});
