// The cron trigger's way in on Cloudflare Workers (D-173): the Worker's scheduled handler POSTs here and the
// skeleton drains queued jobs. Any other request gets a 404.
import { server } from "../../../server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(req: Request) {
  return server.jobs(req);
}
