import { Room } from "../../room.tsx";

export const metadata = { title: "Practice · Séance" };

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Room id={id} />;
}
