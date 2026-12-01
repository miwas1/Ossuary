import { PageHeading } from "@ossuary/skeleton/ui";
import { appControls, BonesDashboard, estimateCalibration } from "@ossuary/skeleton";
import { deps } from "../../domain/deps.ts";
import { percentile } from "../../domain/stats.ts";
import { flagCounts, latencies, listFlags, listReports, turnTotals } from "../../domain/store/index.ts";
import { server } from "../../server.ts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bones · Séance" };

export default async function BonesPage() {
  const view = await server.dashboard().catch(() => null);
  const controls = appControls(server.app);
  const safety = await (async () => {
    try {
      const db = await (await deps()).db();
      const [counts, flags, lat, totals, reports] = await Promise.all([flagCounts(db), listFlags(db), latencies(db), turnTotals(db), listReports(db)]);
      return { counts, flags, p95: percentile(lat, 95), p95Total: percentile(totals, 95), turns: lat.length, reports };
    } catch {
      return null;
    }
  })();
  return (
    <main>
      <PageHeading label="System dashboard" title="Séance Bones">
        <p className="bone-muted">
          Code {server.app.policy.code} · provider={server.mode}
          {server.mode === "fake" ? " (scripted fake model; figures don't count toward release)" : ""}
        </p>
      </PageHeading>
      <div className="bone-app-stack">
        {view ? <BonesDashboard data={view.data} calibration={view.calibration} controls={controls} /> : <BonesDashboard data={null} calibration={estimateCalibration(server.app.models)} controls={controls} state="error" />}

        <section className="bone-card" aria-labelledby="latency">
          <h2 id="latency">Turn latency</h2>
          {safety && safety.turns > 0 ? (
            <>
              <p className="bone-metric">p95 {Math.round(safety.p95!)} ms <span className="bone-muted se-small">to first words, over {safety.turns} turns: from the student&apos;s answer reaching the server to the first sentence released (the CNV latency budget)</span></p>
              {safety.p95Total !== undefined ? <p className="bone-muted">p95 {Math.round(safety.p95Total)} ms for the whole turn, including the next question.</p> : null}
            </>
          ) : <p className="bone-muted">No turns recorded yet.</p>}
        </section>

        <section className="bone-card" aria-labelledby="flags">
          <h2 id="flags">Flagged sessions</h2>
          {!safety ? <p role="alert" className="bone-flag">The safety figures couldn't be loaded.</p> : safety.counts.length === 0 ? <p className="bone-muted">No session has been flagged.</p> : (
            <>
              <dl className="bone-dl">
                {safety.counts.map((c) => (
                  <div key={c.category} style={{ display: "contents" }}>
                    <dt>{c.category}</dt>
                    <dd>{c.count} flag{c.count === 1 ? "" : "s"} in {c.sessions} session{c.sessions === 1 ? "" : "s"}</dd>
                  </div>
                ))}
              </dl>
              <div className="se-table-scroll" tabIndex={0} role="region" aria-label="Scrollable flagged sessions"><table>
                <caption className="bone-muted se-small">Latest flags: category, session and turn. No student text is kept.</caption>
                <thead>
                  <tr><th scope="col">When</th><th scope="col">Category</th><th scope="col">Session</th><th scope="col">Turn</th></tr>
                </thead>
                <tbody>
                  {safety.flags.slice(0, 50).map((f, i) => (
                    <tr key={`${f.taskId}-${f.turn}-${i}`}><td>{f.createdAt.slice(0, 19).replace("T", " ")}</td><td>{f.category}</td><td>{f.taskId.slice(0, 8)}</td><td>{f.turn}</td></tr>
                  ))}
                </tbody>
              </table></div>
            </>
          )}
        </section>

        <section className="bone-card" aria-labelledby="reports">
          <h2 id="reports">Problem reports</h2>
          {!safety || safety.reports.length === 0 ? <p className="bone-muted">No reports yet.</p> : (
            <ul>
              {safety.reports.slice(0, 20).map((r, i) => (
                <li key={i}>{r.createdAt.slice(0, 16).replace("T", " ")} · {r.screen} · {r.reason}</li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
