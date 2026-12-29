CREATE TABLE "agent_tool_contexts" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"context" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "google_connections" ADD COLUMN "binding_id" uuid;--> statement-breakpoint
ALTER TABLE "google_oauth_attempts" ADD COLUMN "intended_email" text;--> statement-breakpoint
ALTER TABLE "agent_tool_contexts" ADD CONSTRAINT "agent_tool_contexts_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_tool_contexts_expiry_idx" ON "agent_tool_contexts" USING btree ("expires_at");