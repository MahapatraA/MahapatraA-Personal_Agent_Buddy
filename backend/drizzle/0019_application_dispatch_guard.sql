CREATE TABLE "application_dispatches" (
	"user_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	CONSTRAINT "application_dispatches_user_id_job_key_pk" PRIMARY KEY("user_id","job_key")
);
--> statement-breakpoint
ALTER TABLE "application_dispatches" ADD CONSTRAINT "application_dispatches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_dispatches_retention_idx" ON "application_dispatches" USING btree ("claimed_at");