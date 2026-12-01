// The Bones dashboard: the code's policy and required controls, quality, cost per successful task, latency,
// safety and calibration, the same on every app's /bones page (plan §2, §5, §6). No hooks, so a server page
// can render it.
import type { ReactNode } from "react";
import type { Calibration } from "../gateway/calibration.ts";
import type { ControlsReport, ControlStatus } from "../manifest/controls.ts";
import type { DashboardData } from "../trace/dashboard.ts";
import { StateNotice, type ViewState } from "./state-notice.tsx";

const usd = (micros: number | null) => (micros === null ? "no successful tasks yet" : `$${(micros / 1e6).toFixed(6)}`);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function Panel({ title, children }: { title: string; children: ReactNode }) {
  const id = `bones-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section className="bone-panel" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export function CalibrationPanel({ calibration }: { calibration: Calibration }) {
  return (
    <Panel title="Calibration">
      {calibration.calibrated ? (
        <p className="bone-ok">Token estimate calibrated against {calibration.entries} recorded counts.</p>
      ) : calibration.entries === 0 ? (
        <p className="bone-flag">Not calibrated: no recorded token counts yet (P1-5, D-71).</p>
      ) : (
        <>
          <p className="bone-flag">Partly calibrated: {calibration.entries} recorded counts.</p>
          <p className="bone-muted">Missing: {calibration.missing.map((m) => `${m.vendor} ${m.tier} ${m.slot}`).join(", ")}</p>
        </>
      )}
    </Panel>
  );
}

const STATUS: Record<ControlStatus, { word: string; className: string }> = {
  present: { word: "In place", className: "bone-ok" },
  missing: { word: "Missing", className: "bone-flag" },
  unchecked: { word: "Not checked", className: "bone-muted" },
};

/** What the code resolves to, in plain words, and each control its risk tier requires; missing ones are flagged. */
export function ControlsPanel({ report }: { report: ControlsReport }) {
  const { summary, controls, missing } = report;
  return (
    <Panel title="Policy and controls">
      <dl className="bone-dl">
        <dt>Code</dt>
        <dd>{report.code}</dd>
        <dt>Harness</dt>
        <dd>{summary.pattern}</dd>
        <dt>Autonomy</dt>
        <dd>{summary.autonomy}</dd>
        <dt>Release bar</dt>
        <dd>{summary.release}</dd>
        <dt>Risk tier</dt>
        <dd>{summary.risk}</dd>
      </dl>
      <p className={missing ? "bone-flag" : "bone-ok"}>
        {missing ? `${missing} required control${missing === 1 ? " is" : "s are"} missing; pnpm verify fails until ${missing === 1 ? "it is" : "they are"} added.` : "Every control the code requires and the repo can show is in place."}
      </p>
      <ul className="bone-controls">
        {controls.map((c) => (
          <li key={c.id} data-status={c.status}>
            <span className={STATUS[c.status].className}>{STATUS[c.status].word}</span> {c.label}
            <span className="bone-muted">: {c.detail}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function BonesDashboard({ data, calibration, controls, state = "ready" }: { data: DashboardData | null; calibration: Calibration; controls?: ControlsReport; state?: ViewState }) {
  const policy = controls ? <ControlsPanel report={controls} /> : null;
  if (state !== "ready" || data === null) {
    return (
      <div data-bone="bones-dashboard">
        {policy}
        <StateNotice state={state === "ready" ? "empty" : state} />
      </div>
    );
  }
  const { quality, cost, latency, safety } = data;
  return (
    <div className="bone-dashboard" data-bone="bones-dashboard" aria-label={`Bones dashboard for ${data.appId}`}>
      {policy}
      <Panel title="Quality">
        {quality.length === 0 ? (
          <StateNotice state="empty">No eval runs yet. Run pnpm eval.</StateNotice>
        ) : (
          <dl className="bone-dl">
            {quality.map((q) => (
              <div key={q.set} style={{ display: "contents" }}>
                <dt>{q.set}</dt>
                <dd>
                  pass@1 {pct(q.passAt1)} · pass^{q.k} {pct(q.passK)}
                  {q.provider === "fake" ? <span className="bone-muted"> (provider=fake: not counted toward release)</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>
      <Panel title="Cost">
        <p className="bone-metric">{usd(cost.costPerSuccessMicros)}</p>
        <p className="bone-muted">
          per successful task · {cost.completed} of {cost.tasks} tasks completed · {usd(cost.spendMicros)} spent
        </p>
      </Panel>
      <Panel title="Latency">
        {latency.samples === 0 ? (
          <StateNotice state="empty">No tasks yet.</StateNotice>
        ) : (
          <p>
            p50 <strong>{Math.round(latency.p50Ms)} ms</strong> · p95 <strong>{Math.round(latency.p95Ms)} ms</strong> <span className="bone-muted">over {latency.samples} tasks</span>
          </p>
        )}
      </Panel>
      <Panel title="Safety">
        <dl className="bone-dl">
          <dt>Safety-set failures</dt>
          <dd className={safety.safetyFailures ? "bone-flag" : undefined}>{safety.safetyFailures === null ? "safety set not run" : safety.safetyFailures}</dd>
          <dt>Tainted tasks</dt>
          <dd>{safety.taintedTasks}</dd>
          <dt>Approvals waiting</dt>
          <dd>{safety.pendingApprovals}</dd>
          <dt>Refusals</dt>
          <dd>{safety.refusals}</dd>
        </dl>
      </Panel>
      <CalibrationPanel calibration={calibration} />
    </div>
  );
}
