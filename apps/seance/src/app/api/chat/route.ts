import { createApi } from "../../../domain/api.ts";
import { server } from "../../../server.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One text turn of a practice, streamed as server-sent events.
const handle = createApi(server);
export { handle as POST };
