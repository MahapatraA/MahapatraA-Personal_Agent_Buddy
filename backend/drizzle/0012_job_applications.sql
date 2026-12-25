CREATE TABLE "job_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"job" jsonb NOT NULL,
	"requirements" text NOT NULL,
	"facts" text NOT NULL,
	"cover_note" text NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"review_hash" text,
	"review_expires_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_applications_owner_job_idx" ON "job_applications" USING btree ("user_id","job_key");--> statement-breakpoint
CREATE INDEX "job_applications_retention_idx" ON "job_applications" USING btree ("updated_at");