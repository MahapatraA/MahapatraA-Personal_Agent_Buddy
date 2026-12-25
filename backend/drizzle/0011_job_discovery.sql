CREATE TABLE "discovered_jobs" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"provider" text NOT NULL,
	"board" text NOT NULL,
	"company" text NOT NULL,
	"title" text NOT NULL,
	"location" text NOT NULL,
	"url" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"discovered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "discovered_jobs_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "discovery_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"last_search_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "discovered_jobs" ADD CONSTRAINT "discovered_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_state" ADD CONSTRAINT "discovery_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discovered_jobs_seen_idx" ON "discovered_jobs" USING btree ("user_id","observed_at");--> statement-breakpoint
CREATE INDEX "discovered_jobs_retention_idx" ON "discovered_jobs" USING btree ("observed_at");