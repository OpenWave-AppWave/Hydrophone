CREATE TABLE "pipeline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"archived_at" timestamp,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pipeline_name_check" CHECK (char_length("pipeline"."name") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "pipeline_stage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"archived_at" timestamp,
	"created_by_id" text,
	"updated_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pipeline_stage_id_pipeline_key" UNIQUE("id","pipeline_id"),
	CONSTRAINT "pipeline_stage_kind_check" CHECK ("pipeline_stage"."kind" in ('open', 'won', 'lost')),
	CONSTRAINT "pipeline_stage_name_check" CHECK (char_length("pipeline_stage"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "pipeline" ADD CONSTRAINT "pipeline_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline" ADD CONSTRAINT "pipeline_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_stage" ADD CONSTRAINT "pipeline_stage_pipeline_id_pipeline_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipeline"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_stage" ADD CONSTRAINT "pipeline_stage_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_stage" ADD CONSTRAINT "pipeline_stage_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_name_idx" ON "pipeline" USING btree (lower("name")) WHERE archived_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_stage_name_idx" ON "pipeline_stage" USING btree ("pipeline_id",lower("name")) WHERE archived_at is null;--> statement-breakpoint
CREATE INDEX "pipeline_stage_pipeline_idx" ON "pipeline_stage" USING btree ("pipeline_id","position");--> statement-breakpoint
-- 008 FR-012: the fixed stages become pipeline "Sprzedaż" (names from messages/pl.json deals.stages).
WITH p AS (INSERT INTO "pipeline" ("name", "position") VALUES ('Sprzedaż', 0) RETURNING "id")
INSERT INTO "pipeline_stage" ("pipeline_id", "name", "position", "kind")
SELECT p."id", s."name", s."position", s."kind" FROM p,
  (VALUES ('Lead', 0, 'open'), ('Kwalifikacja', 1, 'open'), ('Oferta', 2, 'open'), ('Negocjacje', 3, 'open'), ('Wygrana', 4, 'won'), ('Przegrana', 5, 'lost')) AS s("name", "position", "kind");--> statement-breakpoint
CREATE TEMP TABLE "stage_map" AS
  SELECT m."slug", s."id", s."pipeline_id" FROM "pipeline_stage" s
  JOIN (VALUES ('lead', 'Lead'), ('qualified', 'Kwalifikacja'), ('proposal', 'Oferta'), ('negotiation', 'Negocjacje'), ('won', 'Wygrana'), ('lost', 'Przegrana')) AS m("slug", "name") ON m."name" = s."name";--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "pipeline_id" uuid;--> statement-breakpoint
ALTER TABLE "deal" ADD COLUMN "stage_id" uuid;--> statement-breakpoint
UPDATE "deal" d SET "pipeline_id" = m."pipeline_id", "stage_id" = m."id" FROM "stage_map" m WHERE m."slug" = d."stage";--> statement-breakpoint
-- A row that did not map fails here and rolls the whole migration back.
ALTER TABLE "deal" ALTER COLUMN "pipeline_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "deal" ALTER COLUMN "stage_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD COLUMN "from_stage_id" uuid;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD COLUMN "to_stage_id" uuid;--> statement-breakpoint
UPDATE "deal_stage_change" c SET "to_stage_id" = m."id" FROM "stage_map" m WHERE m."slug" = c."to_stage";--> statement-breakpoint
UPDATE "deal_stage_change" c SET "from_stage_id" = m."id" FROM "stage_map" m WHERE m."slug" = c."from_stage";--> statement-breakpoint
-- from_stage_id stays nullable (a deal's first row), so an unmapped from_stage would vanish silently: refuse it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "deal_stage_change" WHERE "from_stage" IS NOT NULL AND "from_stage_id" IS NULL) THEN
    RAISE EXCEPTION 'deal_stage_change.from_stage has a value that maps to no stage';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ALTER COLUMN "to_stage_id" SET NOT NULL;--> statement-breakpoint
-- Voice history (006): field "stage" becomes "stageId" with ids; JSON null stays as it was.
UPDATE "voice_change" v SET "field" = 'stageId',
  "before" = coalesce((SELECT to_jsonb(m."id"::text) FROM "stage_map" m WHERE m."slug" = v."before" #>> '{}'), v."before"),
  "after" = coalesce((SELECT to_jsonb(m."id"::text) FROM "stage_map" m WHERE m."slug" = v."after" #>> '{}'), v."after")
WHERE v."record_type" = 'deal' AND v."field" = 'stage';--> statement-breakpoint
-- Stored proposals: values.stage / before.stage become stageId (a dropped, empty value stays empty); dropped names too.
UPDATE "voice_proposal" p SET "payload" = jsonb_set(p."payload" #- '{values,stage}', '{values,stageId}',
  coalesce((SELECT to_jsonb(m."id"::text) FROM "stage_map" m WHERE m."slug" = p."payload" #>> '{values,stage}'), p."payload" #> '{values,stage}'))
WHERE p."payload" -> 'values' ? 'stage';--> statement-breakpoint
UPDATE "voice_proposal" p SET "payload" = jsonb_set(p."payload" #- '{before,stage}', '{before,stageId}',
  coalesce((SELECT to_jsonb(m."id"::text) FROM "stage_map" m WHERE m."slug" = p."payload" #>> '{before,stage}'), p."payload" #> '{before,stage}'))
WHERE p."payload" -> 'before' ? 'stage';--> statement-breakpoint
UPDATE "voice_proposal" p SET "payload" = jsonb_set(p."payload", '{dropped}',
  (SELECT jsonb_agg(CASE WHEN e = '"stage"'::jsonb THEN '"stageId"'::jsonb ELSE e END) FROM jsonb_array_elements(p."payload" -> 'dropped') e))
WHERE p."payload" -> 'dropped' ? 'stage';--> statement-breakpoint
DROP TABLE "stage_map";--> statement-breakpoint
ALTER TABLE "deal" DROP CONSTRAINT "deal_stage_check";--> statement-breakpoint
DROP INDEX "deal_stage_updated_idx";--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_pipeline_id_pipeline_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipeline"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal" ADD CONSTRAINT "deal_stage_fk" FOREIGN KEY ("stage_id","pipeline_id") REFERENCES "public"."pipeline_stage"("id","pipeline_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_from_stage_id_pipeline_stage_id_fk" FOREIGN KEY ("from_stage_id") REFERENCES "public"."pipeline_stage"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_to_stage_id_pipeline_stage_id_fk" FOREIGN KEY ("to_stage_id") REFERENCES "public"."pipeline_stage"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deal_pipeline_stage_idx" ON "deal" USING btree ("pipeline_id","stage_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "deal" DROP COLUMN "stage";--> statement-breakpoint
ALTER TABLE "deal_stage_change" DROP COLUMN "from_stage";--> statement-breakpoint
ALTER TABLE "deal_stage_change" DROP COLUMN "to_stage";
