// The clarification email, as an approved external action (HAR-08, SEC-06). The comparison finishes first; asking a
// supplier is a separate act that waits for a person's approval and then lands in a labelled demo outbox. Exhume
// never sends real email: there is no mail credential in the app.
//
// The approval can be decided on the Outbox, through the skeleton's generic /api/approvals route, or through an
// approval link from the MCP tool. Whichever route decides, the outbox row follows the approval's decision, once
// (`syncOutbox`), and a second decision is a 409, never a 500.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { GuardError, audit, decideApproval, requireApproval, sql, type AppServer } from "@ossuary/skeleton";
import type { Analysis } from "./analysis.ts";
import { draftClarification } from "./clarify.ts";
import { addOutbox, getComparison, getDocs, getOutbox, type OutboxRow } from "./store/index.ts";

type Db = Awaited<ReturnType<AppServer["db"]>>;

/** Our own safe version of a file name for a template: letters, digits, dots, dashes and spaces. */
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, "").slice(0, 80) || "your quotation";

export interface Draft extends OutboxRow {
  asks: string[];
}
export class ClarifyError extends Error {
  override name = "ClarifyError";
  /** The HTTP status the routes answer with: 404 for a draft that isn't the caller's, 409 for the rest. */
  constructor(
    message: string,
    readonly status: 404 | 409 = 409,
  ) {
    super(message);
  }
}

const STATUS_TEXT: Record<OutboxRow["status"], string> = { drafted: "waiting for approval", approved: "approved", delivered_to_demo_outbox: "approved and in the demo outbox", rejected: "rejected" };

export async function draftEmail(server: AppServer, workspaceId: string, comparisonId: string, supplierId: string): Promise<Draft> {
  const db = await server.db();
  const comparison = await getComparison(db, workspaceId, comparisonId);
  if (!comparison?.result) throw new ClarifyError("that comparison isn't ready");
  const analysis = comparison.result as Analysis;
  const summary = analysis.suppliers.find((s) => s.supplierId === supplierId);
  const doc = (await getDocs(db, comparisonId)).find((d) => d.supplierId === supplierId);
  if (!summary || !doc) throw new ClarifyError("that supplier isn't in this comparison");
  if (summary.askable.length === 0) throw new ClarifyError("this supplier left nothing out that they can be asked for");
  // Only this supplier's own gaps and contact go in the draft; nothing about any other supplier (requirement 18).
  const draft = draftClarification({ supplierName: summary.supplier, contactName: doc.extraction.contact?.name, contactEmail: doc.extraction.contact?.email, missing: summary.missing, fileName: safeName(doc.filename) });
  // One draft waits per supplier: asking again while one waits returns that one.
  await syncOutbox(db, workspaceId);
  const waiting = (await db.execute(sql`select id from exhume.outbox where workspace_id = ${workspaceId} and comparison_id = ${comparisonId} and supplier_id = ${supplierId} and status = 'drafted' order by created_at desc limit 1`))[0];
  if (waiting) return { ...(await getOutbox(db, workspaceId, String(waiting.id)))!, asks: draft.asks };
  // A fresh approval and outbox row per draft, so a supplier can be asked again after a reject (L3).
  const instance = `${supplierId}:${randomBytes(6).toString("base64url")}`;
  const outcome = await requireApproval(
    { db, policy: server.app.policy, taskId: comparison.taskId, workspaceId, stepKey: "clarify", actor: "exhume", onBehalfOf: `workspace:${workspaceId}` },
    { name: "clarify", summary: `Send a clarification email to ${summary.supplier}'s contact (demo outbox, nothing is sent)`, reversible: false, external: true, preview: { to: draft.to, subject: draft.subject, body: draft.body }, instance },
  );
  const id = `${comparisonId}:${instance}`;
  await addOutbox(db, { id, workspaceId, comparisonId, supplierId, to: draft.to, subject: draft.subject, body: draft.body, approvalId: outcome.approvalId });
  await syncOutbox(db, workspaceId, id); // a policy that decides at once (auto or forbidden) is followed straight away
  return { ...(await getOutbox(db, workspaceId, id))!, asks: draft.asks };
}

/**
 * Brings drafted outbox rows into line with their approval's decision, whichever route made it. Idempotent: a row
 * moves once, and the delivery is audited once. Approved (or allowed by policy) lands in the demo outbox; rejected
 * (or forbidden) is rejected.
 */
export async function syncOutbox(db: Db, workspaceId: string, outboxId?: string): Promise<void> {
  const rows = await db.execute(sql`select o.id, o.supplier_id, a.status as decision, a.task_id from exhume.outbox o join bones.approvals a on a.id = o.approval_id
    where o.workspace_id = ${workspaceId} and o.status = 'drafted' and a.status <> 'pending' ${outboxId === undefined ? sql`` : sql`and o.id = ${outboxId}`}`);
  for (const r of rows) {
    const next: OutboxRow["status"] = r.decision === "approved" || r.decision === "auto" ? "delivered_to_demo_outbox" : "rejected";
    const moved = await db.execute(sql`update exhume.outbox set status = ${next} where id = ${String(r.id)} and status = 'drafted' returning id`);
    if (moved.length > 0 && next === "delivered_to_demo_outbox") {
      await audit(db, { actor: "exhume", onBehalfOf: `workspace:${workspaceId}`, event: "outbox.delivered_to_demo_outbox", taskId: String(r.task_id), workspaceId, detail: { supplierId: String(r.supplier_id) } });
    }
  }
}

/**
 * A person's decision on a draft. Approving delivers it to the demo outbox; nothing leaves the app. A draft already
 * decided (here, through the generic approvals route, or a moment ago by someone else) answers 409 and the outbox
 * row follows that earlier decision.
 */
export async function decideDraft(server: AppServer, workspaceId: string, outboxId: string, decision: "approved" | "rejected", decidedBy = `workspace:${workspaceId}`): Promise<OutboxRow> {
  const db = await server.db();
  await syncOutbox(db, workspaceId, outboxId);
  const row = await getOutbox(db, workspaceId, outboxId);
  if (!row) throw new ClarifyError("that draft isn't in this workspace", 404);
  if (row.status !== "drafted") throw new ClarifyError(`that draft is already ${STATUS_TEXT[row.status]}`);
  if (!row.approvalId) throw new ClarifyError("that draft has no approval record");
  try {
    await decideApproval(db, { id: row.approvalId, decision, decidedBy });
  } catch (err) {
    if (!(err instanceof GuardError)) throw err;
    // Not pending any more: decided through another route first. Follow that decision and say so.
    await syncOutbox(db, workspaceId, outboxId);
    const now = await getOutbox(db, workspaceId, outboxId);
    throw new ClarifyError(`that draft is already ${STATUS_TEXT[now?.status ?? "drafted"]}`);
  }
  await syncOutbox(db, workspaceId, outboxId);
  return (await getOutbox(db, workspaceId, outboxId))!;
}

// ---- approval links ---------------------------------------------------------------------------------------------
// MCP callers work in their own workspace (`mcp:<caller>`), which no browser cookie names, so the draft_clarification
// tool hands out a capability link instead: signed with a key derived from WORKSPACE_SECRET, scoped to one draft,
// and expiring. Whoever holds it can view that draft and approve or reject it, and nothing else.

export const LINK_TTL_HOURS = 24;
export type LinkCheck = { ok: true; draftId: string; workspaceId: string; expiresAt: string } | { ok: false; reason: "invalid" | "expired" };
export interface DraftLinks {
  sign(draft: { id: string; workspaceId: string }, now?: number): { token: string; expiresAt: string };
  verify(token: string, now?: number): LinkCheck;
}

export function draftLinks(secret: string): DraftLinks {
  // Its own key, so a link and a workspace cookie can never stand in for each other.
  const key = createHmac("sha256", secret).update("exhume/draft-link/v1").digest();
  const mac = (payload: string) => createHmac("sha256", key).update(payload).digest("base64url");
  return {
    sign({ id, workspaceId }, now = Date.now()) {
      const e = Math.floor(now / 1000) + LINK_TTL_HOURS * 3600;
      const payload = Buffer.from(JSON.stringify({ d: id, w: workspaceId, e })).toString("base64url");
      return { token: `${payload}.${mac(payload)}`, expiresAt: new Date(e * 1000).toISOString() };
    },
    verify(token, now = Date.now()) {
      const dot = token.lastIndexOf(".");
      if (token.length > 1000 || dot < 1) return { ok: false, reason: "invalid" };
      const payload = token.slice(0, dot);
      const given = Buffer.from(token.slice(dot + 1));
      const want = Buffer.from(mac(payload));
      if (given.length !== want.length || !timingSafeEqual(given, want)) return { ok: false, reason: "invalid" };
      let v: { d?: unknown; w?: unknown; e?: unknown };
      try {
        v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as typeof v;
      } catch {
        return { ok: false, reason: "invalid" };
      }
      if (typeof v.d !== "string" || typeof v.w !== "string" || typeof v.e !== "number") return { ok: false, reason: "invalid" };
      if (v.e * 1000 <= now) return { ok: false, reason: "expired" };
      return { ok: true, draftId: v.d, workspaceId: v.w, expiresAt: new Date(v.e * 1000).toISOString() };
    },
  };
}
