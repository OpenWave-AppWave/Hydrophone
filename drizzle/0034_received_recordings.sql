ALTER TABLE "note" DROP CONSTRAINT "note_kind_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_received_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_recording_check";--> statement-breakpoint
ALTER TABLE "ocean_proposal" DROP CONSTRAINT "ocean_proposal_kind_check";--> statement-breakpoint
ALTER TABLE "ocean_proposal" DROP CONSTRAINT "ocean_proposal_subject_check";--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_kind_check" CHECK ("note"."kind" in ('note', 'task_done', 'voice', 'analysis', 'email', 'ad_lead', 'recording'));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_received_check" CHECK (("note"."kind" in ('email', 'ad_lead', 'recording')) = ("note"."received" is not null) and ("note"."received" is null or ("note"."person_id" is not null and "note"."origin_kind" is not null)));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_recording_check" CHECK (("note"."notice_version" is null and "note"."diarization" is null) or "note"."kind" = 'voice' or ("note"."kind" = 'recording' and "note"."notice_version" is null));--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_kind_check" CHECK ("ocean_proposal"."kind" in ('create_person', 'update_person', 'create_company', 'update_company', 'create_deal', 'update_deal', 'create_task', 'add_note', 'erase_person', 'erase_recording'));--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_subject_check" CHECK (("ocean_proposal"."subject_type" is null) = ("ocean_proposal"."subject_id" is null) and "ocean_proposal"."subject_type" in ('person', 'company', 'deal', 'note'));