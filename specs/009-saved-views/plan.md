# Implementation Plan: Saved views

**Branch**: `feature/009-saved-views` (on top of 007 custom fields and 008 pipelines) | **Date**: 2026-12-18 |
**Spec**: `specs/009-saved-views/spec.md` | **Research**: `specs/009-saved-views/research.md`

## Summary

One `saved_view` table (config jsonb `{columns, filters, sort}`) plus a per-member default, one server-side field
catalog per list type (built-in whitelist + active custom fields from 007 + pipeline/stage from 008), and one
filter/sort compiler that turns a validated config into a Drizzle `where` and `orderBy` with every key and value bound.
The four list pages resolve `?view=` + overrides on the server, pass the compiled SQL to their existing list functions
and render the chosen columns through one table component. No new packages.

## Technical Context

- TypeScript, Next.js 16 App Router (server components + Server Actions), React 19, Drizzle 0.45 on node-postgres,
  PostgreSQL 18, zod 4, next-intl 4, shadcn/Radix components from DESIGN.md.
- Scale: one team, ≤ 20 members, ≤ 10 000 records per type. Target: list with 20 filters < 500 ms (SC-003).
- Constraints: no member data in the service worker (unchanged: lists are network-only pages); WCAG 2.1 AA; ≥ 44 px
  touch targets below `md`.

## Constitution Check

- I Smallest complete change: two tables, three lib modules, one table component, two sheets, one picker; no
  packages; existing list functions get `where`/`orderBy` instead of new list functions. ✅
- II Security: whitelist compiler with bound params, zod at every boundary (actions, stored rows, URL), visibility in
  SQL, `withoutQueryValues`, caps (spec SR-001…SR-008). Security gate applies (new query surface). ✅
- III Tested: unit (schemas, compiler SQL shape), db (every operator, visibility, races, undo), e2e
  `e2e/saved-views.spec.ts`; existing deals/tasks e2e updated for the new filter UI. ✅
- IV/V AI and voice: not touched. ✅
- VI Design system: only existing components (Sheet, DropdownMenu, AlertDialog, NativeSelect, Badge, Table, Field,
  toast with Undo). No new tokens. ✅

## Data model (migration `saved_views`, next number after 008's, expected `drizzle/0012_saved_views.sql`)

```
saved_view          id uuid pk default random
                    entity text not null check in ('person','company','deal','task')
                    name text not null check (char_length(name) between 1 and 100)
                    owner_id text not null fk user           -- creator; for personal views the only reader/writer
                    shared boolean not null default false
                    config jsonb not null check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384)
                    created_at timestamp not null default now()
                    updated_at timestamp not null default now()  -- also the optimistic-concurrency token (FR-008)
                    updated_by_id text fk user                -- "Updated by" (FR-007)
                    unique (id, entity)                        -- target of the default's composite FK
                    unique index (entity, lower(name)) where shared            -- FR-009
                    unique index (entity, owner_id, lower(name)) where not shared  -- FR-009
                    index (owner_id, entity)                   -- picker query
saved_view_default  user_id text fk user on delete cascade, entity text not null, view_id uuid not null,
                    primary key (user_id, entity),
                    foreign key (view_id, entity) references saved_view (id, entity) on delete cascade  -- FR-010
```

Why each piece (Ponytail traceability):

| Element | Requirement |
|---|---|
| `saved_view` row with jsonb `config` | FR-002, FR-006; config only read whole, so no child tables |
| `shared`, `owner_id` | FR-006, SR-003 |
| `updated_at` / `updated_by_id` | FR-007, FR-008, SR-007 |
| partial unique name indexes | FR-009 (the index decides, as `person_email_idx` does for emails) |
| `config` size check | SR-002/SR-006 (A4) at the database too |
| `saved_view_default` + composite FK | FR-010; a default can never point to a view of another list; delete cascades = fallback |
| No GIN index on `custom` | shortcut: sequential scan is fine for one team's ≤ 10k rows; add `jsonb_path_ops` GIN when lists pass ~50k rows (compiler already emits `@>`) |

Drizzle: `savedView`, `savedViewDefault` in `src/db/schema.ts` after `taskReminder`, `VIEW_ENTITIES` constant next to
`VOICE_RECORD_TYPES` (`src/db/schema.ts:284`), checks via the existing `inList` helper (`src/db/schema.ts:120`).
Generate with `pnpm db:generate`; review the SQL (partial indexes, composite FK).

## Field catalog (`src/lib/views/fields.ts`)

`fieldCatalog(entity, customFields)` returns `Map<key, Field>`; `Field = { key, type, label (message key or custom
label), filter?: (op, value, ctx) => SQL, sort?: SQL, column: true, options? }`. Built-in entries are a fixed object
per entity (the whitelist); custom entries are generated from `activeFields(entity)` (007, `src/lib/custom-fields.ts`)
with key `cf:<id>`. Types reuse 007's type names plus `member`, `ref`, `timestamp`, `enum`.

| List | Built-in keys (type) |
|---|---|
| person | `name` (text, always first; concat_ws first/last as `nameSql`, `src/lib/people.ts:14`), `email`, `phone`, `title` (text), `companyId` (ref company; column shows `company.name`, sort `lower(company.name)`), `createdAt`, `updatedAt` (timestamp) |
| company | `name` (text, always first), `website` (url), `phone`, `city` (text), `people` (number; `peopleCount` subquery, `src/lib/companies.ts:12`), `createdAt`, `updatedAt`. 013 (lands after 009) adds its registry entries (`nip`, `regon`, `krs`, `legalName`, `legalForm`, `pkd`, `registeredAddress`, `description`, `vatStatus`, `registryCheckedAt`) to this list itself |
| deal | `title` (text, always first), `amount` (money: `amount_minor` + `currency`), `pipelineId`, `stageId` (ref; sort by `pipeline_stage.position`), `stageKind` (enum open/won/lost), `ownerId` (member), `companyId`, `personId` (ref), `expectedClose` (date), `closedAt`, `createdAt`, `updatedAt` (timestamp), `lostReason` (text) — stage keys per 008 |
| task | `title` (text, always first), `dueDate` (date; sort `due_date, due_time` nulls last as `src/lib/tasks.ts:42`), `status` (enum open/done = `done_at is null`), `doneAt` (timestamp), `assigneeId` (member), `personId`, `companyId`, `dealId` (ref; one "Record" column as today via `taskRecord`), `createdAt` |

Extension point: the built-in whitelist is one plain `const BUILT_INS = { person: {…}, company: {…}, deal: {…}, task:
{…} } satisfies Record<ViewEntity, Record<string, BuiltIn>>` in `fields.ts`, each entry self-contained (`type`,
message key, column expression, optional `sort`); operators and value parsing come from `type`, so a later feature
(013) adds a company column to views by adding one entry per column and its message keys — no compiler, store or UI
change. The `satisfies` check plus `fields.test.ts` (every entry has a type and a message key in both locales) catch
an incomplete entry.

Timestamps filter on the Warsaw calendar day: `(col at time zone 'UTC' at time zone 'Europe/Warsaw')::date`
(columns are UTC `timestamp`), same day rule as `warsawToday` (`src/lib/warsaw.ts:5`).

## Config, overrides and resolution (`src/lib/views/config.ts`)

- `viewConfig` zod schema (shape only, SR-002 caps): `columns: string[] ≤ 30 unique`, `filters: {field, op, value}[]
  ≤ 20`, `sort: {field, dir: 'asc'|'desc'}[] ≤ 3 unique`, string values ≤ 200, arrays ≤ 50.
- `checkConfig(config, catalog, mode)`: per filter, the field must exist and allow `op`; the value is parsed by the
  type's value schema (number finite within ±1e15; money `{minor ≤ MAX_AMOUNT_MINOR, currency ∈ CURRENCIES}`
  (`src/lib/crm-constants.ts`); date `YYYY-MM-DD` or `today[+-]N` with N ≤ 3650; `between` ordered; ids uuid; member
  ids ≤ 100 chars or `me`; select ids must be options of that field, archived allowed). `mode: "strict"` (actions,
  URL) returns errors; `mode: "lenient"` (stored rows) drops invalid parts and returns `notices` (`removed_field`,
  `removed_record`) for the picker (spec Edge Cases).
- `parseOverrides(params)`: `f` (≤ 4096 chars, base64url → JSON → `viewConfig.shape.filters`), `sort`
  (`field:dir` list), `cols` (comma list), each independently; malformed → ignored + `link_unreadable` notice.
  `encodeFilters` is the inverse (used by the filter sheet and the legacy redirect).
- `legacyParams(entity, params, layout)`: `/deals?view=list` → `layout=list`; `owner=me` → `ownerId any_of [me]`;
  `stage=<old key>` (not a uuid) is dropped (008 stages have no stable key to map from; the list still opens);
  on the deals list `pipeline=<uuid>` → `pipelineId any_of [id]` and `stage=<uuid>` → `stageId any_of [id]` (009 owns
  pipeline/stage list filters; 008 builds none); on the board `pipeline` is left alone (board parameter);
  `/tasks?assignee=anyone` → drop the assignee filter,
  `status=done` → `status any_of [done]`, `due=overdue|today|week` → `dueDate before today | on today | between
  today..today+6`. Returns a redirect href or null (FR-013).
- `BUILT_IN[entity]`: the built-in config of FR-011 (today's columns, today's order; tasks: `assigneeId any_of [me]`,
  `status any_of [open]`, sort `dueDate asc`).

`src/lib/views/resolve.ts` — `resolveView(entity, params, userId)` used by every list page:
1. legacy redirect (above);
2. base = `?view=all` → built-in; `?view=<uuid>` → `getVisibleView` (else built-in + `view_not_found` notice);
   no `?view` → member's default if visible, else built-in;
3. effective = base config with overrides applied (`modified` = any override present and different);
4. `checkConfig(lenient)` against the catalog (loaded once: `activeFields(entity)` + 008 stages for deals);
5. returns `{ base, effective, modified, notices, catalog, query }` where `query` is the URL params to keep in pager,
   sort links and layout switch (`view`, `f`, `sort`, `cols`, `q`, `layout`, and the board's `pipeline`).

Board pipeline (spec FR-013a), `boardPipeline(params, effective, pipelines)` in `resolve.ts`: `?pipeline=` if it names
a non-archived pipeline; else the single id of a `pipelineId any_of` filter with exactly one id; else the first
pipeline by position (008's list of pipelines).

## Compiler (`src/lib/views/compile.ts`)

`compileView(catalog, config, { userId, today }) → { where: SQL | undefined, orderBy: SQL[] }`. Only this module turns
a config into SQL. Rules (SR-001):

- The key is looked up in the catalog; there is no other path from a key to SQL. Custom expressions:
  `sql\`${table.custom} -> ${id}\`` / `->>` with `id` bound (research: jsonb operators).
- text/url/email/phone: `contains` → `ilike(expr, escapeLike(v))` (`src/lib/like.ts:2`); `eq` → `lower(expr) =
  lower(v)`; `not_contains` → `coalesce(expr,'') not ilike …`.
- number: built-in `expr >= v`; custom `custom -> id >= to_jsonb(v::numeric)` (jsonb numeric order, no cast errors).
- money: built-in `currency = c and amount_minor >= m`; custom `custom -> id ->> 'currency' = c and custom -> id ->
  'minor' >= to_jsonb(m::numeric)`.
- date: relative tokens resolved with `addDays(today, n)` (`src/lib/warsaw.ts:9`); custom `(custom ->> id) collate "C"
  < v`; timestamps on the Warsaw day.
- select (custom): `any_of` → `or(custom @> jsonb_build_object(id, opt) …)`; multi_select `any_of` → `or(custom @>
  {id: [opt]} …)`, `all_of` → `custom @> {id: [opts]}`, `none_of` → `not (…any_of…)`; checkbox `checked` → `custom @>
  {id: true}`; ref/member/enum built-ins → `inArray(col, ids)` with `me` → `userId`.
- `empty`: custom `not (custom ? id)`; built-in `col is null` (text also `= ''`); `not_empty` the negation.
- Sort: catalog `sort` expression with `asc|desc nulls last`, then the list's id tiebreak (house pattern `desc(x.id)`).
  Non-sortable or unknown sort keys are dropped (lenient) → list default order.
- Output always wrapped by callers in `withoutQueryValues` (SR-005).

## Store (`src/lib/views/store.ts`) and actions

Data functions (every query carries `entity` and the visibility predicate `shared or owner_id = $user`, SR-003):
`listViews(entity, userId)` (picker: personal then shared, name, `updatedByName`, `isDefault`), `getVisibleView`,
`createView(userId, input)` (caps: ≤ 50 personal per member per list, ≤ 100 shared per list, counted in the
transaction), `updateView(userId, id, updatedAt, patch)` (`where … and updated_at = $token` → `view_changed`;
`shared → false` only with `owner_id = $user`), `deleteView(userId, id)` → returns an undo token,
`restoreView(userId, token)`, `setDefaultView(userId, entity, id | null)`, `defaultViewId(userId, entity)`.
Unique violations map to `view_name_taken` via `isUniqueViolation` (`src/lib/team.ts:36`).

Undo token (FR-014, SR-004): `encryptSecret(JSON.stringify({ row, defaults, exp: now + 60 s }), "saved_view:undo")`
(`src/lib/secrets.ts:29,38`); restore decrypts, checks `exp` and the actor (personal: must be the owner), inserts the
row with its original id, owner and stamps (`on conflict do nothing`) and the default rows whose members still exist.

Server Actions in `src/app/(app)/views/actions.ts` (no page in that folder; same pattern as
`src/app/(app)/voice/proposals-actions.ts`): `saveView`, `updateView`, `renameView`, `setViewShared`, `duplicateView`,
`deleteView`, `undoDeleteView`, `setDefaultView`. Each: `requireMember()`, zod input (`entity` enum, uuid ids, name
1–100 trimmed, config via `viewConfig` + `checkConfig(strict)`), returns `{ ok: true, id } | { ok: false, error }`
with codes `view_not_found`, `view_changed`, `view_name_taken`, `view_limit`, `view_invalid`; `revalidatePath` of the
list path. None waits on the network, so none goes into `LONG_ACTIONS`.

## List functions (changed signatures)

- `listPeople({ q, page, where, orderBy })` (`src/lib/people.ts:17-44`): `and(searchWhere, where)`; `orderBy ??
  [desc(updatedAt), desc(id)]`; select adds `custom` (007). Count query already joins `company`.
- `listCompanies` (`src/lib/companies.ts:15-29`): same; the `people` key uses `peopleCount`.
- `listDeals` (`src/lib/deals.ts:48-63`): `stage`/`ownerId` params (and any pipeline/stage params 008 adds) replaced by `where`/`orderBy`; the count query uses
  the same joins as `joined` (`:38-45`) because filters may name owner/stage/person; `boardDeals` (`:69-75`) takes
  `where` and keeps its open/recent rule (FR-015).
- `listTasks` (`src/lib/tasks.ts:51-61`): `assigneeId`/`done`/`due` replaced by `where`/`orderBy` (built-in view
  reproduces today's default); count uses `joined`'s joins. `dueWhere` (`:47-48`) and `DUE_WINDOWS` move into the
  legacy mapping; `myAgenda`/`dueCount` unchanged.
- Callers/tests to update: `src/lib/people.db.test.ts`, `tasks.db.test.ts`, deals/companies db tests if they call the
  list functions (grep `listPeople|listCompanies|listDeals|listTasks|boardDeals`).

## UI

- `src/components/views/view-bar.tsx` (client): view picker (DropdownMenu; on phones a Sheet `side="bottom"`) with
  groups "My views" / "Shared", "Updated by <name>, <date>", search over 10 entries; "Modified" badge with Save / Save
  as new / Reset; manage menu (Rename, Share with team / Make personal (owner only), Set as my default, Duplicate,
  Delete with AlertDialog); toasts with Undo (`useToast`, `src/components/toast.tsx`). Active filters as removable
  chips (Badge + button with `aria-label`).
- `src/components/views/filter-sheet.tsx` (client): Sheet with rows [field NativeSelect][operator NativeSelect][value
  input by type: Input/number/date, NativeSelect multiple → checkbox group for select/member/ref options, currency
  NativeSelect], Add condition, Apply → `router.replace` with `?f=` (`encodeFilters`), page reset. Inline field errors
  through `Field` (`src/components/field.tsx`).
- `src/components/views/columns-sheet.tsx` (client): checkbox list of catalog columns with Move up/Move down buttons
  (keyboard reorder, no drag library), Apply → `?cols=`. Phones: Sort NativeSelect + direction toggle in the same sheet.
- `src/components/views/view-table.tsx` (server): renders `Table` with the name column first (sticky on phones,
  `overflow-x-auto`), header sort links with `aria-sort`, built-in cells from a per-page `cells` map (the page keeps
  its avatar, StageBadge, TaskCheckbox, TaskDue, record link renderers), custom cells by type (`format.number` with
  currency, `format.dateTime` with `timeZone: "UTC"` for dates as `src/app/(app)/deals/page.tsx:179`, option labels,
  Badge for multi-select, `<a>` for url/email/phone with `rel="noopener noreferrer"`, check mark + sr text).
- Pages: `src/app/(app)/people/page.tsx`, `companies/page.tsx`, `deals/page.tsx`, `tasks/page.tsx` call
  `resolveView`, `compileView`, the list function, render `ViewBar` + `ListSearch` (`q` kept) + `ViewTable`; `Pager`
  gets `resolved.query` (`src/components/list-search.tsx:24`). Deals: `?layout=list` replaces `?view=list`
  (`deals/page.tsx:28-63`), the owner/stage selects (`:65-97`) and the tasks page selects (`tasks/page.tsx:43-80`) are
  replaced by the Filters sheet; empty-state "Clear filters" links go to `?view=all` or the base view without overrides.
- Messages: `views.*` (picker, sheets, operators per type, relative dates, notices, confirmations) and
  `errors.view_*` in `messages/pl.json` and `messages/en.json` (same keys).
- `AGENTS.md` Layout: one line for `src/lib/views` (compiler is the only path from a view key to SQL).

## Packages

None. zod, drizzle-orm, radix-ui (Sheet, DropdownMenu, AlertDialog), next-intl, Node `Buffer` base64url cover it
(research). Rejected: `nuqs`, `@tanstack/react-table`, a drag-and-drop library.

## Test plan

- Unit `src/lib/views/config.test.ts`: caps (21 filters, 4 sorts, 31 columns, 201-char value refused); per-type
  operator whitelist; `between` order; relative tokens (`today+3650` ok, `today+3651` refused); `?f=` base64url
  round trip, > 4096 chars and malformed JSON ignored with notice; legacy mapping for each old parameter (list
  `pipeline`/`stage` uuids → filters, board `pipeline` untouched, old stage key dropped); lenient mode drops archived
  fields with a notice; `boardPipeline` (param wins, single-pipeline filter, several/none → first, archived param
  ignored).
- Unit `src/lib/views/compile.test.ts`: compile with `PgDialect().sqlToQuery` and assert custom ids, values and
  `escapeLike` patterns are only in `params`, never in the SQL text (A1); unknown key → error in strict, dropped in
  lenient; non-sortable multi-select refused (A10); id tiebreak appended; `me` → session user.
- DB `src/lib/views/views.db.test.ts`: every operator per type against real rows (absent key = empty, checkbox
  absent = not checked, money currency mismatch, multi `all_of`, select archived option, timestamps on Warsaw day
  boundary, nulls last both directions); SQL-ish strings as values return rows only by literal match and never error
  (A1); visibility: other member's personal view in get/update/delete/default returns `not_found` (A2, A3); stale
  `updatedAt` → `view_changed`; name uniqueness both scopes; caps (A4); make-personal by non-owner refused; delete +
  restore keeps id and defaults; forged/expired undo token refused (A6); default falls back when view deleted.
- Existing tests updated: `src/lib/people.db.test.ts`, `tasks.db.test.ts` (new list signatures).
- E2E `e2e/saved-views.spec.ts` (spec US1–US5): companies with custom select + filter + column + sort, reload keeps it;
  save shared, second member sees it; personal view hidden and its URL shows the notice; Modified → Save, stale save
  from a second tab refused; rename, duplicate, delete with Undo; default view applied on `/companies` and fallback
  after delete; deals view with pipeline/stage filters on list and board with totals; board shows the view's single
  pipeline, the first pipeline for a two-pipeline view, and `?pipeline=` wins; legacy URLs (`/tasks?due=overdue`,
  `/deals?view=list&owner=me`, `/deals?layout=list&pipeline=<id>&stage=<id>`) redirect to equivalent filters;
  phone viewport: sheets usable,
  name column sticky.
- E2E updated: `e2e/deals.spec.ts:155-180` and `e2e/tasks.spec.ts:62-…` (filters through the sheet),
  `e2e/a11y.spec.ts:54` and `e2e/protection.spec.ts:5,58` (`/deals?layout=list`), a11y scan with the Filters and
  Columns sheets open.

## Complexity tracking

- Undo uses `encryptSecret` as a tamper-proof token instead of a soft-delete column plus a cleanup job: fewer moving
  parts, same guarantee (SR-004).
- Legacy URL mapping is kept (FR-013, Open question 5); it is one function with a unit test.
