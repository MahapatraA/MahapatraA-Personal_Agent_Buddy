CREATE TABLE "calendar_connections" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"refresh_token_ciphertext" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_oauth_attempts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"state_hash" text NOT NULL,
	"verifier_ciphertext" text NOT NULL,
	"code_ciphertext" text,
	"proof_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "calendar_oauth_attempts_state_hash_unique" UNIQUE("state_hash")
);
--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "include_gmail" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "briefing_preferences" ADD COLUMN "include_calendar" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "calendar_status" text DEFAULT 'not_requested' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "events" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_briefings" ADD COLUMN "calendar_truncated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD CONSTRAINT "calendar_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_oauth_attempts" ADD CONSTRAINT "calendar_oauth_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_oauth_expiry_idx" ON "calendar_oauth_attempts" USING btree ("expires_at");