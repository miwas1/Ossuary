import { BonesDashboard, estimateCalibration } from "@ossuary/skeleton";
import { server } from "../../server.ts";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bones · Epitaph" };

export default async function BonesPage() {
  const view = await server.dashboard().catch(() => null);
  return (
    <main>
      <h1>Bones: Epitaph</h1>
      <p className="bone-muted">
        Code {server.app.policy.code} · provider={server.mode}
        {server.mode === "fake" ? " (scripted fake model; figures don't count toward release)" : ""}
      </p>
      {view ? <BonesDashboard data={view.data} calibration={view.calibration} /> : <BonesDashboard data={null} calibration={estimateCalibration(server.app.models)} state="error" />}
    </main>
  );
}
