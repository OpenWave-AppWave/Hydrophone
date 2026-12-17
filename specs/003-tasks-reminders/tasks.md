# Tasks: Tasks and reminders

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

## Phase 1: Data
- [x] T001 Schema `task`, `task_reminder`, `user.task_email`, `note.kind` + `note.task_id`; migration `tasks_reminders`; review SQL.
- [x] T002 [P] `src/lib/warsaw.ts` + tests.
- [x] T003 `src/lib/tasks.ts` + `tasks.db.test.ts`; record deletes remove done tasks.
- [x] T004 `src/lib/task-reminders.ts` + `task-reminders.db.test.ts`; worker queue; CLI command.

## Phase 2: UI
- [x] T005 Messages pl/en (`tasks.*`, home agenda, account toggle, reminder mail).
- [x] T006 Task components (list, form, checkbox with Undo).
- [x] T007 Tasks page with filters and pager; nav item with count pill.
- [x] T008 Home agenda; Tasks sections on person, company and deal pages; timeline renders `task_done`.
- [x] T009 Account toggle.

## Phase 3: Tests
- [x] T010 `tasks.spec.ts`; a11y and protection additions.
- [x] T011 Browser check 390/1440, light/dark.
- [x] T012 Full checks.
