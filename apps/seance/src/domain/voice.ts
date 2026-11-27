// The server half of voice (Requirement 23): the Custom LLM handler for ElevenLabs, and whether voice is set up. The
// signed-URL route lives with Séance's own routes in api.ts, because it needs the visitor's workspace and session.
// The ElevenLabs key stays on the server: the browser gets only a short-lived signed URL. No ElevenLabs SDK is
// imported on the server (D-18); `getSignedUrl` in the skeleton uses plain fetch.
import { openAiCompatibleHandler, type AppServer } from "@ossuary/skeleton";

export const VOICE_FALLBACK = "Sorry, I lost my place for a moment. Could you say that again?";

/** Whether talking can work here: the key, the agent and the secret the agent uses to reach /api/voice are all set. */
export const voiceConfigured = (env: NodeJS.ProcessEnv = process.env): boolean => !!(env.ELEVENLABS_API_KEY && env.ELEVENLABS_AGENT_ID && env.VOICE_LLM_SECRET);

/** POST /api/voice/v1/chat/completions: one voice turn, behind VOICE_LLM_SECRET. */
export function voiceRoute(server: AppServer, env: NodeJS.ProcessEnv = process.env) {
  return openAiCompatibleHandler(server, { env, fallback: VOICE_FALLBACK });
}
