CREATE TABLE "deal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"amount_minor" bigint,
	"currency" text DEFAULT 'PLN' NOT NULL,
	"stage" text DEFAULT 'lead' NOT NULL,
	"owner_id" text,
	"company_id" uuid,
	"person_id" uuid,
	"expected_close" date,
	"closed_at" timestamp,
	"lost_reason" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "deal_currency_check" CHECK ("deal"."currency" in ('PLN', 'EUR', 'USD')),
	CONSTRAINT "deal_stage_check" CHECK ("deal"."stage" in ('lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'))
);
--> statement-breakpoint
CREATE TABLE "deal_stage_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"actor_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_parent_check";--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "deal_id" uuid;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deal_stage_updated_idx" ON "deal" USING btree ("stage","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "deal_owner_idx" ON "deal" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "deal_company_idx" ON "deal" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "deal_person_idx" ON "deal" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "deal_stage_change_deal_idx" ON "deal_stage_change" USING btree ("deal_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_deal_idx" ON "note" USING btree ("deal_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_parent_check" CHECK (num_nonnulls("note"."person_id", "note"."company_id", "note"."deal_id") = 1);