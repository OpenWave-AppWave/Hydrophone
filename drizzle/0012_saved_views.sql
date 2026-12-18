CREATE TABLE "saved_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity" text NOT NULL,
	"name" text NOT NULL,
	"owner_id" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by_id" text,
	CONSTRAINT "saved_view_id_entity_key" UNIQUE("id","entity"),
	CONSTRAINT "saved_view_entity_check" CHECK ("saved_view"."entity" in ('person', 'company', 'deal', 'task')),
	CONSTRAINT "saved_view_name_check" CHECK (char_length("saved_view"."name") between 1 and 100),
	CONSTRAINT "saved_view_config_check" CHECK (jsonb_typeof("saved_view"."config") = 'object' and pg_column_size("saved_view"."config") <= 16384)
);
--> statement-breakpoint
CREATE TABLE "saved_view_default" (
	"user_id" text NOT NULL,
	"entity" text NOT NULL,
	"view_id" uuid NOT NULL,
	CONSTRAINT "saved_view_default_user_id_entity_pk" PRIMARY KEY("user_id","entity")
);
--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view" ADD CONSTRAINT "saved_view_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view_default" ADD CONSTRAINT "saved_view_default_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_view_default" ADD CONSTRAINT "saved_view_default_view_fk" FOREIGN KEY ("view_id","entity") REFERENCES "public"."saved_view"("id","entity") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_view_shared_name_idx" ON "saved_view" USING btree ("entity",lower("name")) WHERE shared;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_view_personal_name_idx" ON "saved_view" USING btree ("entity","owner_id",lower("name")) WHERE not shared;--> statement-breakpoint
CREATE INDEX "saved_view_owner_idx" ON "saved_view" USING btree ("owner_id","entity");