ALTER TABLE "briefing_preferences" ADD COLUMN "include_jobs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "jobs_status" text DEFAULT 'not_requested' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "jobs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "jobs_truncated" boolean DEFAULT false NOT NULL;