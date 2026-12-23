CREATE TABLE "company_logo" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"website" text,
	"image" "bytea",
	"type" text,
	"hash" text,
	"tries" smallint DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "company_logo_source_check" CHECK ("company_logo"."source" in ('website', 'member') and ("company_logo"."source" = 'website') = ("company_logo"."website" is not null)),
	CONSTRAINT "company_logo_image_check" CHECK (num_nulls("company_logo"."image", "company_logo"."type", "company_logo"."hash") in (0, 3) and octet_length("company_logo"."image") <= 500000),
	CONSTRAINT "company_logo_type_check" CHECK ("company_logo"."type" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/x-icon', 'image/svg+xml'))
);
--> statement-breakpoint
ALTER TABLE "company_logo" ADD CONSTRAINT "company_logo_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;