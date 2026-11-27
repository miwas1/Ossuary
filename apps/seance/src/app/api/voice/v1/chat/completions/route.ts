import { server } from "../../../../../../server.ts";
import { voiceRoute } from "../../../../../../domain/voice.ts";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The ElevenLabs Custom LLM endpoint: one voice turn per request, behind VOICE_LLM_SECRET.
export const POST = voiceRoute(server);
