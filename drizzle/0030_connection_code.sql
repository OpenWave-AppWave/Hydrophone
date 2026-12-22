CREATE TABLE "connection_code" (
	"hash" text PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"base_url" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	CONSTRAINT "connection_code_app_check" CHECK ("connection_code"."app" in ('mailocean', 'adtsunami'))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "connection_code" ADD CONSTRAINT "connection_code_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved', 'live_voice_saved', 'registry_key_saved', 'registry_key_removed', 'research_settings_saved', 'assistant_saved', 'api_key_created', 'api_key_revoked', 'app_connected', 'app_disconnected'));