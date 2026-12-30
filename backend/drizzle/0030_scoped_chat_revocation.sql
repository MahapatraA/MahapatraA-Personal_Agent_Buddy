CREATE TABLE "revoked_chat_grants" (
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"grant" uuid NOT NULL,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revoked_chat_grants_user_id_session_id_scope_grant_pk" PRIMARY KEY("user_id","session_id","scope","grant")
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "actions_grant" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "memory_grant" uuid;--> statement-breakpoint
ALTER TABLE "revoked_chat_grants" ADD CONSTRAINT "revoked_chat_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;