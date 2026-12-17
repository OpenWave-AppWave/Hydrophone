# Implementation Plan: Tasks and reminders

**Branch**: `feature/003-tasks-reminders` (on top of 002) | **Spec**: `specs/003-tasks-reminders/spec.md`

## Data model (migration `0004_tasks_reminders`)

```
task            id uuid pk, title text not null, due_date date, due_time time, assignee_id text fk user (set null),
                person_id / company_id / deal_id uuid fk (set null), check num_nonnulls(person_id, company_id, deal_id) <= 1,
                done_at timestamp, done_by_id text fk user, created_by_id, created_at, updated_at
                indexes (assignee_id, done_at, due_date), (person_id), (company_id), (deal_id)
task_reminder   user_id text fk user cascade, day date, status text check in ('sending','sent','failed'), created_at,
                primary key (user_id, day)
user            + task_email boolean not null default true (better-auth additionalFields, input:false)
note            + kind text not null default 'note' check in ('note','task_done'), + task_id uuid fk task (set null)
```

Deleting a record keeps open tasks (link set null); done tasks of the record are deleted in the record's delete
transaction (people/companies/deals modules), since their only meaning was the record.

## Modules

- `src/lib/warsaw.ts`: `warsawToday(now)`, `warsawHour(now)`, `addDays(date, n)` on `YYYY-MM-DD` strings via
  `Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" })`; unit-tested around DST and midnight.
- `src/lib/tasks.ts`: `listTasks({ assignee, status, due, page })`, `myAgenda(userId, today)` → overdue/today/next7,
  `tasksFor(record)`, `createTask`, `updateTask` (assignee must be active), `completeTask` (sets done_at/by and inserts a
  `task_done` note on the linked record, one transaction), `reopenTask` (removes that note), `deleteTask`,
  `dueCount(userId, today)` for the nav pill.
- `src/lib/task-reminders.ts`: `sendDueReminders(now)`: if hour ≥ 7 Warsaw, for each active opted-in member with due
  tasks and no `task_reminder` row for today: insert row `sending` (on conflict do nothing → skip), build mail, send
  via `sendSystemMail`, set `sent`/`failed`. A `failed` row from today is retried once (status → `sending`, attempt via
  update … where status = 'failed').
- Worker: queue `task-reminders`, schedule `*/15 * * * *`, policy stately; job calls `sendDueReminders(new Date())`.
- CLI: `send-task-reminders` for manual runs and e2e.

## UI

- `(app)/tasks/page.tsx` with `LiveFilterForm` (assignee, status, due), table with checkbox (optimistic complete,
  Undo), title, due (warning tone when overdue, `<time>`), assignee, linked record link.
- `src/components/task-list.tsx` (compact list used on home and record pages), `task-form.tsx` (title, date, time,
  assignee select, hidden record link), `task-checkbox.tsx` (adapted from MailOcean `crm/task-checkbox.tsx`).
- Home page: replace the empty dashboard with the agenda (Overdue, Today, Next 7 days) and a quick add form.
- Record pages (person, company, deal): Tasks section; timeline renders `task_done` notes.
- Account page: toggle for the morning email (Server Action, `requireMember`).
- Nav: Tasks (`ListChecks`) in the CRM group with a count pill (overdue + today, coral when overdue > 0, mint otherwise).

## Tests

- Unit: `warsaw.test.ts` (DST spring/autumn, 23:30 UTC = next day in Warsaw).
- DB: `tasks.db.test.ts` (agenda windows, complete/reopen note, link cleanup on delete, assignee must be active),
  `task-reminders.db.test.ts` (one mail per member per day across two runs, opted-out/deactivated skipped, before 7:00
  nothing, failed retried once; mail sending faked by configuring GreenMail SMTP as in `system-mail.db.test.ts`).
- E2E: `tasks.spec.ts` (US1 from a deal page and the home page, US2 filters, US3 via `cli.mjs send-task-reminders` and
  GreenMail inbox); a11y adds `/tasks` and home with tasks.
