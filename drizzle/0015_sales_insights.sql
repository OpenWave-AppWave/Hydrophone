ALTER TABLE "note" DROP CONSTRAINT "note_kind_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_body_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_parent_check";--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "insight" jsonb;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "notice_version" smallint;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "diarization" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "note_analysis_deal_idx" ON "note" USING btree ("deal_id") WHERE kind = 'analysis';--> statement-breakpoint
CREATE UNIQUE INDEX "note_analysis_person_idx" ON "note" USING btree ("person_id") WHERE kind = 'analysis';--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_recording_check" CHECK (("note"."notice_version" is null and "note"."diarization" is null) or "note"."kind" = 'voice');--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_insight_check" CHECK ("note"."insight" is null or "note"."kind" = 'analysis');--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_kind_check" CHECK ("note"."kind" in ('note', 'task_done', 'voice', 'analysis'));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_body_check" CHECK ("note"."kind" in ('voice', 'analysis') or "note"."body" is not null);--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_parent_check" CHECK ((num_nonnulls("note"."person_id", "note"."company_id", "note"."deal_id") = 1 or ("note"."kind" = 'voice' and num_nonnulls("note"."person_id", "note"."company_id", "note"."deal_id") = 0)) and ("note"."kind" <> 'analysis' or ("note"."company_id" is null and num_nonnulls("note"."person_id", "note"."deal_id") = 1)));