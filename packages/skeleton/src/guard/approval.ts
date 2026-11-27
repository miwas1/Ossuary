// The approval gate (HAR-08, SEC-06): policy.approval decides whether an action runs, waits for a
// person, or is refused. Every outcome is an approvals row; a pending one pauses the task (D-85).
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { GuardError } from "../errors.ts";
import type { Approval, Policy } from "../manifest/policy.ts";
import { audit } from "./audit.ts";

export interface ProposedAction {
  name: string;
  /** What will happen, to what, in one sentence (the action preview). */
  summary: string;
  reversible: boolean;
  /** Leaves the app: send, publish, export. Gated like an irreversible action. */
  external?: boolean;
  preview?: unknown;
  /**
   * Tells apart two proposals of the same action in one step. The tool loop sets it from the turn, the
   * call ID and a hash of the input, so an approval covers exactly the call a person saw (D-126).
   */
  instance?: string;
}

export type ApprovalStatus = "approved" | "auto" | "pending" | "rejected" | "forbidden";

export interface ApprovalOutcome {
  status: ApprovalStatus;
  approvalId: string;
  rule: Approval;
}

/** Which rule applies: the irreversible one for anything irreversible or external (Requirement 5.3). */
export function approvalRule(policy: Pick<Policy, "approval">, action: Pick<ProposedAction, "reversible" | "external">): Approval {
  return action.reversible && !action.external ? policy.approval.reversible : policy.approval.irreversible;
}

/** The status a fresh request gets under `rule`. */
export function initialStatus(rule: Approval): Exclude<ApprovalStatus, "approved" | "rejected"> {
  if (rule === "forbidden") return "forbidden";
  if (rule === "approve") return "pending";
  return "auto";
}

export interface GateContext {
  db: Pick<DbHandle, "execute">;
  policy: Pick<Policy, "approval">;
  taskId: string;
  workspaceId: string;
  /** Unique within the task: the step's state key. */
  stepKey: string;
  actor: string;
  onBehalfOf: string;
}

/** The approvals row a request uses: task, step, action and the proposal's instance, if any. */
export function approvalId(g: Pick<GateContext, "taskId" | "stepKey">, action: Pick<ProposedAction, "name" | "instance">): string {
  return `${g.taskId}:${g.stepKey}:${action.name}${action.instance ? `:${action.instance}` : ""}`;
}

export async function requireApproval(g: GateContext, action: ProposedAction): Promise<ApprovalOutcome> {
  const id = approvalId(g, action);
  const rule = approvalRule(g.policy, action);
  const rows = await g.db.execute(sql`select status from bones.approvals where id = ${id}`);
  const existing = rows[0]?.status as ApprovalStatus | undefined;
  if (existing === "approved" || existing === "rejected" || existing === "auto" || existing === "forbidden") {
    return { status: existing, approvalId: id, rule };
  }
  const status = initialStatus(rule);
  if (existing === "pending" && status !== "pending") {
    // The rule changed while a person was asked (a new policy, or a proposal that is now reversible): the policy
    // decides the row before the action runs, so it can't be rejected after the fact.
    const closed = await g.db.execute(sql`
      update bones.approvals set status = ${status}, decided_by = 'policy', decided_at = now(), rule = ${rule}, reason = ${`the ${rule} rule now applies`}
      where id = ${id} and status = 'pending' returning id`);
    if (closed.length === 0) return requireApproval(g, action); // a person decided it just now: that decision stands
    await audit(g.db, { actor: g.actor, onBehalfOf: g.onBehalfOf, event: `approval.${status}`, taskId: g.taskId, workspaceId: g.workspaceId, detail: { action: action.name, rule, approvalId: id, by: "policy" } });
    return { status, approvalId: id, rule };
  }
  if (existing === undefined) {
    await g.db.execute(sql`
      insert into bones.approvals (id, task_id, action, status, workspace_id, step, reversible, external, rule, summary, preview)
      values (${id}, ${g.taskId}, ${action.name}, ${status}, ${g.workspaceId}, ${g.stepKey}, ${action.reversible}, ${action.external ?? false},
              ${rule}, ${action.summary}, ${action.preview === undefined ? null : JSON.stringify(action.preview)}::jsonb)
      on conflict (id) do nothing`);
    await audit(g.db, { actor: g.actor, onBehalfOf: g.onBehalfOf, event: `approval.${status}`, taskId: g.taskId, workspaceId: g.workspaceId, detail: { action: action.name, rule, approvalId: id } });
  }
  return { status, approvalId: id, rule };
}

/** A person decides a pending approval. Only a pending row can be decided, once (Requirement 5.7). */
export async function decideApproval(
  db: Pick<DbHandle, "execute">,
  d: { id: string; decision: "approved" | "rejected"; decidedBy: string; reason?: string },
): Promise<void> {
  if (!d.decidedBy.trim()) throw new GuardError("decidedBy names the person who decided");
  const rows = await db.execute(sql`
    update bones.approvals set status = ${d.decision}, decided_by = ${d.decidedBy}, decided_at = now(), reason = ${d.reason ?? null}
    where id = ${d.id} and status = 'pending' returning task_id, workspace_id`);
  const row = rows[0];
  if (!row) throw new GuardError(`approval ${d.id} is not pending`);
  await audit(db, { actor: `person:${d.decidedBy}`, onBehalfOf: `person:${d.decidedBy}`, event: `approval.${d.decision}`, taskId: String(row.task_id), workspaceId: (row.workspace_id as string | null) ?? null, detail: { approvalId: d.id, reason: d.reason ?? null } });
}

/**
 * Close a task's pending approvals once the task has ended without them (stopped or failed), so none is left
 * listed for a person to decide. Each is recorded as rejected by the system, which a later request also honours.
 */
export async function withdrawPending(db: Pick<DbHandle, "execute">, w: { taskId: string; actor: string; onBehalfOf: string; reason: string }): Promise<number> {
  const rows = await db.execute(sql`
    update bones.approvals set status = 'rejected', decided_by = 'system', decided_at = now(), reason = ${w.reason}
    where task_id = ${w.taskId} and status = 'pending' returning id, workspace_id`);
  for (const r of rows) {
    await audit(db, { actor: w.actor, onBehalfOf: w.onBehalfOf, event: "approval.withdrawn", taskId: w.taskId, workspaceId: (r.workspace_id as string | null) ?? null, detail: { approvalId: String(r.id), reason: w.reason } });
  }
  return rows.length;
}
