import { DraftScreen } from "./draft-screen.tsx";
export const dynamic = "force-dynamic";
export const metadata = { title: "Approve a draft · Exhume", referrer: "no-referrer" };
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <DraftScreen token={token} />;
}
