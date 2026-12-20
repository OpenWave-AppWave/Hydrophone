# Tasks: Inline editing of CRM fields

**Input**: `specs/016-inline-edit/{spec,plan,research}.md`

**Rules for every task**:
- Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green. Tasks that touch the schema or data functions
  also need `pnpm test:db`.
- Tests are written with the code, in the same task, unless the task is a test task of its own.
- `[P]` marks a task that can run in parallel with the other `[P]` tasks of its phase. `[USn]` is the user story.
- E2E spec: `e2e/inline-edit.spec.ts`, added to `AFTER_APP` in `e2e/playwright.config.ts` (project `views`). It creates
  its own members, records and custom fields (`ai_fill` off), and archives those fields in `afterAll`. Two members are
  signed in in separate contexts, each with its own `X-Forwarded-For` (AGENTS.md "Testing").
- UI strings go only through `messages/{en,pl}.json`. Every UI task follows DESIGN.md and the pattern from T001.

## Phase 1: Foundation

- [ ] T001 [P] Design system first (FR-032, constitution VI): add the inline field pattern to
  `../design-system/DESIGN.md`:
  - §7 Feedback rules: "Inline fields save per field: Enter or blur saves, Escape cancels, optimistic with rollback,
    toast with Undo 8 s, conflict shown under the field. The exception to the save bar, because nothing stays unsaved."
  - §8 Patterns: the trigger (a value button, or a link plus a pencil button), "Add…", the editor kinds, 44 px below
    `md`, focus return, the IME guard, cell editors ≥ 12 rem inside the table's scroll box.
- [ ] T002 Schema and migration `0019_inline_edit` (FR-018):
  - `CHANGE_SOURCES` gains `inline` (`src/db/schema.ts`);
  - `pnpm db:generate`, then review that the SQL only drops and re-adds `voice_change_source_check`;
  - db test in `src/lib/inline-edit.db.test.ts`: `inline` is accepted, `other` is refused, and an inline row with a
    `conversation_id` is refused by `voice_change_assistant_check`.
- [ ] T003 Canonical form values (SE-2) in `src/lib/extraction/context.ts`:
  - export a pure `formValues(type, raw, fields)` (the mapping `currentValues` does today), and use it inside
    `currentValues`;
  - add the `task` branch (title, dueDate, `dueTime` as `HH:MM`, assigneeId, personId, companyId, dealId, custom; `raw`
    includes `doneAt`);
  - clean cutover in `src/lib/assistant/changes.ts`: `taskRow`/`formOf` removed; `propose_reschedule_task` and
    `reschedule_task` read through `currentValues(…, "task", …)`;
  - `src/lib/assistant/assistant.db.test.ts` passes unchanged.
- [ ] T004 [P] `saveCustomField(conn, entity, id, fieldId, value | null)` in `src/lib/custom-fields.ts`:
  - a single-key jsonb write (`custom || {id: value}` or `custom - id`), also setting `updated_at`;
  - db test: the other active and archived values stay; null removes the key.
- [ ] T005 Catalog and input schema in `src/lib/inline-edit.ts` (FR-001–FR-003, SR-002, SR-003, SE-1, SE-5):
  - `UNITS` (plan table), `unitFor`, `unitForColumn`, the lost-reason condition;
  - `fieldInput` (strict zod: type, id, field ≤ 64, `loaded`/`value` with exactly the unit's keys, strings ≤ 8 000);
  - unit tests in `src/lib/inline-edit.test.ts`:
    - every AC-1 name and an unknown, foreign-entity or archived `cf:` id → `not_editable`;
    - extra keys (`nip` next to `city`, `stageId` next to `title`) and missing keys → refused (AC-2);
    - a 8 001-character string → `too_long` (AC-4);
    - `unitForColumn` maps every editable `ViewTable` column and none of the forbidden ones;
    - `formValues` round trip for every built-in unit and every custom type.
- [ ] T006 Save core `saveField(memberId, input, now)` in `src/lib/inline-edit.ts` (FR-013–FR-015, FR-017, SR-004–SR-006,
  SR-011, SE-3, SE-4): plan "Flow → Save", steps 2–4:
  - the deal lock order with one rerun;
  - the lost-reason condition;
  - the parse into the Edit schema (companies without `nip`), and `record_invalid` for issues outside the unit;
  - equal → no-op; stale → current values and `fieldText`;
  - writer error mapping;
  - history rows;
  - the sealed token (`inline:undo`).
- [ ] T007 Undo core `undoField(memberId, token, now)` (FR-016, SR-007, SE-6, SE-7): plan "Flow → Undo". The member id
  is a required argument.
- [ ] T008 Actions `src/app/(app)/inline/actions.ts` (SR-001, SR-009, SR-010, FR-026, SE-8):
  - `saveFieldAction` and `undoFieldAction`: `requireMember()` first, the `inline:<member>` bucket (60/min), zod,
    `withoutQueryValues`, `refresh()` on success, no `revalidatePath`;
  - unit test: the 61st call in a minute → `rate_limited` with no database call.
- [ ] T009 Test, db (`src/lib/inline-edit.db.test.ts`), save (SC-003, SC-004): every save case of plan "Test plan"
  (record types, equal, stale, per-unit independence, amount/name rows, due, company registry and description sources,
  deal links, lock order with a concurrent `deleteStage`, stage moved, task links and assignee, custom single key, cap,
  archived field, foreign option, `record_invalid`, record deletion removes inline rows).
- [ ] T010 Test, db and unit, Undo and token (SC-003, SC-004, AC-7, AC-12):
  - restores the value and deletes the rows;
  - second use → `changed`; after a later change → `changed`;
  - another member's token → `invalid`; tampered → `invalid`; 15 001 ms → `expired`;
  - `note` and `assistant` rows are never deleted;
  - a contact whose company changed → `person_not_in_company`.

## Phase 2: User Story 1 — change a field on a record page (P1)

- [ ] T011 [US1] `src/components/inline-field.tsx` (FR-006–FR-014, FR-016, FR-027–FR-029): plan "Client":
  - trigger kinds (value button, link + pencil, "Add…");
  - editors per kind;
  - Enter, Shift+Enter, blur, select-change and toggle commits; Escape;
  - the IME guard;
  - no-op skip;
  - `useOptimistic` display with `aria-busy`;
  - rollback with the error under the field (`aria-invalid`, `aria-describedby`, `role="alert"`), the `email_taken`
    and `record_invalid` links;
  - the conflict line;
  - the toast with Undo;
  - focus return and the count-heading fallback;
  - 44 px below `md`.
- [ ] T012 [US1] `src/components/inline-details.tsx` (FR-001, FR-025):
  - the record page `dl`, with `loaded` from `formValues`;
  - all active custom fields in order, empty ones as "Add…"; empty built-in units as "Add…";
  - read-only rows stay plain;
  - remove `customDetails` from `custom-values.tsx` once its last caller is gone.
- [ ] T013 [P] [US1] Person page `src/app/(app)/people/[id]/page.tsx`: the header name as `InlineField` (unit `name`);
  `InlineDetails` for email, phone, job title, company (record picker, type company) and custom fields. The Edit
  button stays (FR-004).
- [ ] T014 [P] [US1] Company page `src/app/(app)/companies/[id]/page.tsx` and `research-panel.tsx`:
  - the header name; website, phone and city inline; NIP read-only (decision 7);
  - the description inline in `ResearchPanel` (multi-line), keeping the research note when sources exist;
  - the registry facts untouched.
- [ ] T015 [P] [US1] Deal page `src/app/(app)/deals/[id]/page.tsx`:
  - the header title; amount (money), owner (member select: active members, plus the current deactivated one,
    plus "Unassigned"), company, contact (searcher `searchDealPeopleAction`, scope = the deal's company) and expected
    close inline;
  - lost reason inline only in a lost stage; closed date read-only;
  - `DealStage` unchanged (FR-024).
- [ ] T016 [US1] Task page (FR-004, A1):
  - rewrite `src/app/(app)/tasks/[id]/page.tsx` as a read view: `PageHeader` with the title as `InlineField`, Delete,
    and an Edit link (`tasks.editTitle`) to `/tasks/[id]/edit`; a details section with `TaskCheckbox`, due, assignee,
    related record (record picker over person, company, deal) and the custom fields;
  - new `src/app/(app)/tasks/[id]/edit/page.tsx` with today's `TaskForm`, returning to `/tasks/[id]`;
  - the History section comes in T021.
- [ ] T017 [P] [US1] Messages: the plan's keys in `messages/en.json` and `messages/pl.json` (FR-031). Check the Polish
  strings at 320 px in T031.
- [ ] T018 [US1] Test, e2e `e2e/inline-edit.spec.ts` "record pages" (US1 1–9, FR-006–FR-012, FR-016):
  - person phone: Enter saves, toast, value stored, then Undo restores it and the timeline entry is gone;
  - blur saves (Tab away); Escape cancels and focus returns to the trigger;
  - unchanged value: no request (count the action calls through the page's request log), no toast;
  - invalid email → error under the field, the editor keeps the text, the database is unchanged; `email_taken` shows
    the link to the other person;
  - company website `acme.pl` → `https://acme.pl`; description: Shift+Enter keeps a line break, Enter saves;
  - deal amount and currency in one save; owner select; a company whose contact works elsewhere →
    `person_not_in_company`;
  - task page: title, due date + time (time without date refused), assignee, related record; the done checkbox still
    works; `/tasks/[id]/edit` saves through the form;
  - the record deleted in another context → error toast, no editor.

## Phase 3: User Story 2 — never overwrite (P1)

- [ ] T019 [US2] Test, e2e "conflict" (US2 1–6, FR-013–FR-015, SC-002):
  - two contexts on one company: A saves the city, then B saves another city → the conflict line with A's value, the
    database keeps A's; B's second Enter saves;
  - B presses Escape instead → A's value shows;
  - A changes the phone, then B saves the city → no conflict;
  - A saves the same value B then saves → success, one history entry only;
  - the conflict also appears when A changed the field on the Edit page, and with the same member in two tabs.

## Phase 4: User Story 3 — history (P1)

- [ ] T020 [US3] `src/components/change-entries.tsx` (FR-019):
  - move the change rendering out of `timeline.tsx`;
  - the `inline` title "Edited" with `Pencil`;
  - the group key gains the source and the actor (`voiceChangesFor` in `src/lib/extraction/read.ts` also selects
    `actorId`);
  - `FIELD_LABELS` for the description, owner, lost reason and the task fields;
  - `changeNames()` for linked records and members (one query per kind), "—" for deleted ones, replacing
    `linkChanged`;
  - `Timeline` uses it.
- [ ] T021 [US3] Task History section on `src/app/(app)/tasks/[id]/page.tsx` (FR-020): `voiceChangesFor(task.id)`
  rendered with `change-entries.tsx`, newest first, and `EmptyState compact` when there are none.
- [ ] T022 [US3] Test, e2e "history" (US3 1–4):
  - one inline edit per record type plus a custom select and a money field → "Edited · {member} · {label}: {before} →
    {after}" with formatted values and option labels;
  - a deal owner change shows both member names, and a contact change shows both person names;
  - the task History section lists the task's edit;
  - an undone edit is gone;
  - an existing voice-note entry still shows "Changed by voice note" (seeded `voice_change` row).

## Phase 5: User Story 4 — list cells (P2)

- [ ] T023 [US4] `src/components/views/view-table.tsx` (FR-002, FR-021–FR-023):
  - the `edit` prop: editable columns through `unitForColumn` and the row condition, the cell content as `display`,
    `variant="cell"`;
  - the name column untouched;
  - the list selects in `src/lib/people.ts`, `src/lib/deals.ts`, `src/lib/tasks.ts` (and `companies.ts` if needed)
    gain the raw columns `formValues` needs (plan "Lists");
  - the count headings get `tabIndex={-1}` for the focus fallback.
- [ ] T024 [US4] List pages `src/app/(app)/{people,companies,deals,tasks}/page.tsx`:
  - pass `edit` (members from `activeMembers()`, the edit hrefs);
  - Deals: `cells.stageId` renders `StageSelect` + `useDealMove` with the row's pipeline stages (FR-024) in a small
    client wrapper next to `deal-move.tsx`.
- [ ] T025 [US4] Test, e2e "lists" (US4 1–6):
  - People: the email cell link has an `href` `mailto:` and its pencil opens the editor, so a tap on the link starts
    no editor; tapping the name navigates and starts no editor;
  - Companies: city cell Enter; Deals list: expected close via the date input; Tasks: due cell;
  - Deals list stage cell: move to a lost stage → the lost reason dialog, then Undo;
  - the People list filtered by job title (view filter "title contains Dyrektor"): editing that row's job title to
    "Kierownik" makes the row leave after the save, focus lands on the count heading, and the toast's Undo still
    restores it;
  - a cell conflict shows the same line as on the record page.

## Phase 6: User Story 5 — empty custom fields (P2)

- [ ] T026 [US5] Test, e2e "empty custom fields" (US5 1–5, FR-025):
  - one active person field per type (text, number, money, date, select, multi-select, checkbox, URL, email, phone)
    shows "Add…" on a person without values; each is filled once and stored;
  - the checkbox saves on toggle;
  - the multi-select saves once on leaving the group;
  - a number typed with a decimal comma in `pl` is stored as a number;
  - an empty built-in (city) shows "Add…";
  - an archived field is not shown.

## Phase 7: User Story 6 — phone, keyboard, accessibility (P2)

- [ ] T027 [US6] Test, e2e "forbidden fields" (FR-003, decision 7):
  - on a company with registry facts (seeded by SQL), NIP, REGON, KRS, legal name, legal form, PKD, address, VAT
    status, sources and checked-at have no edit control;
  - the deal page has none for pipeline and closed date;
  - the Companies list has none in the people, NIP and registry columns;
  - the Deals list has none for pipeline and closed date;
  - no list has one in the name column or the created/updated columns.
- [ ] T028 [US6] Test, e2e "keyboard" (US6 3, FR-027): keyboard only on a deal page:
  - Tab to the amount trigger, Enter, type, Tab to the currency, choose, Enter → saved, with focus on the trigger;
  - Escape on another field → focus back;
  - the visible focus ring is present (`:focus-visible` outline width ≥ 2 px);
  - Enter during composition (a dispatched `keydown` with `isComposing`) does not save.
- [ ] T029 [US6] Test, e2e "mobile 390" (US6 1–2, FR-029):
  - a `hasTouch`, `isMobile` context at 390 × 844: edit a text, a member select, a date and a money field on a deal
    page, and a list cell on People;
  - every trigger and editor control has a bounding box ≥ 44 × 44;
  - inputs carry the expected `type`/`inputmode`/`enterkeyhint`;
  - `document.documentElement.scrollWidth <= innerWidth` with an editor open.
- [ ] T030 [US6] Test, e2e "axe" (FR-028, FR-030, SC-005):
  - `@axe-core/playwright` in light and dark at 390 and 1440 px on the person page and the People list, with an editor
    open, with a field error, and with a conflict line;
  - the error and conflict messages are referenced by the input's `aria-describedby`;
  - the toast region announces the save;
  - `reducedMotion: "reduce"` set.
- [ ] T031 Test, responsive (FR-029, SC-005, DESIGN.md §5): `e2e/responsive.spec.ts` adds `/tasks/[id]` and
  `/tasks/[id]/edit`. At each of 320, 390, 768, 1024, 1440 and 1920 px:
  - open the longest-label custom field editor on the seeded company page and a cell editor on `/companies?cols=…`;
  - assert no sideways page scroll;
  - the table scrolls inside its panel;
  - check the Polish strings.

## Phase 8: Polish and close

- [ ] T032 Measure SC-001 and SC-006 on the local stack:
  - 50 sequential inline saves through the UI, timing from Enter to the toast (p95 ≤ 1 s);
  - the server time of `saveFieldAction` (p95 ≤ 300 ms, from a temporary `performance.now()` log removed afterwards);
  - record the numbers in research.md.
- [ ] T033 Docs:
  - `AGENTS.md`: Layout gains `src/lib/inline-edit.ts` (the unit catalog is the only path from a field name to columns,
    and the `inline` change source), `components/inline-field.tsx` and `inline-details.tsx`;
  - Conventions gains "single-field saves go through `saveFieldAction`; new editable fields are added to `UNITS`";
  - copy `inline-field.tsx` as the reference component to `../design-system/components/`.
- [ ] T034 Security gate (constitution II):
  - differential review;
  - Semgrep;
  - security review against SR-001…SR-012 and AC-1…AC-15, with manual probes through a modified client (forged
    field, extra keys, foreign ids, an oversize value, an XSS payload in every text unit and its display in the
    timeline, list and conflict line, a forged, foreign and replayed Undo token, 70 saves in a minute);
  - `pnpm audit` (no new package expected);
  - note the assistant's existing deal lock order (research.md);
  - no high or critical finding left open.
- [ ] T035 UI review and full checks:
  - `impeccable` or `web-design-guidelines` and `accessibility-review` on the record pages and lists, in light and
    dark;
  - then `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke && pnpm test:e2e`, all green.

## Dependencies

- T001 → T011 (the pattern before the UI).
- T002, T003, T004 → T006. T005 → T006 → T007 → T008. T006 → T009. T007 → T010.
- T008 → T011 → T012 → T013, T014, T015, T016. T017 can run alongside T011–T016.
- T013–T017 → T018, T019.
- T020 → T021 → T022.
- T011, T005 → T023 → T024 → T025.
- T012 → T026. T013–T016, T024 → T027–T031.
- Everything → T032–T035.

## Coverage map (user-facing behaviour → test task)

| Behaviour | Requirement | Test |
|---|---|---|
| Enter or blur saves, Escape cancels, focus return | FR-008, FR-027 | T018, T028 |
| Optimistic display, rollback with the error under the field | FR-010, FR-012 | T018 |
| Toast with Undo, Undo restores and removes history | FR-011, FR-016 | T018, T010 |
| No request for an unchanged value | FR-009 | T018 |
| Edit page normalisation rules (website, email) | FR-011, SR-004 | T018, T009 |
| Two-input units (name, amount, due, money) | FR-001, FR-007 | T018, T026, T009 |
| Task page read view and `/tasks/[id]/edit` | FR-004 | T018 |
| Any member edits any inline field (no roles) | FR-005 | T019 (two members) |
| Conflict refused, current value shown, save again | FR-013, FR-014 | T019, T009 |
| Per-unit conflicts, equal-value success | FR-013, FR-015 | T019, T009 |
| History rows with source `inline` | FR-017, FR-018 | T009, T002 |
| Timeline "Edited" with names and formatted values | FR-019 | T022 |
| Task History section | FR-020 | T022 |
| List cells: edit, link vs edit, name column, refresh, focus fallback | FR-002, FR-021–FR-023 | T025 |
| Deals list stage cell | FR-024 | T025 |
| "Add…" for empty custom and built-in fields, archived hidden | FR-025 | T026 |
| Forbidden fields have no control | FR-003, decision 7 | T027 |
| Forbidden fields refused by the server | SR-002, SR-003 | T005, T009 |
| Cross-record ids, link rules | SR-005 | T009 |
| Oversize values, XSS | SR-003, SR-004, SR-008 | T005, T009, T034 |
| Undo token forgery and replay | SR-007 | T010 |
| Rate limit | SR-009 | T008 |
| Keyboard, IME | FR-027 | T028 |
| 390 px touch | FR-029 | T029 |
| axe, screen-reader wiring | FR-028, FR-030 | T030 |
| Six widths | FR-029, SC-005 | T031 |
| Speed, refresh of the current page only | FR-026, SC-001, SC-006 | T032 |
| Polish and English strings | FR-031 | T017, T031 (Polish layout), T018 (no raw keys on screen) |
| Design system pattern first | FR-032 | T001 (doc), T035 (review) |
