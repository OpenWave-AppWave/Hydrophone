CREATE TABLE "ocean_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"type" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin" text DEFAULT 'hydrophone' NOT NULL,
	"actor_id" text,
	"occurred_at" timestamp NOT NULL,
	"not_before" timestamp,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp NOT NULL,
	"lease_until" timestamp,
	"lease_token" uuid,
	"error_code" text,
	"result" jsonb,
	"finished_at" timestamp,
	CONSTRAINT "ocean_outbox_state_check" CHECK ("ocean_outbox"."state" in ('pending', 'delivered', 'rejected', 'dead'))
);
--> statement-breakpoint
ALTER TABLE "ocean_proposal" DROP CONSTRAINT "ocean_proposal_source_check";--> statement-breakpoint
ALTER TABLE "ocean_proposal" DROP CONSTRAINT "ocean_proposal_kind_check";--> statement-breakpoint
ALTER TABLE "ocean_outbox" ADD CONSTRAINT "ocean_outbox_connection_id_app_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."app_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ocean_outbox" ADD CONSTRAINT "ocean_outbox_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ocean_outbox_due_idx" ON "ocean_outbox" USING btree ("next_attempt_at") WHERE "ocean_outbox"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "ocean_outbox_subject_idx" ON "ocean_outbox" USING btree ("subject_id");--> statement-breakpoint
CREATE INDEX "ocean_outbox_connection_idx" ON "ocean_outbox" USING btree ("connection_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "ocean_outbox_status_idx" ON "ocean_outbox" USING btree ("connection_id","subject_id") WHERE "ocean_outbox"."type" = 'record.status' and "ocean_outbox"."state" = 'pending' and "ocean_outbox"."attempts" = 0;--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_source_check" CHECK ("ocean_proposal"."source" in ('mcp', 'connection'));--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_kind_check" CHECK ("ocean_proposal"."kind" in ('create_person', 'update_person', 'create_company', 'update_company', 'create_deal', 'update_deal', 'create_task', 'add_note', 'erase_person'));