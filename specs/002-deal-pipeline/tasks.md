# Tasks: Deal pipeline

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

## Phase 1: Data
- [x] T001 Schema `deal`, `deal_stage_change`, `note.deal_id` + check; `pnpm db:generate --name deal_pipeline`; review SQL (the note check constraint must be dropped and re-added).
- [x] T002 [P] `src/lib/money.ts` + `money.test.ts`.
- [x] T003 `src/lib/deals.ts`; `notes.ts` accepts deals.
- [x] T004 `deals.db.test.ts`.

## Phase 2: Deals (US1)
- [x] T005 Messages pl/en (`deals.*`, stage names, errors, nav).
- [x] T006 `deal-form.tsx`, `deals/actions.ts`, `deals/new`, `deals/[id]/edit`.
- [x] T007 `deals/[id]` page with stage select, Lost reason, timeline with stage changes, delete.
- [x] T008 Deals sections on person and company pages.

## Phase 3: Board and list (US2, US3)
- [x] T009 `deals/board.tsx` adapted from MailOcean's board (drag, touch, select, optimistic, Undo), totals per currency.
- [x] T010 List view with filters (owner, stage, search) and pager; owner filter on the board.
- [x] T011 Nav item Deals.

## Phase 4: Tests
- [x] T012 `deals.spec.ts`; a11y additions; protection additions.
- [x] T013 Browser check 390/1440, light/dark.
- [x] T014 Full checks.
