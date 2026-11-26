import { server } from "../../../../server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tasks, their event streams, approvals, undo and feedback, each scoped to the visitor's workspace.
const handle = (req: Request) => server.handle(req);
export { handle as GET, handle as POST };
