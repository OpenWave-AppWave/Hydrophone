# Implementation Plan: People and companies

**Branch**: `feature/001-crm-core` | **Spec**: `specs/001-crm-core/spec.md`

## Summary

Three tables (`company`, `person`, `note`), one data module per entity in `src/lib`, four route groups under
`src/app/(app)` (`people`, `people/[id]`, `companies`, `companies/[id]`, each with `new` and `[id]/edit`), a shared
timeline component, nav entries and messages. Everything reuses existing patterns from this repo and MailOcean
(`contacts` list with `LiveFilterForm`, `PageHeader`, `EmptyState`, `Table`, `AlertDialog`, toasts with Undo).

## Technical context

TypeScript 6, Next.js 16.5 App Router (Server Components + Server Actions), Drizzle 0.45 on Postgres 18, zod 4,
next-intl 4, Ocean components. No new dependencies. Tests: Vitest (`*.test.ts`, `*.db.test.ts`), Playwright + axe.

## Constitution check

- I Smallest change: no new packages, no abstractions beyond one module per table; no owners, tags, custom fields.
- II Security: SR-001..006 map to `requireMember`, zod, `escapeLike`, `withoutQueryValues`, React escaping, UUID ids.
- III Tests: db tests for search, uniqueness and cascades; unit tests for input parsing; e2e for the three stories; axe.
- IV/V (AI, voice data): not touched; `note` is plain typed text, ready for 005 to add voice notes.
- VI Design: Ocean components only; touch targets 44 px below `md`.

## Data model (migration `0002_crm_core`)

```
company  id uuid pk, name text not null, website text, phone text, city text,
         created_by_id text fk user, created_at, updated_at
         index on updated_at desc
person   id uuid pk, first_name text not null, last_name text, email text, phone text, title text,
         company_id uuid fk company on delete set null,
         created_by_id text fk user, created_at, updated_at
         unique index person_email_idx on email where email is not null   -- stored lower-cased
         index on company_id, index on updated_at desc
note     id uuid pk, body text not null, person_id uuid fk person on delete cascade,
         company_id uuid fk company on delete cascade, author_id text fk user, created_at
         check (num_nonnulls(person_id, company_id) = 1)
         index on (person_id, created_at desc), index on (company_id, created_at desc)
```

Lengths are enforced by zod, not the database (as in the twins).

## Modules

- `src/lib/like.ts`: `escapeLike(text)` → `%…%` with `\ % _` escaped (unit-tested); MailOcean has the same one-liner inline.
- `src/lib/crm-input.ts`: zod schemas `personInput`, `companyInput`, `noteInput` (trim, empty → null, email lower-case,
  website: add `https://` when no scheme, accept only http/https) + unit tests.
- `src/lib/people.ts`: `listPeople({ q, page })` (join company name, total count), `getPerson(id)`, `createPerson`,
  `updatePerson` (both map the unique violation `person_email_idx` to `{ error: "email_taken", personId }`, check the
  company exists → `company_missing`), `deletePerson`.
- `src/lib/companies.ts`: `listCompanies({ q, page })` (with people count), `getCompany(id)` (with its people),
  `companyOptions()` (id, name for the select), `createCompany`, `updateCompany`, `deleteCompany`.
- `src/lib/notes.ts`: `listNotes({ personId } | { companyId })` (author name), `addNote`, `deleteNote` (returns the
  deleted row), `restoreNote(row)` for Undo (re-insert with the same id and time, only when the parent still exists).
- All writes bump `updated_at`; all data calls wrapped in `withoutQueryValues`.

## Routes and UI

- `(app)/people/page.tsx`: PageHeader (h1 People, "Add person"), `LiveFilterForm` with one search input (`q`),
  Dense `Table` (BlobAvatar + name and title, company link, email, phone, updated `<time>`), pager (`page` param),
  `EmptyState` (no people / no matches), `loading.tsx` skeleton.
- `(app)/people/new/page.tsx` and `(app)/people/[id]/edit/page.tsx`: one `PersonForm` client component
  (`useActionState`, `Field`, `NativeSelect` for company, `FormMessage`), actions in `(app)/people/actions.ts`.
- `(app)/people/[id]/page.tsx`: header with name, title and company link, details list, Edit and Delete
  (AlertDialog naming the person), `Timeline` with `NoteForm`.
- Same four for companies; company page also lists its people.
- `src/components/timeline.tsx` (server) + `note-form.tsx` and `note-delete.tsx` (client, optimistic delete + Undo toast).
- `nav-links.tsx`: new group `crm` (People `UserRound`, Companies `Building2`) between Home and Settings.
- Messages: `people.*`, `companies.*`, `notes.*`, `nav.people`, `nav.companies`, `nav.groups.crm`, `errors.email_taken`,
  `errors.company_missing`, `errors.not_found` in pl and en.

## Tests

- Unit: `like.test.ts`, `crm-input.test.ts`.
- DB: `people.db.test.ts` (search by part of name/email/company, Polish case-insensitivity, wildcard literal, email
  uniqueness case-insensitive, company delete keeps people, person delete removes notes), `notes.db.test.ts`
  (delete + restore, check constraint).
- E2E: `people.spec.ts` (US1 + US3), `companies.spec.ts` (US2), `a11y.spec.ts` gains `/people`, `/companies`, a person
  and a company page; `protection.spec.ts` gains the new pages.

## Complexity tracking

None: no new dependency, service or abstraction.
