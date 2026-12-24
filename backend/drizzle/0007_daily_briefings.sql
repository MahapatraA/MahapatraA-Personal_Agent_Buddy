ALTER TYPE "public"."background_job_kind" ADD VALUE 'briefing';--> statement-breakpoint
CREATE TABLE "briefing_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"time" text NOT NULL,
	"timezone" text NOT NULL,
	"push" boolean NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"next_run_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "daily_briefings" (
	"user_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	"source_status" text NOT NULL,
	"emails" jsonb NOT NULL,
	"truncated" boolean NOT NULL,
	CONSTRAINT "daily_briefings_user_id_local_date_pk" PRIMARY KEY("user_id","local_date")
);
--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD CONSTRAINT "briefing_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD CONSTRAINT "daily_briefings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "briefing_preferences_due_idx" ON "briefing_preferences" USING btree ("enabled","next_run_at");--> statement-breakpoint
CREATE INDEX "daily_briefings_retention_idx" ON "daily_briefings" USING btree ("generated_at");