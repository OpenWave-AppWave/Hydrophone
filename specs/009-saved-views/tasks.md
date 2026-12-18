# Tasks: Saved views

**Input**: `specs/009-saved-views/{spec,plan,research}.md`. Depends on 007 (custom fields, `activeFields`) and 008
(pipelines, `deal.pipeline_id`/`stage_id`) being merged into the branch first.

Every task ends with `pnpm lint && pnpm typecheck && pnpm test` green (plus `pnpm test:db` when it touches the schema
or a `*.db.test.ts`). `[P]` = can run in parallel with the other `[P]` tasks of the same phase (different files, no
dependency on an unfinished task).

## Phase 1: Setup

- [x] T001 Research: jsonb operators/ordering, Drizzle binding, URL caps, CRM precedent, 007/008 contracts; recorded in `specs/009-saved-views/research.md`.

## Phase 2: Foundational (blocks every story)

- [x] T002 Schema: `savedView`, `savedViewDefault`, `VIEW_ENTITIES` in `src/db/schema.ts` (plan "Data model": checks, partial unique name indexes, `unique(id, entity)`, composite FK, cascade); `pnpm db:generate --name saved_views`; review the SQL in `drizzle/00NN_saved_views.sql`; `pnpm test:db`.
- [x] T003 [P] Field catalog `src/lib/views/fields.ts` (built-in whitelist as one `BUILT_INS` object per list, one self-contained entry per field so 013 can add its company registry entries without touching anything else (plan "Field catalog"), incl. 008 `pipelineId`/`stageId`/`stageKind`; custom entries from `activeFields(entity)`; types, allowed operators, sort expressions) + unit test `src/lib/views/fields.test.ts` (every built-in key has a type, operators and a message key; `cf:` keys only for active fields of that entity).
- [x] T004 [P] Config schemas `src/lib/views/config.ts`: `viewConfig`, `checkConfig(strict|lenient)`, value schemas per type, relative date tokens, `parseOverrides`/`encodeFilters`, `legacyParams` (incl. deals-list `pipeline`/`stage` uuids → filters), `BUILT_IN` + unit test `src/lib/views/config.test.ts` (plan "Test plan" cases: caps, operator whitelist, `between` order, token range, base64url round trip, 4 KB cap, malformed → notice, each legacy parameter, lenient drops archived fields).
- [x] T005 Compiler `src/lib/views/compile.ts` (`compileView`) + unit test `src/lib/views/compile.test.ts` (ids/values only in params, never in SQL text (A1); unknown key strict error / lenient drop; multi-select not sortable (A10); id tiebreak; `me` → session user). Depends on T003, T004.
- [x] T006 DB test `src/lib/views/views.db.test.ts` part 1: every operator per type on real rows (absent key = empty, checkbox absent = not checked, money currency mismatch, multi `all_of`, archived option still matches, archived stage matches nothing, Warsaw day boundary for timestamps, nulls last both directions, SQL-ish values match literally and never error). Depends on T002, T005.
- [x] T007 Store `src/lib/views/store.ts` (list/get visible, create with caps, update with `updated_at` token and owner-only unshare, delete → encrypted undo token via `encryptSecret`, restore, set/get default) + `views.db.test.ts` part 2 (A2/A3 not-visible = `not_found` for get/update/delete/default; `view_changed`; `view_name_taken` both scopes; `view_limit` (A4); non-owner unshare refused; delete + restore keeps id and defaults; forged/expired token refused (A6); default falls back after delete). Depends on T002, T004.
- [x] T008 List functions take `where`/`orderBy`: `listPeople` (`src/lib/people.ts:17`), `listCompanies` (`src/lib/companies.ts:15`), `listDeals` + `boardDeals` (`src/lib/deals.ts:48,69`, count query with the same joins), `listTasks` (`src/lib/tasks.ts:51`, `dueWhere`/`DUE_WINDOWS` removed once T004 maps them); select `custom`; update `src/lib/people.db.test.ts`, `src/lib/tasks.db.test.ts` and other callers found by grep. Depends on T005.
- [x] T009 `src/lib/views/resolve.ts` (`resolveView`: legacy redirect, base view, default, overrides, lenient check, notices, kept query incl. board `pipeline`; `boardPipeline` per spec FR-013a with unit cases in `config.test.ts`) + db test cases in `views.db.test.ts` (no `?view` → default; `?view=all` → built-in; other member's personal id → built-in + `view_not_found`; view of another list → same). Depends on T004, T007.

## Phase 3: User Story 1 - Filter, sort and pick columns (P1)

- [x] T010 [P] [US1] `src/components/views/view-table.tsx` (name column first and sticky on phones, `aria-sort` header links, built-in cells via a per-page `cells` map, custom cells per type with safe links) + messages `views.cells.*`.
- [x] T011 [P] [US1] `src/components/views/filter-sheet.tsx` (Sheet, rows of field/operator/value by type, Add condition, Apply → `?f=`, inline errors via `Field`, 44 px targets) + messages `views.filters.*`, `views.ops.*`, `views.dates.*` in `messages/pl.json` and `messages/en.json`.
- [x] T012 [P] [US1] `src/components/views/columns-sheet.tsx` (checkbox list, Move up/down, phone Sort select + direction, Apply → `?cols=`/`?sort=`) + messages `views.columns.*`.
- [x] T013 [US1] Wire `src/app/(app)/people/page.tsx` and `src/app/(app)/companies/page.tsx`: `resolveView` → `compileView` → list function in `withoutQueryValues` → `ViewTable`; Filters/Columns buttons and active-filter chips; `Pager` gets the kept query; notices shown; empty state "Clear filters" → base view. Depends on T008–T012.
- [x] T014 [US1] Wire `src/app/(app)/deals/page.tsx` (list layout; `?layout=list` replaces `?view=list`; owner/stage selects at `:65-97` removed) and `src/app/(app)/tasks/page.tsx` (selects at `:43-80` removed; built-in "My open tasks"); legacy redirect active. Depends on T013.
- [x] T015 [US1] E2E `e2e/saved-views.spec.ts` part 1: companies with a custom select + "City contains" filter, Industry column, sort by name, reload keeps it; deals filter by pipeline + stage kind + amount sort (nulls last); tasks "Due before today" + "Assignee is me"; invalid number value shows inline error; malformed `?f=` shows the notice; legacy `/tasks?due=overdue` and `/deals?view=list&owner=me` show the same records. Update `e2e/deals.spec.ts:155-180`, `e2e/tasks.spec.ts:62` (filters via the sheet), `e2e/a11y.spec.ts:54`, `e2e/protection.spec.ts:5,58` (`/deals?layout=list`).

## Phase 4: User Story 2 - Save a view, personal or shared (P1)

- [x] T016 [US2] Server Actions `src/app/(app)/views/actions.ts`: `saveView`, `updateView` (zod input, `checkConfig(strict)`, `requireMember`, error codes `view_*`, `revalidatePath`) + messages `errors.view_*`; db/unit coverage through T007 plus an action-level test of zod refusal if not covered.
- [x] T017 [US2] `src/components/views/view-bar.tsx`: picker (My views / Shared, "Updated by", search over 10, phone bottom sheet), Save as view dialog (name, Only me / Whole team), Modified badge with Save / Save as new / Reset; rendered on all four pages + messages `views.picker.*`.
- [x] T018 [US2] E2E `e2e/saved-views.spec.ts` part 2: member A saves a shared view, member B sees and opens it; A's personal view hidden from B and its URL shows "This view does not exist or is not shared"; Modified → Save updates for both with "Updated by"; stale save from a second page refused with the message; duplicate name refused.

## Phase 5: User Story 3 - Rename, share, unshare, delete (P2)

- [x] T019 [US3] Actions `renameView`, `setViewShared` (owner-only unshare), `duplicateView`, `deleteView`, `undoDeleteView` in `src/app/(app)/views/actions.ts`; manage menu in `view-bar.tsx` with AlertDialog (shared wording) and toast Undo; messages `views.manage.*`.
- [x] T020 [US3] E2E `e2e/saved-views.spec.ts` part 3: B renames A's shared view; "Make personal" absent for B, Duplicate gives B a personal copy; B deletes the shared view, Undo restores it (same URL works); a forged delete of another member's personal view (direct action call via the UI of a second page after the view vanished) returns not found.

## Phase 6: User Story 4 - My default view per list (P2)

- [x] T021 [US4] Action `setDefaultView`; "Set as my default" / "Remove default" in the manage menu; `resolveView` default already in T009; messages.
- [x] T022 [US4] E2E `e2e/saved-views.spec.ts` part 4: A sets a default on Companies → `/companies` applies it; B's `/companies` unaffected; `?view=all` shows the built-in; after the view is deleted `/companies` falls back without error.

## Phase 7: User Story 5 - Deals board follows the view (P3)

- [x] T023 [US5] Deals board: `boardDeals({ where })` from the active view's filters, pipeline chosen by `boardPipeline` (FR-013a), `ViewBar` + Filters on the board (no Columns), layout switch keeps `view`/overrides/`pipeline`; stage totals from the filtered cards (`src/app/(app)/deals/board.tsx`).
- [x] T024 [US5] E2E `e2e/saved-views.spec.ts` part 5: view "Owner is me, Amount ≥ 10 000 PLN" on the board shows only matching cards and totals; switching board ↔ list keeps `?view=`; a view filtering on Partnerships opens the board on Partnerships, a two-pipeline view on the first pipeline, `?pipeline=` wins; `/deals?layout=list&pipeline=<id>&stage=<id>` lists only that stage's deals.

## Phase 8: Polish & cross-cutting

- [x] T025 [P] a11y: add the Filters and Columns sheets open and the view picker to `e2e/a11y.spec.ts` (axe clean); keyboard-only run through save/delete/undo.
- [x] T026 [P] `AGENTS.md` Layout: one line for `src/lib/views` (the compiler is the only path from a view key to SQL).
- [x] T026a Board size (found in 008: ~1,000 open deals render 3.4 MB of HTML and take 35 s to audit): each board column
  shows at most 50 deals (newest change first, after the view's filters); the column header keeps the full count and
  sum; under the last card a "Show all N" link opens the list layout filtered to that stage (`stageId` filter, same
  view). Moving a card works the same. db test (cap, totals over all deals), e2e (60 deals in one stage → 50 cards,
  header 60, link lands on the filtered list).
- [x] T026b e2e data growth: `e2e/global-setup.ts` also deletes deals, people and companies created by test members
  (`@example.com` / `@db-test.example`) that were deactivated more than 15 minutes ago, in one transaction with their
  notes and tasks; db test or e2e check that a fresh run starts with < 200 open deals.
- [x] T026c Design-system sync (Ocean DESIGN.md §5, 2026-12-18): `src/components/ui/table.tsx` and `src/components/section-tabs.tsx` match `../design-system/components` (Hydrophone-only changes kept and named); sidebar from `lg` (sheet below) in the app shell; `<main>` is `@container/main`; across the list pages (people, companies, deals list, tasks, team, voice inbox, settings) optional columns use `hidden @xl:table-cell`, width limits sit on an element inside the cell, other scroll boxes get `contain-inline-size`, `input[type=file]` gets `w-full`. E2E `e2e/responsive.spec.ts`: every main page at 320, 390, 768, 1024, 1440, 1920 px has no horizontal page scroll (the deals board's own scroller allowed); screenshots at 320/768/1024 too.
- [x] T027 Security gate: differential review of the diff, Semgrep, security review against SR-001…SR-008 and abuse cases A1–A10 (each mapped to a passing test), `pnpm audit` (no new packages expected).
- [x] T028 Phone (390 px) and desktop check of People, Companies, Deals list + board and Tasks with views, sheets and picker, in light and dark theme (sticky name column, 44 px targets, Float surfaces readable); then full checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke` and the full e2e suite (`pnpm test:e2e`) on the compose stack.
