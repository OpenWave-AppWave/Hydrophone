CREATE TABLE "live_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" text NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"reserved_seconds" integer NOT NULL,
	"charged_seconds" integer,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp,
	"outcome" text,
	"llm_runs" integer DEFAULT 0 NOT NULL,
	"llm_cost" double precision DEFAULT 0 NOT NULL,
	"note_id" uuid,
	"transport" text NOT NULL,
	"language" text NOT NULL,
	"ticket_hash" text,
	"ticket_expires_at" timestamp,
	"connected_at" timestamp,
	"measured_seconds" integer,
	CONSTRAINT "live_session_ticket_hash_unique" UNIQUE("ticket_hash"),
	CONSTRAINT "live_session_reserved_check" CHECK ("live_session"."reserved_seconds" between 1 and 600),
	CONSTRAINT "live_session_charged_check" CHECK ("live_session"."charged_seconds" >= 0 and "live_session"."charged_seconds" <= "live_session"."reserved_seconds"),
	CONSTRAINT "live_session_measured_check" CHECK ("live_session"."measured_seconds" >= 0 and "live_session"."measured_seconds" <= "live_session"."reserved_seconds"),
	CONSTRAINT "live_session_outcome_check" CHECK ("live_session"."outcome" in ('note', 'navigate', 'search', 'question', 'unsupported', 'discarded', 'fallback')),
	CONSTRAINT "live_session_transport_check" CHECK ("live_session"."transport" in ('elevenlabs', 'relay')),
	CONSTRAINT "live_session_language_check" CHECK ("live_session"."language" in ('pl', 'en')),
	CONSTRAINT "live_session_ticket_check" CHECK ("live_session"."transport" = 'relay' or "live_session"."ticket_hash" is null)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_member_id_user_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_session" ADD CONSTRAINT "live_session_note_id_note_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."note"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_session_member_day_idx" ON "live_session" USING btree ("member_id","started_at");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved', 'live_voice_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'openrouter', 'elevenlabs', 'ai_functions', 'recording_retention', 'web_push', 'live_voice'));