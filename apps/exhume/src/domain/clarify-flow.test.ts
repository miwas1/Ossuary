// The approval links draft_clarification hands out: one draft, one workspace, signed and expiring.
import { describe, expect, it } from "vitest";
import { LINK_TTL_HOURS, draftLinks } from "./clarify-flow.ts";

const links = draftLinks("a-long-workspace-secret-0123456789");
const draft = { id: "cmp-1:abc123:Xy_9", workspaceId: "mcp:default" };

describe("approval links", () => {
  it("names the one draft and workspace it was made for", () => {
    const { token, expiresAt } = links.sign(draft, Date.UTC(2026, 10, 27));
    expect(links.verify(token, Date.UTC(2026, 10, 27, 12))).toEqual({ ok: true, draftId: draft.id, workspaceId: draft.workspaceId, expiresAt });
  });
  it("expires", () => {
    const { token } = links.sign(draft, 0);
    expect(links.verify(token, LINK_TTL_HOURS * 3600 * 1000 - 1).ok).toBe(true);
    expect(links.verify(token, LINK_TTL_HOURS * 3600 * 1000)).toEqual({ ok: false, reason: "expired" });
  });
  it("refuses a changed, forged or foreign link", () => {
    const { token } = links.sign(draft);
    const [payload, mac] = token.split(".") as [string, string];
    const other = Buffer.from(JSON.stringify({ d: "cmp-2:other", w: "mcp:default", e: 9_999_999_999 })).toString("base64url");
    for (const bad of [`${other}.${mac}`, `${payload}.${mac.slice(0, -1)}${mac.endsWith("A") ? "Q" : "A"}`, `${payload}.`, "", "not-a-token", `${payload}`]) expect(links.verify(bad)).toEqual({ ok: false, reason: "invalid" });
    expect(draftLinks("a-different-secret-0123456789").verify(token)).toEqual({ ok: false, reason: "invalid" });
    // Every single-character change to a token is refused.
    for (let i = 0; i < token.length; i++) {
      const swapped = token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
      if (swapped !== token) expect(links.verify(swapped).ok).toBe(false);
    }
  });
});
