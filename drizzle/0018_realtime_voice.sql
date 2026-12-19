ALTER TABLE "assistant_conversation" ADD COLUMN "engine" text DEFAULT 'cascaded' NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD COLUMN "fallback_reason" text;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD COLUMN "fallback_at" timestamp;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD COLUMN "realtime_cost" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "assistant_conversation_fallback_idx" ON "assistant_conversation" USING btree ("fallback_at") WHERE fallback_at is not null;--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_engine_check" CHECK ("assistant_conversation"."engine" in ('cascaded', 'realtime'));--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_fallback_check" CHECK ("assistant_conversation"."fallback_reason" in ('unavailable', 'capacity', 'breaker', 'quota_exceeded', 'access_denied', 'rate_limited', 'connect_failed', 'schema_rejected', 'upstream_closed', 'stalled', 'cost_cap', 'internal_error'));--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_realtime_cost_check" CHECK ("assistant_conversation"."realtime_cost" >= 0);