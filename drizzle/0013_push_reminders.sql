CREATE TABLE "push_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"vapid_key_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"last_success_at" timestamp,
	CONSTRAINT "push_subscription_endpoint_unique" UNIQUE("endpoint"),
	CONSTRAINT "push_subscription_endpoint_check" CHECK (char_length("push_subscription"."endpoint") <= 1024)
);
--> statement-breakpoint
CREATE TABLE "task_push" (
	"task_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "task_push_task_id_user_id_due_at_pk" PRIMARY KEY("task_id","user_id","due_at"),
	CONSTRAINT "task_push_status_check" CHECK ("task_push"."status" in ('sending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "task_reminder" DROP CONSTRAINT "task_reminder_user_id_day_pk";--> statement-breakpoint
-- Existing morning-email claims become channel 'email' through the default (edited: column before the new key).
ALTER TABLE "task_reminder" ADD COLUMN "channel" text DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "task_reminder" ADD CONSTRAINT "task_reminder_user_id_day_channel_pk" PRIMARY KEY("user_id","day","channel");--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "task_push" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "push_lead_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "push_titles" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_push" ADD CONSTRAINT "task_push_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_push" ADD CONSTRAINT "task_push_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscription_user_idx" ON "push_subscription" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('system_smtp', 'openrouter', 'elevenlabs', 'ai_functions', 'recording_retention', 'web_push'));--> statement-breakpoint
ALTER TABLE "task_reminder" ADD CONSTRAINT "task_reminder_channel_check" CHECK ("task_reminder"."channel" in ('email', 'push'));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_push_lead_minutes_check" CHECK ("user"."push_lead_minutes" in (0, 15, 60));