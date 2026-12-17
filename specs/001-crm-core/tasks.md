# Tasks: People and companies

Order matters unless marked [P]. Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

## Phase 1: Data

- [x] T001 Schema: `company`, `person`, `note` in `src/db/schema.ts` as in plan.md; `pnpm db:generate --name crm_core`; check the SQL (partial unique index, check constraint, cascades).
- [x] T002 [P] `src/lib/like.ts` + `like.test.ts` (escapes `\`, `%`, `_`; wraps in `%`).
- [x] T003 [P] `src/lib/crm-input.ts` + `crm-input.test.ts` (trim, empty → null, lengths, email lower-case, website scheme rule, rejects `javascript:`/`ftp:`).
- [x] T004 `src/lib/companies.ts`, `src/lib/people.ts`, `src/lib/notes.ts` per plan.md.
- [x] T005 `people.db.test.ts`, `notes.db.test.ts` per plan.md (`pnpm test:db` against the compose db after `pnpm db:migrate`).

## Phase 2: People (US1)

- [x] T006 Messages pl/en for people, notes, nav, errors.
- [x] T007 `(app)/people` list page + `loading.tsx`, search, pager, empty states.
- [x] T008 `PersonForm`, `people/actions.ts` (create, update, delete), `people/new`, `people/[id]/edit`.
- [x] T009 `people/[id]` detail page with delete dialog.

## Phase 3: Companies (US2)

- [x] T010 Messages pl/en for companies.
- [x] T011 `(app)/companies` list, form, actions, new, edit, detail with its people.
- [x] T012 Nav group CRM (People, Companies) in `nav-links.tsx`.

## Phase 4: Timeline (US3)

- [x] T013 `Timeline`, `NoteForm`, `NoteDelete` (optimistic delete, Undo 8 s), note actions; on person and company pages.

## Phase 5: Tests and polish

- [x] T014 E2E `people.spec.ts`, `companies.spec.ts`; extend `a11y.spec.ts` and `protection.spec.ts`.
- [x] T015 Browser check at 390 and 1440 px, light and dark; fix what the design review finds.
- [x] T016 Full checks: lint, typecheck, unit, db, smoke, the new e2e specs.
