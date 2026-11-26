import { server } from "../../../server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return server.health();
}
