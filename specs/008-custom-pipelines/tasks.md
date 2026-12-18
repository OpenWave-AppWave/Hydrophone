# Tasks: Custom pipelines and stages

**Input**: `specs/008-custom-pipelines/{spec,plan,research}.md`. Starts after 007 has landed on the branch (migration
0010, `/settings` section with `SectionTabs`, `<CustomFields>` block in `deal-form.tsx`).

Every task ends with `pnpm lint && pnpm typecheck && pnpm test` green (db tests with `pnpm test:db` where the task
adds them). `[P]` = can run in parallel with the other `[P]` tasks of the same phase (different files).

## Phase 1: Foundation (blocks everything)

- [x] T001 `src/lib/crm-constants.ts`: replace `DEAL_STAGES`/`Stage` with `STAGE_KINDS`, `StageKind`, `StageOption`, `MAX_PIPELINES`, `MAX_STAGES`; `src/lib/crm-input.ts` L69: `pipelineId`/`stageId` uuids, `MAX.stageName`/`pipelineName`, `stageNameInput`.
- [x] T002 `src/db/schema.ts`: `pipeline`, `pipelineStage` (kind check, `unique(id, pipeline_id)`, partial unique name indexes), `deal.pipelineId/stageId` + composite FK + `deal_pipeline_stage_idx`, history `fromStageId/toStageId`; drop old columns, check, index. `pnpm db:generate` → `drizzle/0011_custom_pipelines.sql`; hand-insert the seed and mapping SQL from plan.md (deals, `deal_stage_change`, `voice_change`, `voice_proposal`); review the SQL by hand.
- [x] T003 Test (SC-001, US1): `src/db/migration-pipelines.db.test.ts`: scratch database migrated to 0010, legacy rows in all six slugs (deals open and closed with lost reason, history with null `from_stage`, voice_change `stage` before/after incl. JSON null, pending `update_deal`/`create_deal` proposals), then 0011; assert every mapping, unchanged closed dates/reasons, counts; a fresh database has "Sprzedaż" with six stages in order and kinds.
- [x] T004 `src/lib/pipelines.ts`: `activePipelines`, `stageLabels`, `defaultStage`, `lockStage` (reads only).
- [x] T005 `src/lib/deals.ts`: stage ids, `closing(kind)`, joins for names/kinds, `listDeals` without the stage filter (rows carry pipeline/stage names), `boardDeals({pipelineId})`, `checkLinks` + `lockStage`, `updateDeal(loadedStageId)` with pipeline move, `moveDeal(stageId)` same-pipeline, `MoveUndo` with ids, `stage_missing`.
- [x] T006 Test (US2, US3, SR-001/002/009): update `src/lib/deals.db.test.ts` to stage ids and add: move into another pipeline's or archived stage refused; raw SQL cross-pipeline update refused by the composite FK; edit to another pipeline needs a stage and writes one history row with both stages; closing follows kind after a rename; undo refused when `from` was archived; board returns only the chosen pipeline. Its `listDeals({ stage })` assertions (L187-188) go with the removed parameter; 009's filter-compiler db tests must cover filtering by `stageId`/`stageKind`; list rows assert `pipelineName`/`stageName`. Update `src/lib/tasks.db.test.ts` L83, L116 fixtures to `defaultStage()`.

## Phase 2: Deals UI on stage ids (US2, US3)

- [x] T007 `src/app/(app)/deals/actions.ts`: uuid `loadedStageId`, undo token ids, `moveDealAction(dealId, stageId, …)`; `options.ts` adds active pipelines with stages.
- [x] T008 [P] `board.tsx`, `deal-move.tsx`, `stage-badge.tsx`: stages from props, `stageAt` validates ids, closed columns by kind, Lost dialog by kind, toasts with names.
- [x] T009 [P] `page.tsx`: `?pipeline=` with fallback, pipeline switcher (hidden with one pipeline) on the board only; list: Stage filter removed, Pipeline + Stage columns with names and kind badges, Pager params without `stage`; "Add deal" carries `?pipeline=`; `new/page.tsx` uses `defaultStage`.
- [x] T010 [P] `deal-form.tsx`: pipeline select + dependent required stage select, hidden `loadedStageId`, lost reason by kind (keep 007's `<CustomFields>` block); `[id]/page.tsx` and `deals-section.tsx` show "Pipeline · Stage" and kind badges.
- [x] T011 [P] `src/components/timeline.tsx`: `stageLabels()` for history and voice changes (`stageId`), pipeline-move wording, "(archived)" suffix.
- [x] T012 Messages pl/en: remove `deals.stages`; add deals/errors keys from plan.md. Leftover `deals.stages.*` references fail `pnpm typecheck` (next-intl typed keys); grep confirms none remain.

## Phase 3: Settings → Pipelines (US4, US5)

- [x] T013 `src/lib/pipelines.ts` mutations: create (locale default stages), rename, reorder (exact set), add/rename/reorder/delete stage, archive pipeline, bulk move with one history row per deal, archive-or-delete rule, caps, row locks.
- [x] T014 Test (US4, US5, SR-003/004/005/008, AC-2/4/8/9): `src/lib/pipelines.db.test.ts` per plan.md test plan, including two concurrent transactions (move into a stage vs delete of it) ending with no deal in an archived stage.
- [x] T015 `src/app/(app)/settings/pipelines/{page.tsx,[id]/page.tsx,actions.ts}` + "Pipelines" tab in `settings/layout.tsx`; dialogs with required target and deal counts (ICU plural); Up/Down buttons 44 px on phones; `settings.pipelines.*` messages pl/en. Add `/settings/pipelines` and `/settings/pipelines/<sprzedaz id>` to the path list in `e2e/a11y.spec.ts` L54.

## Phase 4: Voice extraction (US6)

- [x] T016 `src/lib/extraction/{schema,context,prompt,normalise,apply}.ts`: stage aliases enum per call, stages block in prompt via `plain()`, open deals by kind, alias→id, cross-pipeline drop, default stage, apply derives `pipelineId`, undo with ids; `src/components/proposals/proposal-row.tsx` stage select from stages prop. Test: `normalise.test.ts` (alias mapping, unknown alias rejected, cross-pipeline `invalid_field`, default stage) and `extraction.db.test.ts` (prompt lists only active stages, sanitised names; confirm + undo restores stage id with history).

## Phase 5: End-to-end

- [x] T017 Update existing e2e for stage data (no weakened assertions):
  - `e2e/fixtures.ts`: add `stageId(name, pipeline = "Sprzedaż")` SQL helper.
  - `e2e/deals.spec.ts`: L5 `column()` unchanged; English-locale column/toast names become seeded names (L89-150: "Lead", "Oferta", "Wygrana", "Przegrana" instead of "Proposal", "Won", "Lost"); L160 insert uses `stage_id`/`pipeline_id`; L176 row assertion becomes "Kwalifikacja" plus the "Sprzedaż" pipeline cell; L177-179 (Stage filter select, `stage=lead` URL, "No deals match these filters") are removed with the filter they exercise and are owned by 009's views e2e (pipeline/stage filtering), which must cover the same behaviour; the "No deals match" empty state stays asserted via a search that matches nothing; assert the board opens on "Sprzedaż" by default (not on switcher visibility: `pipelines.spec.ts` may run in parallel with its own pipeline active).
  - `e2e/tasks.spec.ts` L16, `e2e/a11y.spec.ts` L41, L50, L53: `to_stage_id`, proposal payload `stageId`, voice_change field `stageId` with ids.
  - `e2e/voice-to-crm.spec.ts` L83: assert the stage name "Oferta" via join instead of `proposal`; `e2e/fake-ai/server.mjs` L46: alias of the "Oferta" stage line.
- [x] T018 New `e2e/pipelines.spec.ts` (unique names per run; never reorders or archives "Sprzedaż"):
  1. Settings → Pipelines: add pipeline "Partnerzy <tag>" → default stages; rename a stage; add "Demo" and "Umowa"; move "Umowa" up; duplicate name refused; won stage has no Delete.
  2. Board: switcher shows both; pick the new pipeline → URL `?pipeline=`, columns in the set order; create a deal from that board → lands in its first open stage; move by select to "Demo" with Undo.
  3. Edit a "Sprzedaż" deal: switch pipeline → save without stage refused with field error → pick "Demo" → saved; timeline shows "Sprzedaż · Oferta → Partnerzy · Demo" with the member.
  4. Delete "Demo" holding 2 deals: dialog names 2, Delete disabled until a target is chosen → pick "Umowa" → both deals in "Umowa", each timeline shows "Demo → Umowa"; "Demo" gone from board and settings, timeline still names it with "(archived)".
  5. Delete an unused empty stage → no target asked, gone.
  6. Archive "Partnerzy <tag>" into "Sprzedaż" (open → "Lead"): deals moved, won/lost kept closed; switcher gone if only "Sprzedaż" remains; `?pipeline=<archived id>` falls back to "Sprzedaż".
  7. Both locales: settings headings and dialogs in pl and en; phone viewport run of step 2 (tap targets).
- [x] T019 Phone (390 px) and desktop check of board switcher, deal form pipeline/stage, settings pages and dialogs, light and dark (DESIGN.md Sea Glass); WCAG scan via `a11y.spec.ts`; then full checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke`, `pnpm test:e2e` (full run: data model change affecting every deal spec), and the security gate (differential review, Semgrep, security review) per constitution II.
