CREATE TABLE "custom_field" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer NOT NULL,
	"ai_fill" boolean DEFAULT false NOT NULL,
	"ai_hint" text,
	"archived_at" timestamp,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "custom_field_entity_check" CHECK ("custom_field"."entity" in ('person', 'company', 'deal', 'task')),
	CONSTRAINT "custom_field_type_check" CHECK ("custom_field"."type" in ('text', 'number', 'money', 'date', 'select', 'multi_select', 'url', 'email', 'phone', 'checkbox')),
	CONSTRAINT "custom_field_label_check" CHECK (char_length("custom_field"."label") between 1 and 100),
	CONSTRAINT "custom_field_hint_check" CHECK (char_length("custom_field"."ai_hint") <= 300),
	CONSTRAINT "custom_field_options_check" CHECK (jsonb_typeof("custom_field"."options") = 'array' and ("custom_field"."type" in ('select', 'multi_select') or "custom_field"."options" = '[]'::jsonb))
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_label_idx" ON "custom_field" USING btree ("entity",lower("label")) WHERE archived_at is null;--> statement-breakpoint
CREATE INDEX "custom_field_entity_idx" ON "custom_field" USING btree ("entity","position");--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_custom_check" CHECK (jsonb_typeof("company"."custom") = 'object' and octet_length("company"."custom"::text) <= 65536);--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_custom_check" CHECK (jsonb_typeof("deal"."custom") = 'object' and octet_length("deal"."custom"::text) <= 65536);--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_custom_check" CHECK (jsonb_typeof("person"."custom") = 'object' and octet_length("person"."custom"::text) <= 65536);--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_custom_check" CHECK (jsonb_typeof("task"."custom") = 'object' and octet_length("task"."custom"::text) <= 65536);