CREATE TABLE "gmail_briefing_checkpoints" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"binding_id" uuid NOT NULL,
	"cursor" jsonb NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gmail_briefing_reviewed" (
	"user_id" uuid NOT NULL,
	"binding_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	CONSTRAINT "gmail_briefing_reviewed_user_id_binding_id_message_id_pk" PRIMARY KEY("user_id","binding_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "briefing_reference_hash" text;--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "include_reminders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "incremental_gmail_batch" integer;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "gmail_binding_id" uuid;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "incremental_review" jsonb;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "reminders" jsonb;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "reminder_status" text;--> statement-breakpoint
ALTER TABLE "gmail_briefing_checkpoints" ADD CONSTRAINT "gmail_briefing_checkpoints_user_id_google_connections_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."google_connections"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gmail_briefing_reviewed" ADD CONSTRAINT "gmail_briefing_reviewed_user_id_google_connections_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."google_connections"("user_id") ON DELETE cascade ON UPDATE no action;