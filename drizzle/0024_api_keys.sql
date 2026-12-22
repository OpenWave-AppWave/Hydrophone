CREATE TABLE "api_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"hash" text NOT NULL,
	"last4" text NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	CONSTRAINT "api_key_hash_unique" UNIQUE("hash"),
	CONSTRAINT "api_key_scopes_check" CHECK (('read' = any("api_key"."scopes") and "api_key"."scopes" <@ array['read', 'pii:read', 'write']) or ('mcp' = any("api_key"."scopes") and "api_key"."scopes" <@ array['mcp', 'write']))
);
--> statement-breakpoint
CREATE TABLE "ocean_inbox" (
	"source_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" integer NOT NULL,
	"result" jsonb,
	"received_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ocean_inbox_source_id_event_id_pk" PRIMARY KEY("source_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ocean_inbox_received_idx" ON "ocean_inbox" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "ocean_inbox_result_idx" ON "ocean_inbox" USING btree (("result"->>'id'));--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved', 'live_voice_saved', 'registry_key_saved', 'registry_key_removed', 'research_settings_saved', 'assistant_saved', 'api_key_created', 'api_key_revoked'));