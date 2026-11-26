// The voice adapter (D-18, D-113): fetch a signed conversation URL for the browser, so the ElevenLabs
// key stays on the server. Plain fetch; no ElevenLabs SDK is imported anywhere in the skeleton.
import { GatewayError } from "../../errors.ts";

export const SIGNED_URL_ENDPOINT = "https://api.elevenlabs.io/v1/convai/conversation/get-signed-url";

export async function getSignedUrl(o: { agentId?: string; env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}): Promise<string> {
  const env = o.env ?? process.env;
  const key = env.ELEVENLABS_API_KEY;
  const agentId = o.agentId ?? env.ELEVENLABS_AGENT_ID;
  if (!key) throw new GatewayError("ELEVENLABS_API_KEY is not set");
  if (!agentId) throw new GatewayError("no voice agent: pass agentId or set ELEVENLABS_AGENT_ID");
  let res: Response;
  try {
    res = await (o.fetch ?? fetch)(`${SIGNED_URL_ENDPOINT}?agent_id=${encodeURIComponent(agentId)}`, { headers: { "xi-api-key": key } });
  } catch (err) {
    throw new GatewayError(`the voice service could not be reached (${err instanceof Error ? err.name : "network error"})`);
  }
  // The response body is never put in an error, because it can echo the request.
  if (!res.ok) throw new GatewayError(`the voice service answered ${res.status} to the signed-URL request`);
  const body = (await res.json().catch(() => null)) as { signed_url?: unknown } | null;
  if (typeof body?.signed_url !== "string" || !body.signed_url) throw new GatewayError("the voice service returned no signed URL");
  return body.signed_url;
}
