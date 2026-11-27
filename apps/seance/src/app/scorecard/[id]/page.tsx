import { ScorecardView } from "../../scorecard-view.tsx";

export const metadata = { title: "Scorecard · Séance" };

export default async function ScorecardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ScorecardView id={id} />;
}
