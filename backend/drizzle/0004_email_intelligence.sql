CREATE TABLE "email_analysis_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"destination" text NOT NULL,
	"model" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consented_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "email_analysis_requests" ADD CONSTRAINT "email_analysis_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_analysis_requests_user_idx" ON "email_analysis_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "email_analysis_requests_expiry_idx" ON "email_analysis_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "email_analysis_requests_consent_idx" ON "email_analysis_requests" USING btree ("consented_at");