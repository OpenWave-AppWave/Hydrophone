CREATE TABLE "assistant_conversation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" text NOT NULL,
	"mode" text NOT NULL,
	"live_session_id" uuid,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp,
	"end_reason" text,
	"turns" integer DEFAULT 0 NOT NULL,
	"tool_calls" integer DEFAULT 0 NOT NULL,
	"writes" integer DEFAULT 0 NOT NULL,
	"llm_cost" double precision DEFAULT 0 NOT NULL,
	"tts_chars" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "assistant_conversation_mode_check" CHECK ("assistant_conversation"."mode" in ('voice', 'typed')),
	CONSTRAINT "assistant_conversation_end_reason_check" CHECK ("assistant_conversation"."end_reason" in ('goodbye', 'tap', 'silence', 'limit', 'hidden', 'error', 'idle', 'offline')),
	CONSTRAINT "assistant_conversation_turns_check" CHECK ("assistant_conversation"."turns" between 0 and 40),
	CONSTRAINT "assistant_conversation_tts_check" CHECK ("assistant_conversation"."tts_chars" between 0 and 12000)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "live_session" DROP CONSTRAINT "live_session_outcome_check";--> statement-breakpoint
ALTER TABLE "live_session" ADD COLUMN "purpose" text DEFAULT 'note' NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "source" text DEFAULT 'note' NOT NULL;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "confirmed_via" text;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_live_session_id_live_session_id_fk" FOREIGN KEY ("live_session_id") REFERENCES "public"."live_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_conversation_member_day_idx" ON "assistant_conversation" USING btree ("member_id","started_at");--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_conversation_id_assistant_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved', 'live_voice_saved', 'registry_key_saved', 'registry_key_removed', 'research_settings_saved', 'assistant_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'openrouter', 'elevenlabs', 'ai_functions', 'recording_retention', 'web_push', 'live_voice', 'gus_bir', 'company_research', 'assistant'));--> statement-breakpoint
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_purpose_check" CHECK ("live_session"."purpose" in ('note', 'assistant'));--> statement-breakpoint
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_outcome_check" CHECK ("live_session"."outcome" in ('note', 'navigate', 'search', 'question', 'unsupported', 'discarded', 'fallback', 'assistant'));--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_source_check" CHECK ("voice_change"."source" in ('note', 'assistant'));--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_confirmed_via_check" CHECK ("voice_change"."confirmed_via" in ('voice', 'tap'));--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_assistant_check" CHECK ("voice_change"."source" = 'assistant' or ("voice_change"."conversation_id" is null and "voice_change"."confirmed_via" is null));