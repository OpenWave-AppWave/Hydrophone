# Tasks: Custom fields

**Input**: `specs/007-custom-fields/{spec,plan,research}.md`. Each task ends with
`pnpm lint && pnpm typecheck && pnpm test` green (plus `pnpm test:db` for tasks touching the schema or a `*.db.test.ts`).
`[P]` = independent of the other `[P]` tasks in the same phase. Story tags: US1 define fields, US2 values on records,
US3 archive/restore/purge, US4 voice extraction.

## Phase 1: Data

- [x] T001 `src/lib/crm-constants.ts`: `CUSTOM_ENTITIES`, `CUSTOM_TYPES`, caps (`MAX_FIELDS = 50`, `MAX_AI_FIELDS = 15`,
  `MAX_OPTIONS = 100`). `src/db/schema.ts`: `customField` table and `custom` column + CHECK on person, company, deal,
  task (plan "Data"); `pnpm db:generate` → `drizzle/0010_custom_fields.sql`; review the SQL (partial unique index on
  `lower(label)`, CHECKs, defaults on existing rows).
- [x] T002 Export the `optional`, `email`, `website` rules from `src/lib/crm-input.ts` (no behaviour change).

## Phase 2: Core module (US1, US2, US3)

- [x] T003 `src/lib/custom-fields.ts`: `customSchema`, `parseCustom`, `customFormValues` + unit tests
  `src/lib/custom-fields.test.ts` (every type valid/empty/invalid, `javascript:` URL refused, money limits, archived
  current option accepted, unknown keys ignored, round trip).
- [x] T004 `src/lib/custom-fields.ts`: `listFields`, `activeFields`, `createField`, `updateField`, `moveField`,
  `archiveField`, `restoreField`, `setOptionArchived`, `saveCustom` + db tests in
  `src/lib/custom-fields.db.test.ts` (caps 50/15 under concurrent creates, label uniqueness and restore collision,
  type/entity immutable, rename keeps values, save merge keeps archived values, restore with AI cap turns AI-fill off).
- [x] T005 `purgeField`, `purgeOption` + db tests (field: values and `voice_change` `cf:` rows removed, refused when
  active; option: select cleared, multi pruned, empty array key removed; log line contains no values).

## Phase 3: Values on records (US2)

- [x] T006 Data functions `people.ts`, `companies.ts`, `deals.ts`, `tasks.ts` accept `custom` and call `saveCustom`
  in their transaction; db tests in the existing `*.db.test.ts` files (create with values, update keeps archived
  values, callers without `custom` leave it untouched).
- [x] T007 Actions `people|companies|deals|tasks/actions.ts`: `parseCustom` after `parseForm`, errors keyed
  `cf:<id>`; `src/components/custom-fields.tsx` controls; wire into `person-form.tsx`, `company-form.tsx`,
  `deal-form.tsx`, `task-form.tsx` and their pages (`new`, `edit`, `tasks/page.tsx`, `tasks/[id]/page.tsx`);
  messages pl/en. Test: e2e case "fill every type on a company form, invalid URL shows the field error and focus".
- [x] T008 [P] `src/components/custom-values.ts` + detail pages of people, companies, deals (`details` arrays). Test:
  e2e case "values show formatted on detail pages, cleared value disappears".

## Phase 4: Settings (US1, US3)

- [x] T009 Nav item `/settings` (`nav-links.tsx`), `settings/layout.tsx` with `SectionTabs`, `settings/page.tsx`
  redirect; messages. Test: smoke `/settings/fields` renders for a member.
- [x] T010 `settings/fields/page.tsx`, `field-dialog.tsx`, `actions.ts` (create, edit, move, AI-fill counter, option
  editor). Test: e2e "create select field with options, rename option, reorder, duplicate label refused, 16th
  AI-fill refused".
- [x] T011 Archived section, Restore, `purge-dialog.tsx` (typed label), option archive/restore/purge in the dialog.
  Test: e2e "archive hides field and keeps value, restore brings it back, purge with typed label removes it".

## Phase 5: Voice extraction (US4)

- [x] T012 `extraction/schema.ts` `answerSchema(ai)` + `fieldsOf`, `prompt.ts` rule, `run.ts` loads AI fields; unit
  tests in `normalise.test.ts` (schema without AI fields equals today's; strict JSON schema has every property
  required and nullable).
- [x] T013 `normalise.ts` alias/label mapping and per-field validation, `context.ts` `currentValues` with custom
  form values, `apply.ts` split + re-validation + `diff` per `cf:` key + Undo; db tests in
  `extraction.db.test.ts` (nothing written before Confirm, `voice_change` `cf:<id>`, archived-since field → item
  error, Undo restores/removes key).
- [x] T014 `proposal-row.tsx` custom controls and labels; `timeline.tsx` `cf:` labels ("Deleted field") and value
  formatting; fake AI phrase in `e2e/fake-ai/server.mjs`. Test: e2e "voice note proposes Branża = Produkcja,
  untick leaves it empty, Confirm writes it and the timeline shows the change".

## Phase 6: Polish

- [x] T015 `e2e/custom-fields.spec.ts` complete (cases from T007, T008, T010, T011, T014) and axe checks on
  `/settings/fields` and a form with every field type, light and dark (`wcagViolations` from `e2e/fixtures.ts`).
- [x] T016 `AGENTS.md` layout line for `src/lib/custom-fields.ts` and `/settings`; security pass on the diff
  (SR-001…009, abuse cases A1–A8).
- [x] T017 Phone (390 px) and desktop check, light and dark: Settings → Fields (dialog, options editor, purge
  dialog), every form with fields, detail pages, proposals panel; then full checks: `pnpm lint && pnpm typecheck &&
  pnpm test && pnpm test:db && pnpm test:smoke && pnpm test:e2e`.
