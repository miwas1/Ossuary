import { createTaskChecked } from "../../../../domain/api.ts";
import { server } from "../../../../server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Tasks, their event streams, approvals, undo and feedback, each scoped to the visitor's workspace. Creating a task
// is checked first: its input may read only this workspace's own uploads.
const isCreate = (req: Request) => req.method === "POST" && /\/api\/tasks\/?$/.test(new URL(req.url).pathname);
const handle = (req: Request) => (isCreate(req) ? createTaskChecked(server, req) : server.handle(req));
export { handle as GET, handle as POST };
