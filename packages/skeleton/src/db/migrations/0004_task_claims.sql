ALTER TABLE "bones"."tasks" ADD COLUMN "claimed_by" text;--> statement-breakpoint
ALTER TABLE "bones"."tasks" ADD COLUMN "claim_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "approvals_task_idx" ON "bones"."approvals" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "spans_task_idx" ON "bones"."spans" USING btree ("task_id");