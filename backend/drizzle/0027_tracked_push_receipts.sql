CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone,
	"display" text
);
--> statement-breakpoint
ALTER TABLE "notification_devices" ADD COLUMN "tracked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_installation_id_notification_devices_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."notification_devices"("installation_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_request_idx" ON "notification_deliveries" USING btree ("installation_id","family_id","kind","request_id");--> statement-breakpoint
CREATE INDEX "notification_delivery_created_idx" ON "notification_deliveries" USING btree ("created_at");