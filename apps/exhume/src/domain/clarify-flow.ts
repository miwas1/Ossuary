// The clarification email, as an approved external action (HAR-08, SEC-06). The comparison finishes first; asking a
// supplier is a separate act that waits for a person's approval and then lands in a labelled demo outbox. Exhume
// never sends real email: there is no mail credential in the app.
import { audit, decideApproval, requireApproval, type AppServer } from "@ossuary/skeleton";
import { draftClarification } from "./clarify.ts";
import type { Analysis } from "./analysis.ts";
import { addOutbox, getComparison, getDocs, getOutbox, setOutboxStatus, type OutboxRow } from "./store/index.ts";

/** Our own safe version of a file name for a template: letters, digits, dots, dashes and spaces. */
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, "").slice(0, 80) || "your quotation";

export interface Draft extends OutboxRow {
  asks: string[];
}
export class ClarifyError extends Error {
  override name = "ClarifyError";
}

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
  const outcome = await requireApproval(
    { db, policy: server.app.policy, taskId: comparison.taskId, workspaceId, stepKey: "clarify", actor: "exhume", onBehalfOf: `workspace:${workspaceId}` },
    { name: "clarify", summary: `Send a clarification email to ${summary.supplier}'s contact (demo outbox, nothing is sent)`, reversible: false, external: true, preview: { to: draft.to, subject: draft.subject, body: draft.body }, instance: supplierId },
  );
  const id = `${comparisonId}:${supplierId}`;
  await addOutbox(db, { id, workspaceId, comparisonId, supplierId, to: draft.to, subject: draft.subject, body: draft.body, approvalId: outcome.approvalId });
  const row = (await getOutbox(db, workspaceId, id))!;
  return { ...row, asks: draft.asks };
}

/** A person's decision on a draft. Approving delivers it to the demo outbox; nothing leaves the app. */
export async function decideDraft(server: AppServer, workspaceId: string, outboxId: string, decision: "approved" | "rejected"): Promise<OutboxRow> {
  const db = await server.db();
  const row = await getOutbox(db, workspaceId, outboxId);
  if (!row) throw new ClarifyError("that draft isn't in this workspace");
  if (row.status !== "drafted") throw new ClarifyError(`that draft is already ${row.status.replace(/_/g, " ")}`);
  if (!row.approvalId) throw new ClarifyError("that draft has no approval record");
  await decideApproval(db, { id: row.approvalId, decision, decidedBy: `workspace:${workspaceId}` });
  const comparison = await getComparison(db, workspaceId, row.comparisonId);
  if (decision === "approved") {
    await setOutboxStatus(db, outboxId, "delivered_to_demo_outbox");
    await audit(db, { actor: "exhume", onBehalfOf: `workspace:${workspaceId}`, event: "outbox.delivered_to_demo_outbox", taskId: comparison?.taskId ?? row.comparisonId, workspaceId, detail: { supplierId: row.supplierId } });
  } else await setOutboxStatus(db, outboxId, "rejected");
  return (await getOutbox(db, workspaceId, outboxId))!;
}
