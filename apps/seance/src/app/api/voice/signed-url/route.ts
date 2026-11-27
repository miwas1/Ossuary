import { createApi } from "../../../../domain/api.ts";
import { server } from "../../../../server.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A signed ElevenLabs conversation URL for a running practice this visitor owns. The key never leaves the server.
const handle = createApi(server);
export { handle as GET };
