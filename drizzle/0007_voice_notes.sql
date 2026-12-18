ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_kind_check";--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_parent_check";--> statement-breakpoint
ALTER TABLE "note" ALTER COLUMN "body" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "client_id" uuid;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "audio_path" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "audio_mime" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "audio_deleted_at" timestamp;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "transcript_status" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "transcript_error" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "note_voice_idx" ON "note" USING btree ("created_at" DESC NULLS LAST) WHERE "note"."kind" = 'voice';--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_client_id_unique" UNIQUE("client_id");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'openrouter', 'elevenlabs', 'ai_functions', 'recording_retention'));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_body_check" CHECK ("note"."kind" = 'voice' or "note"."body" is not null);--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_transcript_status_check" CHECK ("note"."transcript_status" in ('pending', 'waiting_provider', 'done', 'failed'));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_kind_check" CHECK ("note"."kind" in ('note', 'task_done', 'voice'));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_parent_check" CHECK (num_nonnulls("note"."person_id", "note"."company_id", "note"."deal_id") = 1 or ("note"."kind" = 'voice' and num_nonnulls("note"."person_id", "note"."company_id", "note"."deal_id") = 0));