// Anonymous workspaces (SEC-03, D-120): a signed cookie names each visitor's workspace, so a fresh
// browser gets its own tasks without an account and can never read another's. Pure, apart from the
// random ID.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const WORKSPACE_COOKIE = "ossuary_ws";
const ID = /^[A-Za-z0-9_-]{16,64}$/;

const mac = (id: string, secret: string) => createHmac("sha256", secret).update(id).digest("base64url");

export const newWorkspaceId = () => randomBytes(16).toString("base64url");

/** The cookie value for a workspace: `<id>.<HMAC-SHA256>`. */
export function signWorkspace(id: string, secret: string): string {
  return `${id}.${mac(id, secret)}`;
}

/** The workspace ID a cookie value names, or undefined when it is missing, malformed or not signed with `secret`. */
export function verifyWorkspace(value: string | undefined, secret: string): string | undefined {
  if (!value) return undefined;
  const dot = value.lastIndexOf(".");
  if (dot < 1) return undefined;
  const id = value.slice(0, dot);
  if (!ID.test(id)) return undefined;
  const given = Buffer.from(value.slice(dot + 1));
  const want = Buffer.from(mac(id, secret));
  return given.length === want.length && timingSafeEqual(given, want) ? id : undefined;
}

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** The request's workspace, and the Set-Cookie header to send when it had no valid cookie. */
export function workspaceOf(req: Request, secret: string): { id: string; setCookie?: string } {
  const known = verifyWorkspace(readCookie(req.headers.get("cookie"), WORKSPACE_COOKIE), secret);
  if (known) return { id: known };
  const id = newWorkspaceId();
  const https = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return { id, setCookie: `${WORKSPACE_COOKIE}=${signWorkspace(id, secret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${https ? "; Secure" : ""}` };
}
