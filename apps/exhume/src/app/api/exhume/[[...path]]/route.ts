import { createApi } from "../../../../domain/api.ts";
import { server } from "../../../../server.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Uploads, comparisons, shortlisting, edits, clarification drafts, the demo outbox and settings, each scoped to the visitor's workspace.
const handle = createApi(server);
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
