ALTER TABLE "agent_runs" ADD COLUMN "request_identity" text;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "semantic_identity" text;--> statement-breakpoint
CREATE INDEX "approvals_owner_semantic_idx" ON "approvals" USING btree ("user_id","kind","semantic_identity");