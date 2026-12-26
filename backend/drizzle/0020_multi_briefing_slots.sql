ALTER TABLE "daily_briefings" DROP CONSTRAINT "daily_briefings_user_id_local_date_pk";--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "times" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "next_slot" text;--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "voice_call" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "slot" text DEFAULT 'legacy' NOT NULL;
--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD CONSTRAINT "daily_briefings_user_id_local_date_slot_pk" PRIMARY KEY("user_id","local_date","slot");
