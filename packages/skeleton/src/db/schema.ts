// Drizzle schema for the shared `bones` tables (plan §6, Requirement 21). Money is integer
// micro-dollars in bigint columns; times are timestamptz. Phases 2 and 3 add columns by migration.
import { sql } from "drizzle-orm";
import { bigint, boolean, customType, date, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const bones = pgSchema("bones");

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const tasks = bones.table(
  "tasks",
  {
    id: text("id").primaryKey(),
    appId: text("app_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    code: text("code").notNull(),
    traceId: text("trace_id").notNull(),
    status: text("status").notNull(),
    input: jsonb("input").notNull(),
    state: jsonb("state"),
    result: jsonb("result"),
    stopKind: text("stop_kind"),
    errorClass: text("error_class"),
    errorMessage: text("error_message"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set by POST /api/tasks/:id/stop; read before each step and attempt (03 Requirement 13.4). */
    stopRequested: boolean("stop_requested").notNull().default(false),
    // 0004: the runner that holds the task, and until when; renewed while it runs, so a second runner stands back.
    claimedBy: text("claimed_by"),
    claimUntil: timestamp("claim_until", { withTimezone: true }),
  },
  (t) => [index("tasks_app_workspace_created_idx").on(t.appId, t.workspaceId, t.createdAt)],
);

export const spans = bones.table(
  "spans",
  {
    spanId: text("span_id").primaryKey(),
    traceId: text("trace_id").notNull(),
    parentSpanId: text("parent_span_id"),
    taskId: text("task_id"),
    name: text("name").notNull(),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }).notNull(),
    statusCode: text("status_code").notNull(),
    statusMessage: text("status_message"),
    attributes: jsonb("attributes").notNull().default({}),
    events: jsonb("events").notNull().default([]),
  },
  (t) => [index("spans_trace_idx").on(t.traceId), index("spans_task_idx").on(t.taskId)],
);

export const spend = bones.table(
  "spend",
  {
    appId: text("app_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    spentMicros: bigint("spent_micros", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.workspaceId, t.day] })],
);

export const approvals = bones.table(
  "approvals",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    decidedBy: text("decided_by"),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // 0002 (02-skeleton-complete, Requirement 8.2)
    workspaceId: text("workspace_id"),
    step: text("step"),
    reversible: boolean("reversible"),
    external: boolean("external"),
    rule: text("rule"),
    summary: text("summary"),
    preview: jsonb("preview"),
    reason: text("reason"),
  },
  (t) => [index("approvals_task_idx").on(t.taskId)],
);

export const auditEvents = bones.table("audit_events", {
  id: text("id").primaryKey(),
  taskId: text("task_id"),
  actor: text("actor").notNull(),
  event: text("event").notNull(),
  detail: jsonb("detail"),
  createdAt: createdAt(),
  workspaceId: text("workspace_id"),
  onBehalfOf: text("on_behalf_of"),
});

export const evalRuns = bones.table("eval_runs", {
  id: text("id").primaryKey(),
  appId: text("app_id").notNull(),
  setName: text("set_name").notNull(),
  gitSha: text("git_sha"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  summary: jsonb("summary"),
  provider: text("provider"),
  models: jsonb("models"),
  harnessVersion: text("harness_version"),
  k: integer("k"),
  costMicros: bigint("cost_micros", { mode: "number" }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const evalResults = bones.table("eval_results", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull(),
  taskKey: text("task_key").notNull(),
  trial: integer("trial").notNull(),
  passed: boolean("passed").notNull(),
  score: doublePrecision("score"),
  costMicros: bigint("cost_micros", { mode: "number" }),
  detail: jsonb("detail"),
  latencyMs: integer("latency_ms"),
  taskId: text("task_id"),
});

export const feedback = bones.table("feedback", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  rating: integer("rating").notNull(),
  note: text("note"),
  createdAt: createdAt(),
  caller: text("caller"),
  correction: jsonb("correction"),
});
/** Per-caller request counts per minute for the MCP rate limit, shared by every instance (INT-08). */
export const rateLimits = bones.table(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/** Background work, claimed with SELECT ... FOR UPDATE SKIP LOCKED under a lease (HAR-03, D-119). */
export const jobs = bones.table(
  "jobs",
  {
    id: text("id").primaryKey(),
    appId: text("app_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    taskId: text("task_id"),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("jobs_app_status_run_after_idx").on(t.appId, t.status, t.runAfter), index("jobs_task_idx").on(t.taskId)],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/** Documents for retrieval-answer, searched with Postgres full-text search (D-110). */
export const documents = bones.table(
  "documents",
  {
    id: text("id").primaryKey(),
    appId: text("app_id").notNull(),
    workspaceId: text("workspace_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    tsv: tsvector("tsv").generatedAlwaysAs(sql`to_tsvector('english'::regconfig, coalesce("title", '') || ' ' || coalesce("body", ''))`),
    createdAt: createdAt(),
  },
  (t) => [index("documents_tsv_idx").using("gin", t.tsv), index("documents_app_workspace_idx").on(t.appId, t.workspaceId)],
);

export const BONES_TABLES = ["tasks", "spans", "approvals", "audit_events", "eval_runs", "eval_results", "feedback", "spend", "rate_limits", "jobs", "documents"] as const;
