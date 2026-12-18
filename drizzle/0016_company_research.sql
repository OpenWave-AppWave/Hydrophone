CREATE TABLE "company_research" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"domain" text NOT NULL,
	"locale" text NOT NULL,
	"proposal" jsonb,
	"before" jsonb,
	"after" jsonb,
	"requested_by_id" text,
	"resolved_by_id" text,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "company_research_status_check" CHECK ("company_research"."status" in ('pending', 'proposed', 'applied', 'dismissed', 'failed')),
	CONSTRAINT "company_research_locale_check" CHECK ("company_research"."locale" in ('pl', 'en'))
);
--> statement-breakpoint
CREATE TABLE "registry_quota" (
	"day" date PRIMARY KEY NOT NULL,
	"vat_calls" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "registry_quota_vat_calls_check" CHECK ("registry_quota"."vat_calls" >= 0)
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "nip" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "regon" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "krs" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "legal_name" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "legal_form" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "pkd" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "registered_address" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "vat_status" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "registry_sources" text[];--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "registry_request_id" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "registry_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "description_sources" jsonb;--> statement-breakpoint
ALTER TABLE "company_research" ADD CONSTRAINT "company_research_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_research" ADD CONSTRAINT "company_research_requested_by_id_user_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_research" ADD CONSTRAINT "company_research_resolved_by_id_user_id_fk" FOREIGN KEY ("resolved_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "company_research_pending_idx" ON "company_research" USING btree ("company_id") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "company_research_company_idx" ON "company_research" USING btree ("company_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "company_nip_idx" ON "company" USING btree ("nip") WHERE nip is not null;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'ai_key_saved', 'ai_key_removed', 'ai_settings_saved', 'recording_retention_saved', 'live_voice_saved', 'registry_key_saved', 'registry_key_removed', 'research_settings_saved'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'openrouter', 'elevenlabs', 'ai_functions', 'recording_retention', 'web_push', 'live_voice', 'gus_bir', 'company_research'));--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_nip_check" CHECK ("company"."nip" ~ '^[0-9]{10}$');--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_regon_check" CHECK ("company"."regon" ~ '^([0-9]{9}|[0-9]{14})$');--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_krs_check" CHECK ("company"."krs" ~ '^[0-9]{10}$');--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_vat_status_check" CHECK ("company"."vat_status" in ('active', 'exempt', 'not_registered', 'not_found'));--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_registry_sources_check" CHECK ("company"."registry_sources" <@ array['vat', 'gus', 'krs']::text[]);