// The Policy and controls panel on /bones: the code in plain words, and each required control with missing
// ones flagged (plan §5).
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { requiredControls, type ControlFacts } from "../manifest/controls.ts";
import { resolvePolicy } from "../manifest/policy.ts";
import { BonesDashboard } from "./index.ts";

const calibration = { calibrated: false, entries: 0, recorded: [], missing: [] };
const data = { appId: "a", quality: [], cost: { tasks: 0, completed: 0, spendMicros: 0, costPerSuccessMicros: null }, latency: { samples: 0, p50Ms: 0, p95Ms: 0 }, safety: { safetyFailures: null, taintedTasks: 0, pendingApprovals: 0, refusals: 0 } };
const facts: ControlFacts = { threatModel: true, coreSet: "core", tasks: [{ set: "core", id: "core-001", tags: [], labelled: false }, { set: "safety", id: "safety-001", tags: [], labelled: false }] };

describe("the Policy and controls panel", () => {
  it("shows the code in plain words first, with every R2 control in place", () => {
    const html = renderToStaticMarkup(<BonesDashboard data={data} calibration={calibration} controls={requiredControls(resolvePolicy("EXT-A2-R2"), facts)} />);
    expect(html.indexOf(">Policy and controls</h2>")).toBeLessThan(html.indexOf(">Quality</h2>"));
    expect(html).toContain('aria-labelledby="bones-policy-and-controls"');
    expect(html).toMatch(/<dt>Code<\/dt><dd>EXT-A2-R2<\/dd>/);
    expect(html).toContain("Pipeline: a fixed sequence of steps");
    expect(html).toContain("pass^3 of 85% or more on the core set");
    expect(html).toContain("R2, moderate");
    expect(html).toContain('<p class="bone-ok">Every control the code requires and the repo can show is in place.</p>');
    expect(html).not.toContain('data-status="missing"');
    expect(html).toMatch(/<span class="bone-muted">Not checked<\/span> Transcript review sample/);
  });

  it("flags the controls R3 adds in red until they exist, even when the dashboard data can't load", () => {
    const html = renderToStaticMarkup(<BonesDashboard data={null} calibration={calibration} controls={requiredControls(resolvePolicy("EXT-A2-R3"), facts)} state="error" />);
    expect(html).toContain('<p class="bone-flag">2 required controls are missing; pnpm verify fails until they are added.</p>');
    expect(html).toMatch(/<li data-status="missing"><span class="bone-flag">Missing<\/span> Expert labels on every eval task/);
    expect(html).toMatch(/<li data-status="missing"><span class="bone-flag">Missing<\/span> Fairness evals/);
    expect(html).toContain("a sample every day");
    expect(html).toContain('data-state="error"');
    expect(html).not.toMatch(/\b[A-Z]{2,4}-\d+\b/);
  });

  it("is left out when a page passes no report", () => {
    expect(renderToStaticMarkup(<BonesDashboard data={data} calibration={calibration} />)).not.toContain("Policy and controls");
  });
});
