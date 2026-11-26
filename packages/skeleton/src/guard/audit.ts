// The audit log (SEC-03): every action is recorded against the agent and the person it acts for.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbHandle } from "../db/client.ts";
import { GuardError } from "../errors.ts";
import { createRedactor, type Redactor } from "../trace/redact.ts";

export interface AuditEvent {
  actor: string;
  onBehalfOf: string;
  event: string;
  taskId?: string | null;
  workspaceId?: string | null;
  detail?: unknown;
}

export async function audit(db: Pick<DbHandle, "execute">, e: AuditEvent, redactor: Redactor = createRedactor(process.env)): Promise<string> {
  if (!e.actor?.trim() || !e.onBehalfOf?.trim()) throw new GuardError("an audit event needs both an actor and the person or workspace it acted for (SEC-03)");
  const id = randomUUID();
  const detail = e.detail === undefined ? null : JSON.stringify(redactor(e.detail));
  await db.execute(sql`
    insert into bones.audit_events (id, task_id, actor, event, detail, workspace_id, on_behalf_of)
    values (${id}, ${e.taskId ?? null}, ${e.actor}, ${e.event}, ${detail}::jsonb, ${e.workspaceId ?? null}, ${e.onBehalfOf})`);
  return id;
}
