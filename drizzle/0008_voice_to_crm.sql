CREATE TABLE "voice_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"note_id" uuid,
	"record_type" text NOT NULL,
	"record_id" uuid NOT NULL,
	"field" text,
	"before" jsonb,
	"after" jsonb,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "voice_change_record_type_check" CHECK ("voice_change"."record_type" in ('person', 'company', 'deal', 'task', 'note'))
);
--> statement-breakpoint
CREATE TABLE "voice_proposal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"note_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid,
	"payload" jsonb NOT NULL,
	"candidates" jsonb,
	"status" text DEFAULT 'proposed' NOT NULL,
	"result_id" uuid,
	"error" text,
	CONSTRAINT "voice_proposal_kind_check" CHECK ("voice_proposal"."kind" in ('create_person', 'update_person', 'create_company', 'update_company', 'create_deal', 'update_deal', 'create_task', 'add_note')),
	CONSTRAINT "voice_proposal_status_check" CHECK ("voice_proposal"."status" in ('proposed', 'applied', 'skipped', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "extraction_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "extraction_error" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "extraction_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_note_id_note_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."note"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_proposal" ADD CONSTRAINT "voice_proposal_note_id_note_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."note"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voice_change_record_idx" ON "voice_change" USING btree ("record_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "voice_change_note_idx" ON "voice_change" USING btree ("note_id");--> statement-breakpoint
CREATE UNIQUE INDEX "voice_proposal_note_idx" ON "voice_proposal" USING btree ("note_id","position");--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_extraction_status_check" CHECK ("note"."extraction_status" in ('none', 'pending', 'proposed', 'applied', 'failed', 'dismissed'));