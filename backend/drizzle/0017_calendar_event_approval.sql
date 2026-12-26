ALTER TYPE "public"."approval_kind" ADD VALUE 'calendar_create';--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "connection_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "write_access" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_oauth_attempts" ADD COLUMN "write_access" boolean DEFAULT false NOT NULL;