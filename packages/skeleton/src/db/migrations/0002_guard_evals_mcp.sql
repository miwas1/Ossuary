CREATE TABLE "bones"."rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "reversible" boolean;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "external" boolean;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "rule" text;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "preview" jsonb;--> statement-breakpoint
ALTER TABLE "bones"."approvals" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "bones"."audit_events" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "bones"."audit_events" ADD COLUMN "on_behalf_of" text;--> statement-breakpoint
ALTER TABLE "bones"."eval_results" ADD COLUMN "latency_ms" integer;--> statement-breakpoint
ALTER TABLE "bones"."eval_results" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "models" jsonb;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "harness_version" text;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "k" integer;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "bones"."eval_runs" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bones"."feedback" ADD COLUMN "caller" text;--> statement-breakpoint
ALTER TABLE "bones"."feedback" ADD COLUMN "correction" jsonb;