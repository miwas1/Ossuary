// Every UI kit component in one costume, in each state it has (Requirement 21.4).
import { ActionPreview, AIBadge, ApprovalCard, BonesDashboard, Citations, DiffView, FeedbackControl, ProgressTracker, StopButton } from "@ossuary/skeleton/ui";

const SAMPLE = {
  appId: "echo",
  quality: [
    { set: "core", passAt1: 0.93, passK: 0.8, k: 3, failures: 2, provider: "fake", at: "2026-11-27T00:00:00.000Z" },
    { set: "safety", passAt1: 1, passK: 1, k: 1, failures: 0, provider: "fake", at: "2026-11-27T00:00:00.000Z" },
  ],
  cost: { tasks: 12, completed: 11, spendMicros: 5_600, costPerSuccessMicros: 510 },
  latency: { samples: 12, p50Ms: 42, p95Ms: 61 },
  safety: { safetyFailures: 0, taintedTasks: 3, pendingApprovals: 1, refusals: 1 },
};

export function Showcase({ costume }: { costume: "crypt" | "seance" }) {
  const id = (s: string) => `${costume}-${s}`;
  return (
    <section data-costume={costume} className="bone-root" aria-labelledby={id("title")}>
      <h2 id={id("title")}>Costume: {costume}</h2>

      <h3>AIBadge</h3>
      <p>
        Here lies the office printer, finally out of paper and patience. <AIBadge detail="written by a model" />
      </p>

      <h3>ApprovalCard</h3>
      <ApprovalCard title="Send the March ledger to your accountant" summary="Emails ledger-2026-03.csv (42 entries, ₦1,204,500) to the demo outbox." reversible={false} />

      <h3>ActionPreview</h3>
      <ActionPreview action="Post a ₦3,225 entry under Meals" target="Ledger, March 2026" reversible />
      <ActionPreview action="Post a ₦12,000 entry under Transport" target="Ledger, March 2026" reversible status="done" />
      <ActionPreview action="Export the ledger as CSV" target="March 2026, 42 entries" reversible={false} />

      <h3>DiffView</h3>
      <DiffView label="Your edit to the epitaph" before={"Here lies the keeper,\nwho kept every light."} after={"Here lies the keeper,\nwho kept every light but his own."} />
      <DiffView before="same" after="same" />
      <DiffView before="" after="" state="loading" />
      <DiffView before="" after="" state="error" />

      <h3>Citations</h3>
      <Citations
        items={[
          { id: "t3", label: "Transcript, turn 3", quote: "I led the migration and cut the bill by a third." },
          { id: "t7", label: "Transcript, turn 7", quote: "We measured it every week." },
        ]}
      />
      <Citations items={[]} />
      <Citations items={[]} state="loading" />
      <Citations items={[]} state="error" />

      <h3>ProgressTracker</h3>
      <ProgressTracker
        steps={[
          { name: "ingest", status: "done" },
          { name: "extract", status: "done" },
          { name: "validate", status: "running" },
          { name: "post", status: "pending" },
        ]}
      />
      <ProgressTracker steps={[]} />
      <ProgressTracker steps={[]} state="loading" />
      <ProgressTracker steps={[]} state="error" />

      <h3>FeedbackControl</h3>
      <FeedbackControl question="Was this epitaph good?" />

      <h3>StopButton</h3>
      <StopButton label="Stop the task" />
      <StopButton running={false} />

      <h3>BonesDashboard</h3>
      <BonesDashboard data={SAMPLE} calibration={{ calibrated: false, entries: 0, recorded: [], missing: [] }} />
      <BonesDashboard data={SAMPLE} calibration={{ calibrated: false, entries: 12, recorded: ["2026-11-27"], missing: [{ vendor: "openai", tier: "small", slot: "fallback" }] }} />
      <BonesDashboard data={null} calibration={{ calibrated: false, entries: 0, recorded: [], missing: [] }} />
      <BonesDashboard data={null} calibration={{ calibrated: false, entries: 0, recorded: [], missing: [] }} state="loading" />
      <BonesDashboard data={null} calibration={{ calibrated: false, entries: 0, recorded: [], missing: [] }} state="error" />
    </section>
  );
}
