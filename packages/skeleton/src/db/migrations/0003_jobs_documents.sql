CREATE TABLE "bones"."documents" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, coalesce("title", '') || ' ' || coalesce("body", ''))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bones"."jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"task_id" text,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bones"."tasks" ADD COLUMN "stop_requested" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_tsv_idx" ON "bones"."documents" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "documents_app_workspace_idx" ON "bones"."documents" USING btree ("app_id","workspace_id");--> statement-breakpoint
CREATE INDEX "jobs_app_status_run_after_idx" ON "bones"."jobs" USING btree ("app_id","status","run_after");--> statement-breakpoint
CREATE INDEX "jobs_task_idx" ON "bones"."jobs" USING btree ("task_id");