CREATE TABLE "ocean_proposal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_name" text NOT NULL,
	"kind" text NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"subject_version" text,
	"params" jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"decided_by_id" text,
	"decided_at" timestamp,
	"error_code" text,
	CONSTRAINT "ocean_proposal_source_check" CHECK ("ocean_proposal"."source" in ('mcp')),
	CONSTRAINT "ocean_proposal_kind_check" CHECK ("ocean_proposal"."kind" in ('create_person', 'update_person', 'create_company', 'update_company', 'create_deal', 'update_deal', 'create_task', 'add_note')),
	CONSTRAINT "ocean_proposal_state_check" CHECK ("ocean_proposal"."state" in ('pending', 'approved', 'rejected', 'expired')),
	CONSTRAINT "ocean_proposal_subject_check" CHECK (("ocean_proposal"."subject_type" is null) = ("ocean_proposal"."subject_id" is null) and "ocean_proposal"."subject_type" in ('person', 'company', 'deal'))
);
--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ocean_proposal_pending_idx" ON "ocean_proposal" USING btree ("created_at") WHERE "ocean_proposal"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "ocean_proposal_source_idx" ON "ocean_proposal" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "ocean_proposal_subject_idx" ON "ocean_proposal" USING btree ("subject_id");