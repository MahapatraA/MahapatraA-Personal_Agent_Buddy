ALTER TABLE "briefing_preferences" ADD COLUMN "include_gmail_digest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "gmail_digest" jsonb;