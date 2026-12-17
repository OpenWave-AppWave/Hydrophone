# Feature Specification: Tasks and reminders

**Feature Branch**: `feature/003-tasks-reminders` (stacked on `feature/002-deal-pipeline`)
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: AQUA queue item 003: "Tasks and reminders: due date, assignee, linked record; 'today' on the home page; reminder email from the worker"

## User Scenarios & Testing

### User Story 1 - Never forget a follow-up (Priority: P1)

A member adds a task ("Wyślij ofertę", due Friday, linked to the Acme deal, assigned to me), sees it on the home page
when it is due, and ticks it off.

**Independent Test**: Create a task due today from a deal page; it shows under Today on the home page; tick it and it
moves to done with an Undo toast.

**Acceptance Scenarios**:

1. **Given** a person, company or deal page, **When** the member adds a task, **Then** it is linked to that record and listed in the record's Tasks section.
2. **Given** tasks due yesterday, today and next week, **When** the member opens the home page, **Then** "Overdue" and "Today" list the first two (overdue in warning tone), and "Next 7 days" the third.
3. **Given** an open task, **When** the member ticks it, **Then** it shows done at once with Undo for 8 s; the record's timeline gains "Task done: …".
4. **Given** the home page with nothing due, **Then** a calm empty state says there is nothing due today.

### User Story 2 - One list of everything to do (Priority: P1)

A Tasks page lists tasks with filters: assignee (me/anyone), status (open/done), due (overdue, today, this week, any),
live and in the URL; sorted by due date, undated last.

### User Story 3 - A morning reminder (Priority: P2)

At 7:00 Europe/Warsaw each member with overdue or due-today open tasks gets one email listing them with links (when
system SMTP is set up). A member can turn it off on the Account page.

**Acceptance Scenarios**:

1. **Given** two members with due tasks, **When** the 7:00 job runs, **Then** each gets one email with only their tasks; a second run that day sends nothing.
2. **Given** a member who turned the reminder off, a deactivated member, or no SMTP, **Then** no email is sent.
3. **Given** the worker was down at 7:00, **When** it starts at 9:00, **Then** that day's reminders still go out once.

### Edge Cases

- Title 1–300 characters; due date optional; due time optional (only with a date); assignee must be an active member.
- A task links to at most one record; deleting the record keeps the task (link cleared) unless it is done, then it is deleted with the record.
- Dates are calendar dates in Europe/Warsaw; "today" follows the member's day in that zone, also around midnight and DST changes.
- Reassigning a task to someone else is allowed for any member (no roles).

## Requirements

- **FR-001**: Members MUST create, edit, complete, reopen and delete tasks: title, due date, due time, assignee (default: me), linked person/company/deal.
- **FR-002**: Record pages MUST show their open tasks and a form to add one; completing a task MUST add a timeline entry on its record.
- **FR-003**: The home page MUST show the member's Overdue, Today and Next 7 days tasks.
- **FR-004**: The Tasks page MUST filter by assignee, status and due window (live, in the URL), 50 per page.
- **FR-005**: The worker MUST send each opted-in active member at most one reminder email per day at or after 7:00 Europe/Warsaw, listing overdue and due-today open tasks with links built from `BETTER_AUTH_URL`.
- **FR-006**: Account page gains "Email me my tasks each morning" (default on).
- **FR-007**: Nav gains Tasks (with a count pill of the member's overdue + today tasks); pl/en strings; Ocean design rules.

### Security Requirements

- **SR-001..006** as in 001.
- **SR-007**: The reminder job is idempotent: a unique (member, day) record is written in the same transaction that claims the send; a crash after claiming but before sending records the failure and retries once at the next run.
- **SR-008**: Email content is plain text plus the system HTML template; task titles are escaped in HTML; links only to this app.

### Key Entities

- **Task**: title, due date, due time, assignee, linked record, done at, done by, created by/at.
- **Reminder sent**: member, day, status.
- **Member preference**: morning task email on/off.

## Success Criteria

- **SC-001**: A member adds a task from a record page in under 10 seconds.
- **SC-002**: No duplicate reminder emails across worker restarts (tested).

## Assumptions (provisional, owner asleep; confirm or change)

- No recurring tasks, no push notifications yet (push can follow with the PWA), no per-task reminder times.
- Reminder hour fixed at 7:00 Europe/Warsaw for everyone.
