# Feature Specification: People and companies

**Feature Branch**: `feature/001-crm-core`
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: "People and companies: list, search, detail, create/edit, person-company link, typed notes on a timeline" (AQUA queue item 001, first usable version of the CRM)

## User Scenarios & Testing

### User Story 1 - Keep a list of the people we sell to (Priority: P1)

A member adds a person (name, email, phone, job title, company), finds them again by typing part of a name, email,
phone or company, opens their page and edits the details.

**Why this priority**: Every later feature (deals, tasks, voice notes, AI extraction) attaches to people. Without
them nothing else has a place to land.

**Independent Test**: Sign in, add "Łukasz Nowak" with an email, search "nowak", open the result, change the phone,
see the change on the page and in the list.

**Acceptance Scenarios**:

1. **Given** no people, **When** a member opens People, **Then** an empty state says what is missing and offers "Add person".
2. **Given** the add form, **When** the member submits a first name only, **Then** the person is created and the member lands on the person's page with a success toast.
3. **Given** a person with email `a@firma.pl`, **When** another person is saved with `A@Firma.pl `, **Then** the form says the email already belongs to that person and links to them; nothing is saved.
4. **Given** 120 people, **When** the member types "now" in the search, **Then** the list updates without a submit button, the query is in the URL, and only matching people show, 50 per page.
5. **Given** a person, **When** the member deletes them and confirms in the dialog that names the person, **Then** the person and their notes are gone and the member is back on the list with a toast.

### User Story 2 - Group people under companies (Priority: P1)

A member adds a company (name, website, phone, city), links people to it from the person form, and sees on the
company page who works there.

**Why this priority**: B2B sales talk about companies; deals (002) attach to a company.

**Independent Test**: Add "Acme sp. z o.o.", add a person choosing Acme, open Acme and see the person; open the
person and follow the link back to Acme.

**Acceptance Scenarios**:

1. **Given** the person form, **When** the member picks a company from the list, **Then** the person page shows the company as a link.
2. **Given** a company with three people, **When** the member deletes the company and confirms, **Then** the company and its notes are gone and the three people remain without a company.
3. **Given** the Companies list, **When** the member searches by name, website or city, **Then** matching companies show with their number of people.

### User Story 3 - Write down what happened (Priority: P2)

On a person's or company's page a member writes a short note ("Called, wants an offer by Friday"). Notes show newest
first with author and time, on a timeline that later features (voice notes, deal changes) will join.

**Why this priority**: The timeline is where voice notes (005) land; typed notes are the fallback when speaking is
not possible.

**Independent Test**: Add a note on a person, see it on top of the timeline with your name and "just now"; add a note
on the person's company and see it on the company's timeline.

**Acceptance Scenarios**:

1. **Given** a person page, **When** the member submits an empty note, **Then** nothing is saved and the field says a note needs text.
2. **Given** a note the member wrote, **When** they delete it, **Then** it disappears at once with an Undo toast for 8 seconds; Undo restores it.
3. **Given** a note another member wrote, **When** the member views it, **Then** they see the author's name; any member may delete it (no roles).

### Edge Cases

- Names with Polish letters: searching "łukasz" finds "Łukasz"; case does not matter.
- Very long values are rejected with a field message (name 200, email 254, phone 50, title 200, website 2048 characters, note 10,000).
- A website without a scheme ("acme.pl") is stored as `https://acme.pl`; only http(s) URLs are accepted and shown as links with `rel="noopener noreferrer"`.
- Email is optional; when given it must be valid and is stored trimmed and lower-cased; it is unique among people.
- A company picked in the form that was deleted meanwhile: the save fails with "This company no longer exists".
- Two members edit the same person at once: the last save wins (no locking in this version).
- A deactivated member's notes keep showing their name.
- Opening a person or company that does not exist (or was deleted) shows the not-found page.

## Requirements

### Functional Requirements

- **FR-001**: Members MUST be able to create, view, edit and delete people with: first name (required), last name, email, phone, job title, company.
- **FR-002**: Members MUST be able to create, view, edit and delete companies with: name (required), website, phone, city.
- **FR-003**: People and Companies lists MUST be searchable with one text field (live, debounced, in the URL), case-insensitive, matching any part of the shown fields, sorted by most recently updated, 50 per page with next/previous.
- **FR-004**: A person's email MUST be unique (trimmed, lower-cased); a duplicate is refused with a link to the existing person.
- **FR-005**: Deleting a person or company MUST ask for confirmation naming the record; deleting a company MUST keep its people (unlinked); deleting either MUST delete its notes.
- **FR-006**: Members MUST be able to add a typed note to a person or a company and delete any note, with Undo.
- **FR-007**: Person and company pages MUST show a timeline of their notes, newest first, with author and relative time; a company's timeline shows only notes written on the company.
- **FR-008**: Every page and action MUST require a signed-in, active member; all members have the same rights.
- **FR-009**: All UI strings MUST exist in Polish and English; the screens follow the Ocean design system (list on Dense, PageHeader, EmptyState, loading skeleton, toasts) and work at 390 px and 1440 px.
- **FR-010**: The navigation MUST gain People and Companies; the command palette is out of scope.

### Security Requirements

- **SR-001**: Every Server Action and page calls `requireMember()`; ids from the client are validated as UUIDs and looked up, never trusted.
- **SR-002**: Input is validated with zod at the boundary (lengths above, email format, http(s) URL only).
- **SR-003**: Search text is passed as a bound parameter; LIKE wildcards in it (`%`, `_`, `\`) are escaped so they match literally.
- **SR-004**: Data calls that bind personal data run inside `withoutQueryValues` so errors never log names, emails or phones.
- **SR-005**: Rendered values are text only (React escaping); website links are built only from validated http(s) URLs.
- **SR-006**: No personal data in URLs except the search text the member typed; ids in paths are UUIDs.

### Key Entities

- **Company**: name, website, phone, city; who created it and when; last update time.
- **Person**: first and last name, email, phone, job title, optional company; who created and when; last update time.
- **Note**: text written by a member on exactly one person or one company; author and time. Later features add voice notes to the same timeline.

## Success Criteria

- **SC-001**: A member adds a person with a company in under 30 seconds on a phone.
- **SC-002**: Search answers in under 300 ms for 10,000 people on the production server.
- **SC-003**: Every new page passes axe in both themes at 390 px and 1440 px.

## Assumptions (provisional, owner asleep; confirm or change)

- One person belongs to at most one company (no history of past employers).
- No custom fields, tags, owners, import/export or merge of duplicates in this version.
- No soft delete: deleting is final (personal data), protected by the confirm dialog; notes get Undo because deleting them is frequent and cheap.
- Notes are plain text (no formatting, no attachments); a person's page does not show the company's notes.
- Search covers the visible fields only; accent-insensitive search ("lukasz" → "Łukasz") is not included.
