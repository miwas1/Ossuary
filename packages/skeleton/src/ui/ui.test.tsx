// UI kit render tests (Requirement 18) with react-dom/server: markers, labels and states.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionPreview, Captions, clampLevel, Orb, AIBadge, ApprovalCard, BonesDashboard, Citations, diffLines, DiffView, endedMessage, FeedbackControl, nextSteps, ProgressTracker, StateNotice, StopButton, TaskScreen } from "./index.ts";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const calibration = { calibrated: false, entries: 0, recorded: [], missing: [] };

describe("UI kit (Requirement 18)", () => {
  it("marks every component with data-bone", () => {
    const all = html(
      <>
        <AIBadge />
        <ApprovalCard title="Export" summary="Send the ledger" reversible={false} />
        <ActionPreview action="Post entry" target="Ledger, March" reversible />
        <DiffView before={"a\nb"} after={"a\nc"} />
        <Citations items={[{ id: "1", label: "Turn 3", quote: "I led the team" }]} />
        <ProgressTracker steps={[{ name: "extract", status: "done" }]} />
        <FeedbackControl />
        <StopButton />
        <BonesDashboard data={null} calibration={calibration} />
      </>,
    );
    for (const name of ["ai-badge", "approval-card", "action-preview", "diff-view", "citations", "progress-tracker", "feedback-control", "stop-button", "bones-dashboard"]) {
      expect(all).toContain(`data-bone="${name}"`);
    }
  });

  it("labels AI output in words (UX-03)", () => {
    expect(html(<AIBadge detail="epitaph" />)).toMatch(/aria-label="AI-generated: epitaph"/);
  });

  it("shows what, to what, and whether it can be undone (UX-02, UX-05)", () => {
    const out = html(<ActionPreview action="Export CSV" target="March ledger" reversible={false} />);
    expect(out).toMatch(/What will happen.*Export CSV.*To what.*March ledger.*Can it be undone\?.*No/s);
    expect(html(<ActionPreview action="Post" target="Ledger" reversible status="done" />)).toMatch(/>Undo</);
  });

  it("uses native, labelled buttons", () => {
    const out = html(
      <>
        <ApprovalCard title="t" summary="s" reversible />
        <FeedbackControl />
        <StopButton />
      </>,
    );
    expect(out.match(/<button/g)?.length).toBe(5);
    expect(out).toMatch(/aria-label="Yes, this was useful"/);
    expect(out).toMatch(/type="button"/);
  });

  it("diffs lines with text markers as well as colour", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
      { op: "same", text: "a" },
      { op: "del", text: "b" },
      { op: "add", text: "x" },
      { op: "same", text: "c" },
    ]);
    const out = html(<DiffView before="old" after="new" />);
    expect(out).toMatch(/removed: /);
    expect(out).toMatch(/added: /);
  });

  it.each(["loading", "empty", "error"] as const)("renders the %s state through StateNotice", (state) => {
    for (const el of [<ProgressTracker steps={[]} state={state} />, <Citations items={[]} state={state} />, <DiffView before="" after="" state={state} />, <BonesDashboard data={null} calibration={calibration} state={state} />]) {
      expect(html(el)).toContain(`data-state="${state}"`);
    }
    expect(html(<StateNotice state={state} />)).toContain(state === "error" ? 'role="alert"' : 'role="status"');
  });

  it("shows the calibration status on the dashboard (D-71)", () => {
    const data = { appId: "a", quality: [{ set: "core", passAt1: 1, passK: 1, k: 3, failures: 0, provider: "fake", at: "x" }], cost: { tasks: 2, completed: 1, spendMicros: 10, costPerSuccessMicros: 10 }, latency: { samples: 1, p50Ms: 5, p95Ms: 9 }, safety: { safetyFailures: 0, taintedTasks: 1, pendingApprovals: 0, refusals: 0 } };
    const none = html(<BonesDashboard data={data} calibration={calibration} />);
    expect(none).toMatch(/Not calibrated/);
    expect(none).toMatch(/provider=fake: not counted toward release/);
    for (const panel of ["Quality", "Cost", "Latency", "Safety", "Calibration"]) expect(none).toContain(`>${panel}</h2>`);
    const some = html(<BonesDashboard data={data} calibration={{ calibrated: false, entries: 3, recorded: [], missing: [{ vendor: "openai", tier: "small", slot: "fallback" }] }} />);
    expect(some).toMatch(/Partly calibrated.*Missing: openai small fallback/s);
  });
});

describe("the first screen (03 Requirement 20, D-123)", () => {
  it("renders a labelled input and a start button before any task", () => {
    const page = html(<TaskScreen field="subject" label="What is it for?" submit="Write it" />);
    expect(page).toContain('data-bone="task-screen"');
    expect(page).toMatch(/<label[^>]*>What is it for\?<\/label>/);
    expect(page).toMatch(/<button type="submit"[^>]*disabled[^>]*>Write it<\/button>/);
    expect(html(<TaskScreen field="text" label="Paste it" multiline />)).toContain("<textarea");
  });

  it("tracks steps across rounds and ends them with the task", () => {
    let steps = nextSteps([], { type: "step", step: "generate" });
    steps = nextSteps(steps, { type: "step", step: "evaluate" });
    expect(steps).toEqual([{ name: "generate", status: "done" }, { name: "evaluate", status: "running" }]);
    steps = nextSteps(steps, { type: "step", step: "generate" }); // a second round reuses the row
    expect(steps).toEqual([{ name: "generate", status: "running" }, { name: "evaluate", status: "done" }]);
    expect(nextSteps(steps, { type: "done", status: "completed" }).every((s) => s.status === "done")).toBe(true);
    expect(nextSteps(steps, { type: "done", status: "failed" })[0]).toEqual({ name: "generate", status: "failed" });
  });

  it("explains every way a task can end, in plain words with no rule IDs", () => {
    const base = { refusal: null, stop: null, error: null };
    const messages = [
      endedMessage({ ...base, status: "undone" }),
      endedMessage({ ...base, status: "failed", error: { class: "GatewayError", message: "x" } }),
      endedMessage({ ...base, status: "stopped", refusal: { kind: "rejected" } }),
      endedMessage({ ...base, status: "stopped", refusal: { kind: "model_refused" } }),
      endedMessage({ ...base, status: "stopped", refusal: { kind: "prohibited_content" } }),
      endedMessage({ ...base, status: "stopped", stop: { kind: "user", scope: "task" } }),
      endedMessage({ ...base, status: "stopped", stop: { kind: "spend", scope: "workspace" } }),
      endedMessage({ ...base, status: "stopped", stop: { kind: "steps", scope: "task" } }),
    ];
    expect(new Set(messages).size).toBe(messages.length);
    for (const m of messages) expect(m).not.toMatch(/\b[A-Z]{2,4}-\d+\b|GatewayError/);
    expect(endedMessage({ ...base, status: "completed" })).toBeNull();
  });
});

describe("the UI entry (Requirement 1.3, D-82)", () => {
  it("imports only react and files in src/ui at run time", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    for (const f of files) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      for (const m of src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)) {
        const spec = m[1]!;
        expect(spec === "react" || spec === "react/jsx-runtime" || /^\.\/[a-z-]+\.tsx?$/.test(spec), `${f} imports ${spec}`).toBe(true);
      }
    }
  });
});

describe("Orb and Captions (05-seance task 2.6)", () => {
  it("labels the orb in words and clamps its level", () => {
    const out = html(<Orb level={3} state="speaking" />);
    expect(out).toContain('data-bone="orb"');
    expect(out).toContain('aria-label="The examiner is speaking"');
    expect(out).toContain('data-level="1.00"');
    expect([clampLevel(-2), clampLevel(0.4), clampLevel(Number.NaN)]).toEqual([0, 0.4, 0]);
  });

  it("holds the orb still under reduced motion", () => {
    const css = fs.readFileSync(new URL("./costumes.css", import.meta.url), "utf8");
    const block = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
    expect(block).toMatch(/\.bone-orb-core/);
  });

  it("shows captions as a polite live log with speaker names, and an empty state", () => {
    const out = html(<Captions lines={[{ id: 1, speaker: "examiner", text: "What is 2 + 2?" }, { id: 2, speaker: "student", text: "Four" }]} />);
    expect(out).toContain('role="log"');
    expect(out).toContain('aria-live="polite"');
    expect(out).toMatch(/Examiner: <\/strong>What is 2 \+ 2\?/);
    // The box scrolls, so it must be reachable by keyboard.
    expect(out).toContain('tabindex="0"');
    expect(html(<Captions lines={[]} />)).toContain("Captions appear here.");
  });
});
