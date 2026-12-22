CREATE TABLE "app_connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"base_url" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"secret_out" text,
	"secret_in" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"activated_at" timestamp,
	"closed_at" timestamp,
	"last_success_at" timestamp,
	"last_error" text,
	"last_error_at" timestamp,
	CONSTRAINT "app_connection_app_check" CHECK ("app_connection"."app" in ('mailocean', 'adtsunami')),
	CONSTRAINT "app_connection_state_check" CHECK ("app_connection"."state" in ('pending', 'active', 'closed')),
	CONSTRAINT "app_connection_secrets_check" CHECK ("app_connection"."state" <> 'closed' or num_nonnulls("app_connection"."secret_out", "app_connection"."secret_in") = 0)
);
--> statement-breakpoint
CREATE TABLE "external_ref" (
	"connection_id" uuid NOT NULL,
	"remote_type" text NOT NULL,
	"remote_id" text NOT NULL,
	"local_type" text NOT NULL,
	"local_id" uuid NOT NULL,
	"url" text,
	"status" jsonb,
	"status_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"erased_at" timestamp,
	CONSTRAINT "external_ref_connection_id_remote_type_remote_id_pk" PRIMARY KEY("connection_id","remote_type","remote_id"),
	CONSTRAINT "external_ref_local_type_check" CHECK ("external_ref"."local_type" in ('person', 'deal', 'note'))
);
--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_kind_check";--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "received" jsonb;--> statement-breakpoint
ALTER TABLE "app_connection" ADD CONSTRAINT "app_connection_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_ref" ADD CONSTRAINT "external_ref_connection_id_app_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."app_connection"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_connection_active_idx" ON "app_connection" USING btree ("app") WHERE state = 'active';--> statement-breakpoint
CREATE INDEX "external_ref_local_idx" ON "external_ref" USING btree ("local_type","local_id");--> statement-breakpoint
CREATE INDEX "note_received_deal_idx" ON "note" USING btree (("received"->>'dealId')) WHERE "note"."received" is not null;--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_received_check" CHECK (("note"."kind" in ('email', 'ad_lead')) = ("note"."received" is not null) and ("note"."received" is null or ("note"."person_id" is not null and "note"."origin_kind" is not null)));--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_kind_check" CHECK ("note"."kind" in ('note', 'task_done', 'voice', 'analysis', 'email', 'ad_lead'));