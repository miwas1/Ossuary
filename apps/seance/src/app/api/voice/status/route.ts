import { createApi } from "../../../../domain/api.ts";
import { server } from "../../../../server.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Whether talking is set up here, without asking ElevenLabs for anything: the lobby calls this on every visit.
const handle = createApi(server);
export { handle as GET };
