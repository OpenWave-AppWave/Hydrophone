CREATE TABLE "task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"due_date" date,
	"due_time" time,
	"assignee_id" text,
	"person_id" uuid,
	"company_id" uuid,
	"deal_id" uuid,
	"done_at" timestamp,
	"done_by_id" text,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "task_link_check" CHECK (num_nonnulls("task"."person_id", "task"."company_id", "task"."deal_id") <= 1),
	CONSTRAINT "task_time_check" CHECK ("task"."due_time" is null or "task"."due_date" is not null)
);
--> statement-breakpoint
CREATE TABLE "task_reminder" (
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "task_reminder_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "task_reminder_status_check" CHECK ("task_reminder"."status" in ('sending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "kind" text DEFAULT 'note' NOT NULL;--> statement-breakpoint
ALTER TABLE "note" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "task_email" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_assignee_id_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_deal_id_deal_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deal"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_done_by_id_user_id_fk" FOREIGN KEY ("done_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_reminder" ADD CONSTRAINT "task_reminder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_assignee_idx" ON "task" USING btree ("assignee_id","done_at","due_date");--> statement-breakpoint
CREATE INDEX "task_person_idx" ON "task" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "task_company_idx" ON "task" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "task_deal_idx" ON "task" USING btree ("deal_id");--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_task_idx" ON "note" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_kind_check" CHECK ("note"."kind" in ('note', 'task_done'));