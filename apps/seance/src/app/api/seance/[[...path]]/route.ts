import { createApi } from "../../../../domain/api.ts";
import { server } from "../../../../server.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The lobby, starting and stopping a practice, the session view, the scorecard, fairness and problem reports,
// each scoped to the visitor's workspace.
const handle = createApi(server);
export { handle as GET, handle as POST, handle as DELETE };
