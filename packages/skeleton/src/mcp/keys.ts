// Per-caller bearer keys (INT-08, D-92): OSSUARY_MCP_KEY is caller "default", and OSSUARY_MCP_KEYS adds
// "caller:key" pairs. Keys are compared as SHA-256 digests in constant time.
import { createHash, timingSafeEqual } from "node:crypto";

export interface CallerKey {
  caller: string;
  digest: Buffer;
}

const digest = (key: string) => createHash("sha256").update(key).digest();

export function parseKeys(env: NodeJS.ProcessEnv): CallerKey[] {
  const keys: CallerKey[] = [];
  if (env.OSSUARY_MCP_KEY) keys.push({ caller: "default", digest: digest(env.OSSUARY_MCP_KEY) });
  for (const pair of (env.OSSUARY_MCP_KEYS ?? "").split(",")) {
    const i = pair.indexOf(":");
    const caller = pair.slice(0, i).trim();
    const key = pair.slice(i + 1).trim();
    if (i > 0 && /^[a-z0-9][a-z0-9_-]*$/i.test(caller) && key) keys.push({ caller, digest: digest(key) });
  }
  return keys;
}

/** The caller a bearer header belongs to, or undefined. Every configured key is compared. */
export function callerFor(authorization: string | null, keys: readonly CallerKey[]): string | undefined {
  const m = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
  if (!m) return undefined;
  const given = digest(m[1]!.trim());
  let found: string | undefined;
  for (const k of keys) if (timingSafeEqual(given, k.digest) && found === undefined) found = k.caller;
  return found;
}
