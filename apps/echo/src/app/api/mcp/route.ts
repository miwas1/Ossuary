import { server } from "../../../server.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handle = (req: Request) => server.mcp(req);
export { handle as GET, handle as POST, handle as DELETE };
