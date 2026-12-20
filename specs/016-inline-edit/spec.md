# Feature Specification: Inline editing of CRM fields

**Feature Branch**: `feature/016-inline-edit`
**Created**: 2026-12-20
**Status**: Draft. The owner decisions of 2026-12-20 are applied. The owner is away: every other open point is decided
with the recommended option and listed under Clarifications and Assumptions.
**Depends on**: 001 (records and their Edit pages), 007 (custom fields), 008 (pipelines and the stage control), 009
(list tables), 014 (`voice_change.source`, the assistant's lock/compare/write path).

**Input**: "Members edit CRM fields in place, without opening the Edit page."

Owner decisions (2026-12-20, fixed):
1. **Where**: on the person, company, deal and task pages, and in the cells of the list tables (People, Companies, the
   Deals list layout, Tasks).
2. **Save**: at once. Enter or leaving the field saves, Escape cancels. A success toast offers Undo for 8 s. The new
   value shows before the server answers, and a failure rolls it back with the error under the field.
3. **Conflict**: never overwrite. If someone changed that field since it was loaded, refuse, show their current value
   and ask the member to save again.
4. **History**: every manual inline change is recorded on the timeline as who / field / before → after, like voice and
   assistant changes. This is a new change source and needs a migration of the CHECK on `voice_change.source`
   (`CHANGE_SOURCES`).
5. **Empty custom fields** are shown on record pages as "Add…", so they can be filled in place.
6. **The Edit button and the `/edit` pages stay** as the second path: switching company or pipeline, NIP, several fields
   at once.
7. **Not inline-editable**:
   - the registry facts from the NIP lookup (REGON, KRS, legal name, legal form, PKD, registered address, VAT status,
     sources, checked at);
   - the NIP itself;
   - derived values (closed date, stage kind, people count);
   - the pipeline switch.

   Any member may edit anything else. There are no roles.

## Terms

- **Inline field**: a value on a record page or in a list cell that the member can change where it is shown.
- **Field unit**: what one inline save writes. Usually one field. Four units hold two inputs that only make sense
  together:
  - a person's name (first and last name);
  - a deal's amount (amount and currency);
  - a task's due (date and time);
  - a money custom field (amount and currency).
- **Loaded value**: the unit's stored value when the page (or the last save of that field) showed it.
- **Conflict**: the stored value of the unit is no longer the loaded value when the member saves.
- **Edit page**: the existing full form (`/people/[id]/edit`, `/companies/[id]/edit`, `/deals/[id]/edit`; for tasks
  `/tasks/[id]/edit`, see FR-004).
- **Inline change**: a history entry (`voice_change` row, source `inline`) written by an inline save.

## User Scenarios & Testing

### User Story 1 - Change a field on a record page (Priority: P1)

Anna opens Jan Kowalski's page. His phone number changed.
- She taps the phone value's edit button, types the new number and presses Enter.
- The new number shows at once. A toast says "Telefon zapisany" with Undo.
- The person's timeline gains "Edited · Anna · Phone: +48 600 100 200 → +48 601 222 333".

**Why this priority**: this is the feature. Today every small correction means opening the Edit page, changing one
field and saving the whole form.

**Independent Test**: on a seeded person, edit the phone inline. Expected:
- the toast appears;
- the page and the database hold the new value;
- one `voice_change` row with source `inline` names the member, `phone`, before and after;
- Undo within 8 s restores the old value and removes that row.

**Acceptance Scenarios**:

1. **Given** a person page, **When** the member opens the phone editor, types a value and presses Enter, **Then**:
   - the editor closes and the new value shows at once, marked as saving;
   - when the server answers, the value shows as stored (normalised), with a success toast that has Undo (8 s).
2. **Given** an open editor, **When** focus leaves it (Tab, a click elsewhere), **Then** the value is saved as with
   Enter.
3. **Given** an open editor, **When** the member presses Escape, **Then** nothing is saved, the stored value shows again
   and focus returns to the field's edit control.
4. **Given** the member typed an invalid email, **When** they press Enter, **Then**:
   - the optimistic value is withdrawn;
   - the editor stays open with what they typed;
   - the error "Enter a valid email address" sits under the field;
   - nothing is written.
5. **Given** a company page, **When** the member edits the website to `acme.pl`, **Then** it is stored and shown as
   `https://acme.pl` (the Edit page's rule).
6. **Given** a deal page, **When** the member changes the amount and the currency in the amount editor, **Then** both
   save together, in one toast and one timeline entry with two lines.
7. **Given** a task page, **When** the member edits the title, the due date and time, the assignee or the related
   record, **Then** each saves as above. The done checkbox keeps working as today.
8. **Given** the value is unchanged when the editor closes, **Then** nothing is sent and no toast appears.
9. **Given** a toast with Undo, **When** the member taps Undo within 8 s, **Then**:
   - the old value is back;
   - the history entry of that change is gone;
   - a toast confirms it.

   If the field changed again meanwhile, Undo is refused with a message and nothing changes.

---

### User Story 2 - Never overwrite a colleague's change (Priority: P1)

Anna opened Acme's page at 9:00. At 9:05 Piotr changed the city to "Gdańsk" on his phone. At 9:10 Anna types
"Gdynia" into the city editor and presses Enter.
- Nothing is saved. Under the field: "Someone changed this meanwhile. Now: Gdańsk. Save again to replace it, or press
  Escape to keep it." (copy in plan.md "Messages").
- Anna's "Gdynia" stays in the editor. She presses Enter again, and now it saves.

**Why this priority**: owner decision 3. Without it, inline editing makes silent lost updates more likely, because
pages stay open longer and saves are smaller and more frequent.

**Independent Test**: two browser contexts load the same company. The first saves the city, then the second saves a
different city. Expected: the second gets the conflict with the first one's value, the database keeps the first
value, and a second Enter in the second context saves.

**Acceptance Scenarios**:

1. **Given** the stored value differs from the loaded value, **When** the member saves a different value, **Then**:
   - nothing is written and no history row is added;
   - the editor stays open with the member's value;
   - the colleague's current value shows under it with the "save again" message;
   - the loaded value becomes that current value.
2. **Given** that conflict, **When** the member presses Enter again, **Then** the save goes through (unless the field
   changed yet again, which is a new conflict).
3. **Given** that conflict, **When** the member presses Escape, **Then** the field shows the colleague's value.
4. **Given** a colleague changed another field of the same record, **When** the member saves this field, **Then** it
   saves. The other field's change is kept. Conflicts are per field unit.
5. **Given** a colleague's change set the field to exactly the value the member saves, **Then** the save succeeds
   without a write or a history row.
6. **Given** the change came from the Edit page, a voice note, the assistant or another tab of the same member,
   **Then** it is a conflict like any other.

---

### User Story 3 - See who changed what (Priority: P1)

A deal's amount looks wrong. Piotr opens the deal and reads on its timeline: "Edited · Anna · 2 h ago · Amount:
40 000,00 zł → 4 000,00 zł".

**Why this priority**: owner decision 4. Inline edits are fast and easy to make by mistake, so they must be traceable
like voice and assistant changes.

**Independent Test**: edit one field of each record type and one custom field. Expected: the timeline (or the task's
History section) shows an "Edited" entry with the member, the field label and before → after, formatted as on the
page.

**Acceptance Scenarios**:

1. **Given** an inline save, **Then** the record's timeline shows an entry titled "Edited", with a pencil icon, the
   member's name, the time and one line per changed field, "Field: before → after".
   - Empty values show as "—".
   - Money, dates and numbers are formatted.
   - Options show their labels.
   - Linked records and members show their current names.
2. **Given** a task, **Then** the task page has a History section with the task's inline and assistant changes, in the
   same format, newest first.
3. **Given** an inline change that was undone, **Then** it no longer appears.
4. **Given** voice and assistant entries, **Then** they keep their titles ("Changed by voice note", "Changed by the
   assistant · confirmed by …"), and gain the same names for linked records and members.

---

### User Story 4 - Edit in the list table (Priority: P2)

On the Deals list Anna sees an expected close date in the past. She taps the cell, picks next Friday in the date
picker and presses Enter. The row shows the new date and a toast offers Undo.

**Why this priority**: owner decision 1. Lists are where members spot stale values. It is P2 because the record page
already covers every field.

**Independent Test**: on the People, Companies, Deals (list layout) and Tasks lists, edit one cell each. Expected: the
same save, conflict, toast, Undo and history as on the record page. Tapping the name still opens the record and never
starts an edit.

**Acceptance Scenarios**:

1. **Given** a list, **When** the member activates an editable cell whose value is not a link, **Then** the cell turns
   into the field's editor in place. Enter, leaving the cell and Escape behave as on the record page.
2. **Given** a cell whose value is a link (email, phone, website, company, contact, related record), **When** the member
   taps the link, **Then** it navigates or dials and no editor opens. The cell's separate edit button opens the editor.
3. **Given** the name column, **Then** it stays a link to the record and is not editable in the list.
4. **Given** a column that is not inline-editable (owner decision 7, created/updated dates, done date, pipeline),
   **Then** it shows no edit control.
5. **Given** the Deals list's stage column, **Then** it uses the existing stage control (the board's and the deal page's
   move: within the pipeline, the lost reason dialog, its Undo and stage history).
6. **Given** a save that moves the row out of the view's filters or changes its sort position, **Then** the row stays
   until the page refreshes after the save. The toast's Undo still works after the row is gone.

---

### User Story 5 - Fill an empty custom field in place (Priority: P2)

The team added a custom field "Źródło leada" last week. On an older person's page it shows "Źródło leada · Add…".
Anna taps "Add…", picks "Targi" and the value is saved.

**Why this priority**: owner decision 5. Today empty custom fields are hidden on record pages, so they can only be
filled on the Edit page.

**Independent Test**: create an active custom field of each type for people. On a person without values, every field
shows "Add…". Filling each one saves it, with history.

**Acceptance Scenarios**:

1. **Given** active custom fields for a record type, **Then** its record page lists all of them in field order. Empty
   ones show an "Add…" button labelled "Add {field}".
2. **Given** an empty built-in editable field (a phone, a city, an expected close date), **Then** it shows "Add…" in
   the same way, instead of today's "Not given".
3. **Given** a checkbox custom field, **When** the member ticks it, **Then** it saves at once, as the task checkbox does.
4. **Given** a multi-select custom field, **When** the member ticks options and leaves the group (or presses Enter),
   **Then** the set saves once.
5. **Given** an archived custom field, **Then** it is not shown on the record page and cannot be edited inline, as on
   the Edit page.

---

### User Story 6 - Phone and keyboard (Priority: P2)

On a phone at 390 px, Anna edits a deal's owner with the native picker and a task's due date with the native date
picker. On a laptop, Piotr tabs to a field's edit control, presses Enter, types, presses Enter and goes on tabbing.

**Why this priority**: members use Hydrophone on phones (voice-first). DESIGN.md requires 44 px touch targets, native
selects and full keyboard use.

**Independent Test**: e2e at 390 px with touch: edit text, select, date and money fields, and a list cell. Keyboard-only
e2e on desktop. axe at 390 and 1440 px in both themes, with an editor open, an error shown and a conflict shown.

**Acceptance Scenarios**:

1. **Given** a phone below `md`, **Then** every edit control and every editor control is at least 44 × 44 px, and inputs
   bring the right keyboard (email, phone, decimal, date).
2. **Given** an editor at 320 px, **Then** the page does not scroll sideways. A list cell editor scrolls with the table
   inside its panel.
3. **Given** keyboard use, **Then**:
   - Tab reaches every edit control;
   - Enter or Space opens the editor and focuses its first input;
   - Enter saves, Escape cancels;
   - focus returns to the edit control;
   - the focus ring is visible throughout.
4. **Given** a screen reader, **Then**:
   - edit controls are announced as "Edit {field}" or "Add {field}" with the current value;
   - the editor's input is labelled by the field;
   - an error or a conflict is announced and linked to the input;
   - the toast announces the save.

### Edge Cases

- **The record was deleted meanwhile**: the save answers `not_found`. The optimistic value is withdrawn, and an error
  toast says the record no longer exists. No editor reopens.
- **Another field of the record no longer validates** (a value stored under an older rule): the save is refused with
  `record_invalid` and a link to the Edit page. The stored values are untouched.
- **Email already used by another person**: `email_taken` under the field, with a link to that person (as the Edit
  page does).
- **A deal's company changes while its contact works elsewhere**: refused with `person_not_in_company` under the
  field. The member changes the contact first, or uses the Edit page. The contact is never cleared silently.
- **A deal's contact**: the picker offers only people of the deal's company when it has one (the Edit page's search).
- **Deactivated member as new owner or assignee**: refused (`owner_inactive`, `assignee_inactive`). A deactivated
  current owner or assignee still shows, and stays when another field is saved.
- **Task time without a date**: the due editor refuses it with `time_without_date`. Clearing the date clears the time
  in the same editor.
- **Task related record**: one of person, company or deal, or none. The picker searches all three.
- **Lost reason**: editable only while the deal is in a lost stage. Elsewhere it is not shown (as today).
- **A select option archived while the editor is open**: the save is refused with `invalid_option`, unless the record
  already held that option (the Edit page's rule).
- **A custom field archived while its editor is open**: refused with `not_editable`. The field disappears on refresh.
- **A company description written by web research**: an inline edit makes it the member's text, and its research
  sources are dropped (the Edit page's rule). Undo restores the text but not the sources.
- **Two fast saves of the same field** (Enter, then edit again before the answer): they run in order. The second uses
  the first's value as its loaded value.
- **Rapid saves of many fields**: they queue in the tab in order. Each answers on its own. Past 60 saves per minute
  the member gets `rate_limited` under the field, and nothing is lost from what they typed.
- **Network loss during a save**: rollback, the editor reopens with the typed value, and the generic error shows. No
  automatic retry.
- **Undo after the row left a filtered list**: works. The toast lives outside the table.
- **Undo after the member navigated away**: works within 8 s, because the toast is global to the app shell.
- **Undo of a value that is no longer valid** (a deleted linked record, a deactivated owner, a contact who moved
  company): refused with the reason. Nothing changes.
- **A save that reaches the server after its page closed** (tab closed during the request): it completes and is
  recorded. No toast.
- **The same member in two tabs**: the second tab's loaded value is stale, so it gets the conflict.
- **Very long values in a list cell**: the display stays truncated with a `title`. The editor shows the full value.
- **Multi-line text** (company description, lost reason): Enter saves, and Shift+Enter adds a line break.
- **Stage on the deal page and in the list**: unchanged behaviour of 008's stage control (FR-024).

## Requirements

### Functional Requirements

Scope

- **FR-001**: Record pages MUST offer these field units inline (decision 1, decision 7):

  | Record | Inline field units | Not inline |
  |---|---|---|
  | Person | name (first + last), email, phone, job title, company, every active custom field | — |
  | Company | name, website, phone, city, description, every active custom field | NIP and every registry fact, people count |
  | Deal | title, amount (amount + currency), owner, company, contact, expected close, lost reason (only in a lost stage), every active custom field. The stage keeps 008's control (FR-024). | pipeline, closed date, stage kind |
  | Task | title, due (date + time), assignee, related record (person, company or deal), every active custom field. Done keeps the existing checkbox. | done date |

  Created and updated dates are never editable.
- **FR-002**: The list tables (`ViewTable`: People, Companies, the Deals list layout, Tasks) MUST offer the same units
  in the cells of their columns:
  - People: company, email, phone, job title, custom fields;
  - Companies: city, website, phone, description, custom fields;
  - Deals: amount, company, contact, owner, expected close, lost reason (lost stage only), custom fields, and the stage
    through FR-024;
  - Tasks: due, assignee, related record, custom fields.

  The first (name) column stays a link to the record and is not editable in lists. Columns outside FR-001 show no edit
  control.
- **FR-003**: Fields outside FR-001 (decision 7 and the dates) MUST NOT render an edit control. The server MUST refuse
  them (`not_editable`, SR-002).
- **FR-004**: The Edit buttons and Edit pages of people, companies and deals MUST stay unchanged (decision 6). The task
  page becomes a record page like the others: its details are inline fields, and the existing task form moves to
  `/tasks/[id]/edit`, reached by an Edit button.
- **FR-005**: Every signed-in member can edit every inline field. There are no roles (decision 7).

Interaction

- **FR-006**: Opening an editor:
  - A value that is not a link is itself the edit control (a button). Click, tap, Enter or Space opens its editor.
  - A value that is a link (email, phone, website, URL custom field, company, contact, related record) keeps its link.
    A separate edit button ("Edit {field}") sits next to it.
  - An empty value shows "Add…" as the control ("Add {field}").
  - At most one editor is open per page. Opening another closes the first, which saves it (leaving the field).
- **FR-007**: Each unit has one editor kind:

  | Kind | Used for | Control |
  |---|---|---|
  | text | names, titles, job title, city, text custom fields | input |
  | multi-line | company description, lost reason | textarea, grows with content |
  | email, phone, URL | email, phone, website, those custom types | input with the matching `type`/`inputmode` |
  | number | number custom fields | input, `inputmode="decimal"`, the locale's decimal sign |
  | date | expected close, date custom fields | native date input |
  | due | task due | native date + time inputs |
  | money | deal amount, money custom fields | amount input + native currency select |
  | select | select custom fields | native select with an empty choice |
  | multi-select | multi-select custom fields | checkbox group |
  | checkbox | checkbox custom fields | checkbox, saved on toggle |
  | member | owner, assignee | native select of active members, plus the current deactivated one, plus "Unassigned" where the field may be empty |
  | record | person's company, deal's company and contact, task's related record | the existing record picker (`RecordCombobox`) |
- **FR-008**: Saving and cancelling:
  - Enter saves. In multi-line editors Enter saves and Shift+Enter inserts a line break.
  - Focus leaving the editor (its whole group for two-input units) saves.
  - Choosing in a native select saves when the select is the unit's only input (select, member). In two-input units
    (amount and currency) the group's blur or Enter saves.
  - Toggling a checkbox saves.
  - Choosing a record in the picker saves, and so does choosing the picker's empty choice (when the field may be
    empty). Escape inside the open list closes the list first; a second Escape cancels the edit.
  - Escape cancels: the stored value shows again, nothing is sent, and focus returns to the edit control.
- **FR-009**: When the editor closes with the unit's loaded value unchanged, nothing MUST be sent and no toast shown.
- **FR-010**: On save the editor MUST close and show the new value at once, marked as saving (`aria-busy`, muted),
  until the server answers (decision 2).
- **FR-011**: On success:
  - the field MUST show the value as stored (normalised, for example `https://` added, email lower-cased);
  - a toast "{field} saved" MUST offer Undo for 8 s (DESIGN.md toast rules);
  - the saved value becomes the unit's loaded value.
- **FR-012**: On failure the optimistic value MUST be withdrawn (decision 2):
  - the editor reopens with what the member typed;
  - the error sits under the field (`aria-invalid`, `aria-describedby`).

  The codes are those of the Edit pages:
  - `required`, `too_long`, `invalid_email`, `invalid_website`, `invalid_amount`, `invalid_currency`, `invalid_date`,
    `invalid_time`, `time_without_date`, `invalid_number`, `invalid_option`;
  - `email_taken` (with a link to the existing person), `person_not_in_company`, `owner_inactive`,
    `assignee_inactive`, `company_missing`, `person_missing`;
  - plus `not_editable`, `record_invalid` (with a link to the Edit page), `rate_limited` and the generic error.

  `not_found` (the record is gone) shows an error toast instead, and no editor reopens.

Conflict

- **FR-013**: Every save MUST carry the unit's loaded value. Under a row lock, the server MUST compare it with the
  stored value (decision 3):
  - if the new value equals the stored value, the save succeeds with no write and no history (idempotent);
  - else, if the loaded value differs from the stored value, it MUST refuse with `stale`, return the stored value and
    its display text, and write nothing;
  - else it writes.
- **FR-014**: On `stale` the editor MUST stay open with the member's value. Under it MUST be the conflict message with
  the current value as text, and the loaded value becomes the current one. The next Enter saves against it. Escape
  shows the current value.
- **FR-015**: Conflicts MUST be per field unit. A change to another field never blocks a save, and a save never
  touches another field. A conflict MUST be detected whatever path made the other change (Edit page, voice note,
  assistant, inline, another tab).

Undo

- **FR-016**: Undo restores the unit's value from before the save. It:
  - passes the same validation, link rules and conflict rule, with the saved value as the loaded value: it is refused
    if the field changed since;
  - deletes the inline change's history rows, in the same transaction, instead of adding reverse rows (014's
    precedent);
  - is single-use, offered 8 s in the toast and accepted by the server for up to 15 s;
  - confirms with a toast, or explains the refusal (`changed`, or the validation reason).

History

- **FR-017**: Every inline save that writes MUST add, in the same transaction, one `voice_change` row per stored column
  it changed:
  - `field`: the column name, or `cf:<id>`;
  - `before` and `after`: stored values;
  - `actorId`: the member;
  - `source = 'inline'`, with no note and no conversation.

  The amount unit writes up to two rows (amount, currency), and the name unit up to two (first, last name).
- **FR-018**: `CHANGE_SOURCES` MUST gain `inline`, with a migration of `voice_change_source_check` (decision 4). The
  `voice_change_assistant_check` stays valid as it is (inline rows have no conversation and no `confirmed_via`).
- **FR-019**: The timeline MUST render inline changes:
  - title "Edited", pencil icon, member, relative time;
  - one line per field: "{label}: {before} → {after}", formatted like voice entries;
  - labels for every inline field, including those voice cannot change: description, owner, lost reason, and the
    task fields;
  - linked records (company, contact, related record) and members (owner, assignee) by their current names. Deleted
    ones show "—".

  The same name rendering applies to voice and assistant entries.
- **FR-020**: The task page MUST show a History section with the task's change entries (inline and assistant), newest
  first, rendered as in FR-019, with an empty state when there are none.

Lists

- **FR-021**: A list cell MUST behave as FR-006–FR-016:
  - On devices with hover, the edit button of a link cell shows on row hover and on focus within the row.
  - On touch devices (coarse pointer) it is always visible.
  - An empty editable cell is itself the control ("Add {field}"). Its muted "Add…" text shows on hover or focus on
    devices with hover, and always on touch devices.
- **FR-022**: A cell editor MUST be at least 12 rem wide and may widen its column. The table scrolls sideways inside its
  panel, and the page never does.
- **FR-023**: After a save, the list MUST refresh in place. A row that no longer matches the view's filters or sort
  moves or disappears on that refresh, while the toast and its Undo stay.
- **FR-024**: The deal stage MUST keep 008's control on the deal page, and the Deals list's stage cell MUST use the same
  control (`StageSelect` with `useDealMove`):
  - stages of the deal's own pipeline;
  - the lost reason dialog;
  - its sealed Undo;
  - stage history (`deal_stage_change`).

  It is not an `inline` change source.

Empty fields

- **FR-025**: Record pages MUST list every active custom field of the record type in field order. Empty fields show
  "Add…" (decision 5). Empty built-in inline fields MUST show "Add…" too, replacing "Not given". Archived fields stay
  hidden.

Performance and refresh

- **FR-026**: An inline save MUST:
  - refresh only the page it was made on (not the whole app layout);
  - never call a network service;
  - run in order with the tab's other saves.

  The server time of a save SHOULD stay under 300 ms at the 95th percentile on the local stack (SC-006).

Accessibility, responsive, language, design system

- **FR-027**: Keyboard:
  - every edit control is reachable with Tab;
  - Enter or Space opens the editor and focuses its first input;
  - Enter saves, Escape cancels;
  - focus returns to the edit control after Enter, Escape or Undo, but not after a click elsewhere (the click wins);
  - when the refresh after a save removes the row from a list, focus moves to the list's count heading;
  - Enter and Escape are ignored while an input method is composing text (`isComposing`);
  - no focus trap;
  - list shortcuts never fire while an editor is open.
- **FR-028**: Screen readers:
  - the control's name is "Edit {field}" or "Add {field}", with the current value as its description;
  - the input is labelled by the field;
  - saving state uses `aria-busy`;
  - errors and conflicts are linked with `aria-describedby` and announced once (`role="alert"` on the message);
  - success is announced by the toast.
- **FR-029**: Touch and layout:
  - edit controls and editor controls are at least 44 × 44 px below `md`, and at least 24 × 24 px above;
  - inputs set `type`, `inputmode`, `enterkeyhint="done"` and `autocomplete="off"`;
  - no page scrolls sideways at 320, 390, 768, 1024, 1440 and 1920 px, with an editor open on a record page and in a
    list cell (DESIGN.md §5).
- **FR-030**: axe MUST be clean in light and dark themes at 390 and 1440 px on a record page and a list, with:
  - an editor open;
  - a field error shown;
  - a conflict shown.

  Reduced motion and reduced transparency MUST be respected.
- **FR-031**: Every new string MUST exist in `messages/pl.json` and `messages/en.json`.
- **FR-032**: The inline edit pattern MUST be added to `../design-system/DESIGN.md` (§7 feedback rules and §8
  patterns) before the UI is built (constitution VI). It must state that inline fields are the exception to the
  save-bar rule: they save per field, so no unsaved state builds up.

### Security Requirements

These were derived with the security-requirement-extraction method.

- **Assets**:
  - the integrity of CRM records;
  - the registry facts, which come only from public registers;
  - the change history, as an audit of who changed what;
  - personal data in field values;
  - the Undo capability.
- **Trust boundaries**:
  - browser ↔ the inline Server Actions (every argument is untrusted);
  - the stored values ↔ their rendering (values typed by any member reach every other member's screen).
- **Actors**: a signed-in member using a modified client or a script; a deactivated member with an old tab; another
  site (CSRF).

Each SR names the abuse cases (AC) it answers.

- **SR-001 (Authentication; AC-10, AC-11)**: both actions (save and Undo) MUST start with `requireMember()`. They are
  Server Actions only, with no route handler, and rely on Next.js's Server Action origin check and the session
  cookie's SameSite. A deactivated member's sessions are revoked (`team.ts`), so their open tabs cannot save.
- **SR-002 (Server-side field whitelist; AC-1, AC-2)**: the server MUST map `(record type, field unit)` to its form keys,
  its stored columns and its conditions (for example, lost reason only in a lost stage) from a constant catalog. It
  never takes these from the client.
  - Custom units are `cf:<uuid>` of an **active** custom field of the **same** record type.
  - Anything else MUST be refused with `not_editable` before any value is parsed. This includes `nip`, the registry
    columns, `pipelineId`, `stageId`, `closedAt`, `createdAt`, `createdById`, `updatedAt`, `custom`, `__proto__`, a
    `cf:` id of another entity or of an archived field, and unknown names.
  - A field name never reaches SQL as an identifier.
- **SR-003 (Input shape and size; AC-2, AC-4)**: the save input MUST pass a strict zod schema:
  - `type` ∈ person / company / deal / task, and `id` a UUID;
  - `field` ≤ 64 characters;
  - `loaded` and `value` objects whose keys are **exactly** the unit's form keys, with any extra or missing key
    refused;
  - every string ≤ 8 000 characters.

  Oversize input is refused before the database is touched.
- **SR-004 (Same validation as the Edit page; AC-4, AC-5, AC-13)**: values MUST pass the Edit page's rules:
  - `crm-input.ts` (lengths, email, `http(s)` websites only, amounts, currencies, dates, `time_without_date`);
  - `customSchema` (options of that field only, number and date rules);
  - the 60 000-byte custom document cap;
  - the link rules (`checkLinks`, active owner and assignee, foreign keys, at most one task link).

  A company save MUST NOT pass `nip`, so registry facts are written only by `writeRegistry`. No column outside the
  unit's stored columns changes, except `updatedAt` and the description's research sources (Edge Cases, A7).
- **SR-005 (Record and link binding; AC-3)**: the record MUST be read under row lock from the table of the given type.
  An id of another type, or a missing one, is `not_found`.
  - Linked ids (company, person, deal, member, option ids) are checked on the server, as on the Edit page.
  - A deal's contact must work at its company.
- **SR-006 (Compare-and-set; AC-8, AC-9)**: FR-013 MUST run under the row lock, in the same transaction as the write and
  the history. `loaded` is required, and there is no "force" option. A second save after a conflict is an ordinary
  save whose `loaded` value is the one the server returned.
- **SR-007 (Undo token; AC-7, AC-12)**: the Undo token MUST be sealed with `encryptSecret` (AES-256-GCM) under the AAD
  `inline:undo`. It holds:
  - the member id;
  - the record type and id;
  - the unit;
  - the canonical before and after values;
  - the ids of the history rows it wrote;
  - the time.

  Undo MUST be accepted only:
  - for the same member;
  - up to 15 s after the save;
  - while those history rows still exist with `source = 'inline'`, the same actor and the same record, which makes it
    single-use;
  - while the field still holds the saved value.

  A forged, altered or foreign token is `invalid`. Tokens are never logged.
- **SR-008 (Output encoding; AC-5)**: values, conflict texts and history before/after values MUST render as React text
  only, with no `dangerouslySetInnerHTML`.
  - Website and URL values link only when they start with `http(s)://` (checked again on render).
  - `mailto:` and `tel:` links are built from validated values.
  - Error codes are translated, and an unknown code shows the generic error.
- **SR-009 (Rate limit; AC-6)**: saves and Undos MUST share a per-member bucket of 60 per minute (`allow("inline:<member
  id>", 60, 60_000)`, the in-memory limiter of the single web container). Past it, the answer is `rate_limited`, and
  no database work is done.
- **SR-010 (Privacy and logs; AC-14)**: every database call that binds values MUST run inside `withoutQueryValues`.
  Values are never logged. History rows go with their record when it is deleted (existing deletes).
- **SR-011 (History integrity; AC-12)**: there MUST be exactly one write path (FR-017) that writes the change and its
  history in one transaction. Undo deletes only the rows named in its token, after the SR-007 checks.
- **SR-012 (No new capability; AC-1, AC-13)**: the inline path MUST write a subset of what the Edit page can write, with
  the same rules. The Edit page stays the only way to change the NIP, the registry facts, the pipeline, or several
  fields at once.

#### Abuse cases

| # | Abuse or failure | Answered by |
|---|---|---|
| AC-1 | A modified client sends `field: "nip"`, `"regon"`, `"pipelineId"`, `"closedAt"`, `"createdById"`, `"__proto__"`, or `cf:<id>` of another entity's or an archived field | Server catalog, `not_editable` (SR-002, SR-012) |
| AC-2 | A valid unit carries extra keys: `{ value: { city: "X", nip: "…" } }` or `{ stageId }` next to `title` | Strict keys per unit (SR-003) |
| AC-3 | Cross-record ids: a deal id sent as `type: "person"`; a contact from another company; a non-existent company; an option id of another field; a deactivated member as owner | Row read in the type's table, link rules (SR-005, SR-004) |
| AC-4 | Oversize values: a 1 MB string, a 2 001-character description, many custom values past 60 KB | zod sizes, schema limits, custom cap (SR-003, SR-004) |
| AC-5 | Stored XSS: `<img src=x onerror=…>` in a title, `javascript:alert(1)` as a website, markup in an email; then shown in the conflict text, the timeline or a list cell | Schema rules (website scheme, email), React text only, link re-check (SR-004, SR-008) |
| AC-6 | A script loops saves to flood the history or the database; double Enter plus blur | Rate limit; idempotent equal-value save; one commit per edit (SR-009, FR-013) |
| AC-7 | Undo token forged, altered, taken from another member, replayed after 15 s, or replayed twice | AES-GCM seal with AAD; member binding; time cap; single use through row deletion (SR-007) |
| AC-8 | A client omits or fakes `loaded` to overwrite a colleague's change silently | `loaded` required. A fake value only passes if it equals the stored value, which is the same as the allowed "save again" (SR-006). Accepted residual: the member could do the same through the UI. |
| AC-9 | Two members save the same field at the same moment | Row lock serialises; the second gets `stale` (SR-006) |
| AC-10 | Another website posts to the Server Action with the member's cookie (CSRF) | Next.js origin check, SameSite cookie (SR-001) |
| AC-11 | A deactivated member keeps editing from an open tab | `requireMember`, sessions revoked on deactivation (SR-001) |
| AC-12 | Undo used to delete history rows of other changes (a token naming other row ids) | Sealed token; rows must be `inline`, the same actor and the same record (SR-007, SR-011) |
| AC-13 | Registry facts or a research description altered through an inline path | No `nip` in company saves; registry columns not in any unit (SR-004, SR-012) |
| AC-14 | Values leak through logged database errors | `withoutQueryValues`, no value logging (SR-010) |
| AC-15 | Probing record ids through `not_found` versus `not_editable` answers | Accepted: ids are random UUIDs and every member can see every record (no roles) |

### Key Entities

- **Inline change**: a `voice_change` row with `source = 'inline'`:
  - `record_type`, `record_id`, `field` (a column name or `cf:<id>`);
  - `before`, `after` (stored values);
  - `actor_id`;
  - `created_at` (the transaction time, which groups the rows of one save);
  - `note_id`, `conversation_id` and `confirmed_via` null.
- **Field unit catalog** (code constant, no table): per record type, its units with their form keys, stored columns,
  editor kind and condition.
- **Undo token** (sealed, browser memory only): see SR-007.

## Success Criteria

- **SC-001**: Changing one field on a record page takes at most 3 interactions (open, type, Enter). The stored value and
  the toast appear within 1 s of Enter at the 95th percentile on the local stack (measured in T032).
- **SC-002**: In e2e, 0 conflicting saves overwrite. Every conflict scenario (other member, Edit page, other tab) shows
  the current value and writes nothing until the member saves again.
- **SC-003**: In db tests, 100 % of inline saves that change a value add exactly one history row per changed column, 0
  equal-value saves add a row, and an Undo removes exactly its rows.
- **SC-004**: Every SR-002 to SR-009 probe in the unit and db tests (AC-1 to AC-9, AC-12) is refused, with 0 writes and
  0 history rows.
- **SC-005**: axe is clean (light, dark, 390 and 1440 px) with an editor open, an error and a conflict, and no page
  scrolls sideways at the six widths with an editor open (T030, T031).
- **SC-006**: 50 sequential saves on the local stack have a server time ≤ 300 ms at the 95th percentile (measured once
  in T032 and recorded in research.md; not a CI gate).

## Clarifications

### Session 2026-12-20

The owner is away. No question went to them. Each point was decided with the recommended option, and the assumption
it creates is listed below.

- Q: Is a conflict per record or per field? → A: Per field unit (decision 3 says "that field"). A colleague's change
  to another field never blocks.
- Q: What is compared? → A: The unit's stored value against the loaded value, under a row lock, not `updatedAt`.
  That makes the check field-precise and covers every path that changes the value (A4).
- Q: Undo: a reverse history row or removal? → A: Removal, as 014's assistant Undo does. An undone edit leaves no
  trace (A5).
- Q: The task page has no read view today (it is the form). → A: It becomes a record page with inline fields, and the
  form moves to `/tasks/[id]/edit` (A1).
- Q: Enter in multi-line fields? → A: Enter saves, Shift+Enter adds a line break (A3).
- Q: "Add…" only for custom fields? → A: For every empty inline field, one rule (A10).
- Q: The deal stage? → A: 008's existing control everywhere, including the list cell (A9).
- Q: The conflict message names who changed it? → A: No. The Edit page writes no history, so the name is not always
  known (A18).
- Q: Rate limit? → A: 60 saves and Undos per member per minute (A12).
- Q: Lists outside `ViewTable` (home agenda, record pages' Tasks sections, deal board cards)? → A: Not in v1 (A13).

## Assumptions

- **A1**: The task page `/tasks/[id]` becomes a read view with inline fields (title in the header, then due, assignee,
  related record, custom fields), the done checkbox and the History section. The existing `TaskForm` moves unchanged
  to `/tasks/[id]/edit`. Links to `/tasks/[id]` keep working.
- **A2**: Four units save two inputs together: person name, deal amount, task due, money custom fields (Terms).
- **A3**: Multi-line editors (description, lost reason) save on Enter, and Shift+Enter inserts a line break. Text
  custom fields stay single-line, as on the Edit page.
- **A4**: The conflict check compares canonical form strings: the strings the Edit form would show, with `.` as the
  decimal sign and option ids comma-joined. It also detects changes made through paths that write no history, such
  as the Edit page.
- **A5**: Undo removes the inline change's history rows (014 precedent). The server accepts it for 15 s, against 8 s in
  the toast, as for deal moves.
- **A6**: Undo goes through the same validation. It can therefore be refused when the old value is no longer valid
  (a deactivated owner, a deleted linked record, a contact who moved company). The member then uses the Edit page.
- **A7**: An inline description edit drops the research sources (the Edit page's rule), and Undo does not bring them
  back.
- **A8**: Changing a deal's company when its contact works elsewhere is refused. Nothing is cleared silently.
- **A9**: The stage stays on 008's control (move, lost reason, Undo, stage history). No `inline` rows are written for
  stage moves, because stage history already exists and is shown on the timeline.
- **A10**: Every empty inline field shows "Add…", built-in and custom. Non-editable empty fields keep today's text.
- **A11**: The list's name column is not editable. Names are edited on the record page.
- **A12**: The rate limit is 60 saves and Undos per member per minute, in memory, for the single web container (as
  `rate-limit.ts` already is).
- **A13**: Inline editing in v1 covers only `ViewTable` lists and the four record pages. Task rows elsewhere keep the
  checkbox only. Deal board cards keep drag and the stage select.
- **A14**: Archived custom fields are not shown or editable inline, as on the Edit page. A held archived option stays
  selectable in its field's editor.
- **A15**: A save refreshes only the current page (Next.js `refresh()` from the action, as `saveTaskAction` and
  `setTaskDoneAction` do). Other tabs see the change on their next navigation, and their stale loaded values are
  protected by FR-013.
- **A16**: Server Actions run one at a time per tab, so saves queue in order. A save is a short database transaction,
  so it is not a `LONG_ACTIONS` entry.
- **A17**: The new source is named `inline`. The timeline calls it "Edited" ("Edytowano").
- **A18**: The conflict message says "someone" and shows the value, without a name.
- **A19**: Edit page saves still write no history, and still overwrite without a field-level conflict check (last write
  wins, unchanged). Extending history and conflicts to the Edit page is a separate feature.
- **A20**: The deal person picker in an inline editor uses the Edit page's search (`searchDealPeopleAction`). The other
  pickers use `searchRecordsAction`.
