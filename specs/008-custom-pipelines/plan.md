# Implementation Plan: Custom pipelines and stages

**Branch**: `feature/008-custom-pipelines` (on top of 007) | **Spec**: `specs/008-custom-pipelines/spec.md` |
**Research**: `specs/008-custom-pipelines/research.md`

## Summary

Replace the hard-coded `DEAL_STAGES` with two tables (`pipeline`, `pipeline_stage`), point `deal` and
`deal_stage_change` at stage ids, migrate existing data into a seeded "Sprzedaż" pipeline, and switch every reader of
the fixed list (board, list, form, deal page, timeline, proposals, extraction) to the team's stages. Management lives
in Settings → Pipelines. No new packages (zod 4 and drizzle-orm 0.45 already cover it).

## Constitution Check

- I Smallest complete change: two tables, no stage "templates", no probabilities, no per-member state; one lib module
  (`src/lib/pipelines.ts`) and one settings page. Every table/column below cites the FR it serves.
- II Security: SR-001…009 implemented in `deals.ts`/`pipelines.ts` transactions and DB constraints; names never in
  `sql.raw`; caps.
- III Tested: db tests for every write path and the migration; e2e `pipelines.spec.ts`; existing deal e2e updated.
- IV AI proposes: extraction only proposes stage ids from the team's list; confirm unchanged.
- V Voice data: untouched (only stage labels reach the prompt).
- VI Design system: existing `NativeSelect`, `Dialog`, `Button`, `Badge`, `SectionTabs`, `glass-dense` tab nav; no new tokens.

## Data model (migration `0011_custom_pipelines`, numbered after 007's)

```
pipeline        id uuid pk default random, name text not null, position int not null,
                archived_at timestamp null, created_by_id text fk user, updated_by_id text fk user,
                created_at, updated_at                                                         FR-001
                unique index pipeline_name_idx on lower(name) where archived_at is null        SR-005
pipeline_stage  id uuid pk, pipeline_id uuid not null fk pipeline on delete restrict,
                name text not null, position int not null,
                kind text not null check in ('open','won','lost'),                             FR-002/FR-004
                archived_at timestamp null, created_by_id, updated_by_id, created_at, updated_at
                unique (id, pipeline_id)              -- target of the composite FK              SR-002
                unique index pipeline_stage_name_idx on (pipeline_id, lower(name)) where archived_at is null
                index pipeline_stage_pipeline_idx on (pipeline_id, position)
deal            - stage, - deal_stage_check, - deal_stage_updated_idx
                + pipeline_id uuid not null fk pipeline on delete restrict
                + stage_id uuid not null
                + foreign key (stage_id, pipeline_id) references pipeline_stage (id, pipeline_id) on delete restrict  FR-003, SR-002
                + index deal_pipeline_stage_idx on (pipeline_id, stage_id, updated_at desc)     FR-005 (board)
deal_stage_change  - from_stage, - to_stage
                + from_stage_id uuid null fk pipeline_stage on delete restrict
                + to_stage_id uuid not null fk pipeline_stage on delete restrict              FR-007/FR-009, SR-003/004
```

No `pipeline_id` on history: the stage's pipeline says it (a pipeline move = from/to stages in different pipelines).
"Exactly one won/lost, at least one open" (FR-002) is enforced in `pipelines.ts` under the pipeline row lock, not by a
trigger (Ponytail: one writer module).

`src/db/schema.ts`: `deal` at L123-151 and `dealStageChange` L154-167 change; new `pipeline`, `pipelineStage` defined
before `deal`; `STAGE_KINDS` from `crm-constants.ts`; check via `inList(table.kind, STAGE_KINDS)` (constant values,
L121 helper is safe for them).

### Migration SQL (hand-edited into the generated file, between DDL steps)

`pnpm db:generate` creates the tables and the column changes; reorder/edit so the data steps run before `set not null`
and before the old columns drop:

```sql
-- 1. tables (generated) ...
-- 2. seed (FR-012); names from messages/pl.json deals.stages
WITH p AS (INSERT INTO pipeline (name, position) VALUES ('Sprzedaż', 0) RETURNING id)
INSERT INTO pipeline_stage (pipeline_id, name, position, kind)
SELECT p.id, s.name, s.position, s.kind FROM p,
  (VALUES ('Lead',0,'open'),('Kwalifikacja',1,'open'),('Oferta',2,'open'),('Negocjacje',3,'open'),
          ('Wygrana',4,'won'),('Przegrana',5,'lost')) AS s(name, position, kind);
CREATE TEMP TABLE stage_map AS
  SELECT m.slug, s.id, s.pipeline_id FROM pipeline_stage s
  JOIN (VALUES ('lead','Lead'),('qualified','Kwalifikacja'),('proposal','Oferta'),('negotiation','Negocjacje'),
               ('won','Wygrana'),('lost','Przegrana')) AS m(slug, name) ON m.name = s.name;
-- 3. deals
ALTER TABLE deal ADD COLUMN pipeline_id uuid, ADD COLUMN stage_id uuid;
UPDATE deal d SET pipeline_id = m.pipeline_id, stage_id = m.id FROM stage_map m WHERE m.slug = d.stage;
-- 4. stage history
ALTER TABLE deal_stage_change ADD COLUMN from_stage_id uuid, ADD COLUMN to_stage_id uuid;
UPDATE deal_stage_change c SET to_stage_id = m.id FROM stage_map m WHERE m.slug = c.to_stage;
UPDATE deal_stage_change c SET from_stage_id = m.id FROM stage_map m WHERE m.slug = c.from_stage;
-- 5. voice history (006): field 'stage' -> 'stageId', slugs -> ids (JSON null stays null)
UPDATE voice_change v SET field = 'stageId',
  before = (SELECT to_jsonb(m.id::text) FROM stage_map m WHERE m.slug = v.before #>> '{}'),
  after  = (SELECT to_jsonb(m.id::text) FROM stage_map m WHERE m.slug = v.after  #>> '{}')
WHERE v.record_type = 'deal' AND v.field = 'stage';
-- 6. stored proposals: payload.values.stage / payload.before.stage -> stageId
UPDATE voice_proposal p SET payload = jsonb_set(p.payload #- '{values,stage}', '{values,stageId}', to_jsonb(m.id::text))
  FROM stage_map m WHERE p.payload #>> '{values,stage}' = m.slug;
UPDATE voice_proposal p SET payload = jsonb_set(p.payload #- '{before,stage}', '{before,stageId}', to_jsonb(m.id::text))
  FROM stage_map m WHERE p.payload #>> '{before,stage}' = m.slug;
DROP TABLE stage_map;
-- 7. constraints (generated): set not null, FKs, composite FK, new index; drop deal_stage_check,
--    deal_stage_updated_idx, deal.stage, deal_stage_change.from_stage/to_stage
```

`set not null` fails the migration (whole transaction rolls back) if any row did not map: the `deal_stage_check`
guarantees today's values are the six slugs, so this is a guard, not an expected path. Review the generated SQL by hand
(006 T002 practice).

## Modules

### `src/lib/crm-constants.ts` (L3-5)
Remove `DEAL_STAGES`, `Stage`. Add `STAGE_KINDS = ["open","won","lost"] as const`, `StageKind`,
`MAX_PIPELINES = 20`, `MAX_STAGES = 30` (SR-005). Add `StageOption = { id; name; kind; pipelineId }` type for client
components (dependency-free file, as its header says).

### `src/lib/pipelines.ts` (new, FR-001/002/009/010/015)
- `activePipelines()` → pipelines by position, each with active stages ordered open-by-position then won, lost, and
  deal counts per stage (one grouped query). Used by board, deal form, settings, extraction context.
- `stageLabels()` → map of every stage id (archived too) to `{ name, pipelineName, kind, archived }` for history
  rendering (FR-011). Small table; one query per timeline render.
- `defaultStage(pipelineId?)` → first open stage of that (or first active) pipeline (FR-008).
- `lockStage(tx, stageId, pipelineId)` → `select … for share` where active and in pipeline, used by deals.ts (SR-001/008).
- Mutations, each `requireMember` in the action, a transaction with `pipeline … for update`, `updated_by_id`:
  `createPipeline(name, locale)` (adds stages "Nowy"/"New", won, lost names from messages `settings.pipelines.defaults`),
  `renamePipeline`, `reorderPipelines(ids)`, `archivePipeline(id, targetPipelineId, targetOpenStageId)`,
  `addStage(pipelineId, name)` (open, last among open), `renameStage`, `reorderStages(pipelineId, ids)` (exact set of
  active open ids), `deleteStage(stageId, targetStageId | null)`.
- Bulk move helper (shared by `deleteStage` and `archivePipeline`): `update deal set stage_id, pipeline_id, closed_at,
  lost_reason, updated_at … returning id, old stage` + one `insert into deal_stage_change select …` per moved deal with
  `clock_timestamp()`; closing fields per kind (open→clear; same kind won/lost→keep).
- Archive-or-delete: `exists` in `deal_stage_change (from|to)` or `voice_change` with field `stageId` referencing it →
  set `archived_at`, else `delete`. Pipeline: archive if any of its stages was archived, else delete with its stages.
- Errors: `name_taken` (unique violation 23505), `stage_missing`, `pipeline_missing`, `last_pipeline`,
  `last_open_stage`, `closed_stage_fixed`, `target_required`, `too_many`, `invalid`.

### `src/lib/deals.ts`
- L12-13 remove `CLOSED_STAGES`/`OPEN_STAGES`; `columns` (L20-36) replace `stage` with `pipelineId`, `stageId`,
  `stageName`, `stageKind` (join `pipeline_stage`), plus `pipelineName` for the list.
- `listDeals` (L48-63): drop the `stage` parameter and filter (009 compiles pipeline/stage filters); rows carry
  `pipelineName`, `stageName`, `stageKind`.
- `boardDeals` (L69-75): `pipelineId` required; `kind = 'open' or closed_at > recent`; uses new index.
- `dealsFor` (L91-97), `stageChanges` (L100-107): join stages (aliased twice) and pipelines for names; archived kept.
- `closing` (L121-124) takes `StageKind`.
- `checkLinks` (L127-136) also calls `lockStage(tx, input.stageId, input.pipelineId)` → `stage_missing`.
- `createDeal`/`updateDeal` (L150-185): `loadedStageId` replaces `loadedStage`; `moved` compares stage ids; history
  writes `fromStageId/toStageId`. Pipeline move = same path (FR-007).
- `MoveUndo` (L188) becomes `{ from, to }` stage ids + closing values; `moveDeal` (L195-210) takes `stageId`, locks the
  deal, then `lockStage(tx, stageId, current.pipelineId)`; same-pipeline only (FR-005, SR-009).
- `DealError` gains `stage_missing`.

### `src/lib/crm-input.ts` (L69)
`stage: z.enum(DEAL_STAGES)` → `pipelineId: z.uuid("pipeline_missing")`, `stageId: z.uuid("stage_required")`
(empty select → `stage_required`, FR-007). Add `MAX.stageName = 60`, `pipelineName = 60` and `stageNameInput` zod
(trim, 1-60).

### Deals UI (`src/app/(app)/deals/`)
- `actions.ts` L5, L25-27, L37-58: uuid `loadedStageId`; undo token `from/to: z.uuid()`; `moveDealAction(dealId, stageId, lostReason)`.
- `page.tsx` L28-34: board reads `?pipeline=` (fallback first active, edge case); `?stage=` is no longer read. Board header gets the pipeline
  switcher (`glass-dense` link tabs like the view toggle L55-63 when ≤ 4 pipelines, a `NativeSelect` in a GET form
  otherwise; hidden with one pipeline); list: remove the Stage filter L77-86 (no new filter UI, FR-006), add a
  Pipeline column next to Stage, badges L161-165 use `stageName`/`stageKind`; `Pager` params L186 drop `stage`. (009 renames
  `?view=list` to `?layout=list`; agreed, no conflict.)
- `board.tsx`: props `stages: StageOption[]`; L15-22 `stageAt` validates against those ids; L113-135 map `stages`,
  `closed = kind !== "open"`, header shows `stage.name`; `data-stage` holds the id.
- `deal-move.tsx` L20-123: `Movable = { id, title, stageId, pipelineId }`; `StageSelect` takes `stages`; Lost dialog
  when target `kind === "lost"`; toasts use names.
- `deal-form.tsx` L19-29, 53, 96, 125-133, 148: `pipelineId` select + dependent `stageId` select (client filters
  `stages` by pipeline, resets to "" on pipeline change, `required`); hidden `loadedStageId`; lost reason when chosen
  stage kind is lost.
- `new/page.tsx` L33: `defaultStage(searchParams.pipeline)`; board's "Add deal" link carries `?pipeline=`.
- `options.ts`: `dealFormOptions()` adds `pipelines` (active, with stages).
- `stage-badge.tsx` L4-6: prop `kind` instead of the slug.
- `deals-section.tsx` L32, `[id]/page.tsx` L43, 52, 80: names and kind; deal page shows "Pipeline · Stage".

### Shared components
- `src/components/timeline.tsx` L22 (`stage` → `stageId` label key), L59 (`stageLabels()` lookup, "(archived)"
  suffix), L129-139 history line: "from → to", with pipeline names when the pipelines differ
  (`deals.timelineMovedPipeline`).
- `src/components/proposals/proposal-row.tsx` L8, 80, 196-203: stage select from `stages` prop (deal's pipeline for
  update_deal, grouped for create_deal); label via id.
- `src/components/nav-links.tsx` L24-30: Settings entry (created by 007; 008 only if it lands first).

### Settings (FR-015/016)
- `src/app/(app)/settings/layout.tsx` (007) `SectionTabs` (`src/components/section-tabs.tsx`) gains "Pipelines".
- `src/app/(app)/settings/pipelines/page.tsx`: list of pipelines (rename inline, Up/Down, Archive), "Add pipeline".
- `src/app/(app)/settings/pipelines/[id]/page.tsx`: stages with deal counts, rename, Up/Down for open stages, "Add
  stage", Delete (dialog with required target select when deals > 0, shows count).
- `src/app/(app)/settings/pipelines/actions.ts`: Server Actions, zod-parsed, `requireMember`, `revalidatePath("/(app)", "layout")`.
- Components: existing `Dialog`, `NativeSelect`, `Input`, `Button`, `Badge`, `useToast`.

### Extraction (FR-014)
- `schema.ts` L17, 43-44: stage becomes `z.enum(stageAliases).nullable()` with `answerSchema` built per call
  (`answerSchemaFor({ stages, … })`; if 007 already turned it into a builder for custom fields, add the parameter
  there). L63-64 `FIELDS`: `stage` → `stageId`.
- `context.ts` L19, 121, 138: open deals via join `kind = 'open'`; L84-86, 107, 187: `stageId`; context gains
  `stages: { alias: "S1"…, id, pipelineId, pipelineName, name, kind }[]` from `activePipelines()`.
- `prompt.ts` L18, 45: a "Stages" block (`S1: Sprzedaż / Oferta (open)`, names through `plain()`), records reference
  `stage S3`; rule "update_deal may only use a stage of the deal's pipeline".
- `normalise.ts` L94, 102: alias → id; unknown alias rejected; update_deal cross-pipeline stage → `invalid_field`;
  create_deal default `defaultStage()`.
- `apply.ts` L228-229: `loadedStageId`; create/update derive `pipelineId` from the stage row before `dealInput`;
  L323-328 undo: restore `stageId` and write history with stage ids.
- `e2e/fake-ai/server.mjs` L46: pick the alias of the stage line containing "Oferta".

### Messages (`messages/pl.json`, `messages/en.json`)
Remove `deals.stages` and `deals.filters.{stage,allStages}`. Add `deals.fields.pipeline`, `deals.columns.pipeline`,
`deals.pipelineSwitcher`, `deals.timelineMovedPipeline`, `deals.archivedSuffix`, `errors.{stage_missing,
stage_required, pipeline_missing, last_pipeline, last_open_stage, closed_stage_fixed, target_required, name_taken,
too_many}`, `settings.tabs.pipelines`, `settings.pipelines.*` (titles, buttons, dialogs with ICU plural for deal
counts, `defaults.{open,won,lost}`), `pageHeader.pipelines`.

## Packages
None (research.md).

## Test plan

| Level | File | Covers |
|---|---|---|
| db | `src/db/migration-pipelines.db.test.ts` (new) | migrate a scratch database to 0010 (copy of `drizzle/` with the journal cut before 0011), insert deals in all six slugs, history, voice_change `stage`, voice_proposal payloads; run the remaining migration; assert SC-001 mapping, closed dates, payload rewrite; fresh DB gets the seed |
| db | `src/lib/pipelines.db.test.ts` (new) | create (default stages), rename uniqueness, reorder exact-set check, delete empty unused stage → row gone, delete with deals → target required, moved + one history row each + archived, won/lost not deletable, last open stage, archive pipeline maps by kind keeping closed dates, last pipeline refused, caps, concurrent move vs delete |
| db | `src/lib/deals.db.test.ts` (update) | stage ids everywhere; closing by kind; move to another pipeline's / archived stage refused; composite FK refuses raw cross-pipeline update; edit moves pipeline with history; undo token with archived `from` refused; board per pipeline |
| db | `src/lib/tasks.db.test.ts` L83, 116 | fixtures use `defaultStage()` |
| unit/db | `src/lib/extraction/normalise.test.ts`, `extraction.db.test.ts` | alias mapping, cross-pipeline drop, default stage, prompt lists stages sanitised, apply/undo with stage ids |
| e2e | `e2e/pipelines.spec.ts` (new) | see tasks T016 |
| e2e | `e2e/deals.spec.ts`, `tasks.spec.ts`, `a11y.spec.ts`, `voice-to-crm.spec.ts`, `fake-ai/server.mjs`, `fixtures.ts` | stage slugs → seeded names / ids (T017) |

## Complexity Tracking

| Addition | Requirement | Simpler option rejected because |
|---|---|---|
| `pipeline` table | FR-001 | stages-only table cannot group or switch boards |
| composite FK + `unique(id, pipeline_id)` | FR-003, SR-002 | app-only check leaves bulk updates and bugs unguarded |
| `archived_at` on both | FR-009/010/011, SR-004 | hard delete breaks history; soft delete with restore UI is unrequested |
| `updated_by_id` | SR-003 | without it a rename is unattributable among equal members |
| migration db test with scratch DB | SC-001 | the mapping runs once on real data; a mistake is unrecoverable |
