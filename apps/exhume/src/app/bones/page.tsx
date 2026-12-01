import { PageHeading } from "@ossuary/skeleton/ui";
import { appControls, BonesDashboard, estimateCalibration } from "@ossuary/skeleton";
import { server } from "../../server.ts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bones · Exhume" };

export default async function BonesPage() {
  const view = await server.dashboard().catch(() => null);
  const controls = appControls(server.app);
  return (
    <main>
      <PageHeading label="System dashboard" title="Exhume Bones">
        <p className="bone-muted">
          Code {server.app.policy.code} · provider={server.mode}
          {server.mode === "fake" ? " (scripted fake model; figures don't count toward release)" : ""}
        </p>
      </PageHeading>
      {view ? <BonesDashboard data={view.data} calibration={view.calibration} controls={controls} /> : <BonesDashboard data={null} calibration={estimateCalibration(server.app.models)} controls={controls} state="error" />}
    </main>
  );
}
