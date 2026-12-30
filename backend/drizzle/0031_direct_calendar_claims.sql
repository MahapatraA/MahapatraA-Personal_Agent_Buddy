CREATE TABLE "calendar_action_claims" (
	"user_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"identity" text NOT NULL,
	"exact" text NOT NULL,
	"result_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"event_end" timestamp with time zone NOT NULL,
	CONSTRAINT "calendar_action_claims_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "calendar_action_claims" ADD CONSTRAINT "calendar_action_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_action_owner_identity_idx" ON "calendar_action_claims" USING btree ("user_id","identity");--> statement-breakpoint
CREATE INDEX "calendar_action_end_idx" ON "calendar_action_claims" USING btree ("event_end");