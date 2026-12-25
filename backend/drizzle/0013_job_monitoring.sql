ALTER TYPE "public"."background_job_kind" ADD VALUE 'job_monitor';--> statement-breakpoint
CREATE TABLE "job_monitoring" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"query" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"time" text DEFAULT '08:00' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"push" boolean DEFAULT false NOT NULL,
	"source_fingerprint" text DEFAULT '' NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_id" uuid,
	"last_run" jsonb
);
--> statement-breakpoint
ALTER TABLE "job_monitoring" ADD CONSTRAINT "job_monitoring_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_monitoring_due_idx" ON "job_monitoring" USING btree ("enabled","next_run_at");