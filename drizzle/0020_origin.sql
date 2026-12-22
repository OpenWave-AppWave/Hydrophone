ALTER TABLE "voice_change" DROP CONSTRAINT "voice_change_source_check";--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "voice_change" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_origin_check" CHECK (num_nonnulls("deal_stage_change"."origin_kind", "deal_stage_change"."origin_id", "deal_stage_change"."origin_name") in (0, 3) and "deal_stage_change"."origin_kind" in ('api_key', 'connection', 'mcp') and char_length("deal_stage_change"."origin_name") <= 200);--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_origin_check" CHECK (num_nonnulls("note"."origin_kind", "note"."origin_id", "note"."origin_name") in (0, 3) and "note"."origin_kind" in ('api_key', 'connection', 'mcp') and char_length("note"."origin_name") <= 200);--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_origin_check" CHECK (num_nonnulls("voice_change"."origin_kind", "voice_change"."origin_id", "voice_change"."origin_name") in (0, 3) and "voice_change"."origin_kind" in ('api_key', 'connection', 'mcp') and char_length("voice_change"."origin_name") <= 200);--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_source_origin_check" CHECK (("voice_change"."source" in ('api', 'connection', 'mcp')) = ("voice_change"."origin_kind" is not null));--> statement-breakpoint
ALTER TABLE "voice_change" ADD CONSTRAINT "voice_change_source_check" CHECK ("voice_change"."source" in ('note', 'assistant', 'inline', 'api', 'connection', 'mcp'));