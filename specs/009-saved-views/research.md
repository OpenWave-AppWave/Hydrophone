# Research: Saved views, filter compiler (2026-12-18)

Builds on the research brief for 007/008/009 (`agent://ResearchCustomData`, "Views" and "Safe filter compiler"
sections) and on what 007 and 008 decided (messages from their spec authors, 2026-12-18). Sources read the same day.

## Decisions taken from the brief

- One `saved_view` table with `entity`, `name`, `owner_id`, `shared`, `config jsonb`; config validated with zod on
  read and on write. No per-view rows for columns/filters (nothing queries them individually).
- URL: `?view=<id>` plus overrides (`?sort=`, `?f=` as base64url JSON, parsed with zod). Pages stay server components.
- No `nuqs` and no `@tanstack/react-table`: the pages render on the server from `searchParams`; `LiveFilterForm`
  (`src/components/live-filter-form.tsx:12`) already keeps filters in the URL with a pending state.
- Compiler: built-in keys through a whitelist map to Drizzle columns; custom field ids must be uuids that exist in the
  definitions, passed as bound parameters, never `sql.raw`; operators per type; caps on filter count and value length;
  `escapeLike` for text.
- Any member may edit a shared view, with an "updated by" stamp (matches "all members equal").

## Contracts from 007 and 008 (confirmed by their authors)

- 007: custom field key `cf:<uuid>` everywhere. An empty value is an **absent key** (never `null`); checkbox stored
  only as `true`; multi_select = JSON array of option ids; select = option id string; money `{minor, currency}`;
  number = JSON number; date `"YYYY-MM-DD"`. Archived fields/options keep values, hidden outside Settings.
  Definitions via `activeFields(entity)` in `src/lib/custom-fields.ts`. 007 adds no GIN index. Migration 0010 = 007.
- 008: `deal.stage` text disappears. Built-in deal keys: `pipelineId` (uuid), `stageId` (uuid; sort by
  `pipeline_stage.position` through a join), `stageKind` (`open|won|lost`, from the joined `pipeline_stage.kind`).
  A filter on a stage that later gets archived matches nothing (008 moves its deals) and must show as an archived
  stage, not fail.
- Conflict resolved here: `/deals` uses `?view=list` for the layout today (`src/app/(app)/deals/page.tsx:28,32,60`);
  009 renames it to `?layout=list` and reads the old value (told to 008, board pipeline param assumed `?pipeline=<id>`).

## PostgreSQL jsonb facts the compiler relies on

- `->` returns jsonb, `->>` text; `?` key exists; `@>` containment.
  Source: https://www.postgresql.org/docs/18/functions-json.html
- jsonb btree ordering: `Object > Array > Boolean > Number > String > Null`; numbers compare numerically, strings by
  the default collation. So `custom -> $id` sorts numbers correctly without casts and never errors on mixed types
  (values of another type sort as a block). Source: https://www.postgresql.org/docs/18/datatype-json.html
  (8.14.4 "jsonb Indexing", ordering paragraph).
  - Consequence: comparisons on numbers bind the value as jsonb (`custom -> $id >= to_jsonb($n::numeric)`), so no
    `::numeric` cast can fail on a bad stored value.
  - Dates are `YYYY-MM-DD` strings; fixed width makes collation-aware comparison safe, but the compiler compares
    `(custom ->> $id) collate "C"` against the bound ISO string to be independent of the database collation
    [INFERENCE from the collation rule above].
- GIN `jsonb_path_ops` indexes support only `@>`, `@?`, `@@` (not `?`, `?|`, `?&`); the default `jsonb_ops` supports
  all. Source: same page, 8.14.4. The compiler writes select/multi-select/checkbox matches as `@>` so a
  `jsonb_path_ops` index can be added later without changing it; no index now (single team, few thousand rows).
- "Empty" for a custom field = key absent (007), so `not (custom ? $id)`; `?` with a bound text parameter is fine
  with node-postgres because placeholders are `$n`, not `?` (`src/lib/db.ts:2` uses `drizzle-orm/node-postgres`).

## Drizzle and node-postgres

- `sql\`...${value}\`` binds `value` as a parameter; `sql.raw()` inserts text unescaped and must never see user input;
  `sql.identifier` quotes identifiers. Source: https://orm.drizzle.team/docs/sql
- node-postgres converts JS arrays to Postgres arrays when bound (`= any($1::uuid[])`).
  Source: https://node-postgres.com/features/queries#parameterized-query
- Existing house rule: Drizzle errors embed bound values; wrap list calls in `withoutQueryValues`
  (`src/lib/db.ts:13-21`, AGENTS.md "Security").

## Next.js / platform

- `page.tsx` receives `searchParams` as a Promise of `Record<string, string | string[] | undefined>`; repeated params
  arrive as arrays. Source: `node_modules/next/dist/docs/app/api-reference/file-conventions/page.md`; current handling
  `listParams` (`src/lib/crm-input.ts:115-119`) takes the first value.
- `redirect()` from `next/navigation` in a server component for the legacy-parameter mapping (same as
  `requireMember`, `src/lib/session.ts:15`).
- `Buffer.from(json).toString("base64url")` / `Buffer.from(s, "base64url")`: URL-safe without padding, no package.
  Source: https://nodejs.org/api/buffer.html#buffers-and-character-encodings
- URL length: HTTP recommends supporting at least 8000 octets in the request line
  (https://www.rfc-editor.org/rfc/rfc9110#section-4.1); a 4 KB cap for `f` leaves room for the rest of the URL.

## How other CRMs do it (product precedent)

- HubSpot: saved views are private by default and can be shared with a team or everyone; views store filters,
  columns and sort; a user can set a default view per object.
  https://knowledge.hubspot.com/records/create-and-manage-saved-views,
  https://knowledge.hubspot.com/records/collaborate-with-your-team-on-saved-views
- Pipedrive: quick filters (ad hoc) vs named filters that can be private or shared; columns can be saved with a
  filter. https://support.pipedrive.com/en/article/filtering
- Attio and Twenty store views as rows with filter/sort/field config per object (brief). Our single-team, all-equal
  model drops their per-role permissions: shared = editable by all.

## Code to reuse (file:line)

- `src/lib/like.ts:2` `escapeLike`; `src/lib/crm-input.ts:115-119` `listParams`; `:6` `MAX` limits.
- `src/lib/people.ts:17-43` `listPeople` (join company, count query with the same `where`); `PAGE_SIZE` at `:10`.
- `src/lib/companies.ts:15-29` `listCompanies` and the `peopleCount` subquery at `:12`.
- `src/lib/deals.ts:20-45` `columns`/`joined`, `:48-63` `listDeals`, `:69-75` `boardDeals` (008 changes the stage parts).
- `src/lib/tasks.ts:14-61` `columns`, `joined`, `order`, `dueWhere`, `listTasks`; `src/lib/warsaw.ts` `warsawToday`, `addDays`.
- `src/components/live-filter-form.tsx` (URL-driven form, `keep`), `src/components/list-search.tsx:24-48` `Pager`
  (takes `params`), `src/components/ui/{sheet,dropdown-menu,alert-dialog,table,badge}.tsx`, `native-select.tsx`,
  `field.tsx`, `toast.tsx:10-15` (`undo` option, 8 s per DESIGN.md §8).
- `src/lib/team.ts` `activeMembers` for member filters; `companyOptions` (`src/lib/companies.ts:47`),
  `personOptions` (`src/lib/people.ts:107`).
- DESIGN.md §8: selects stay native; Sheet/DropdownMenu/AlertDialog are the Float surfaces; data table pattern
  (dense panel, sticky header, 40 px rows, numbers right-aligned).

## Pitfalls

- Sort by joined text (company name, owner name) needs the join in both the row and count queries only when filtered
  on it; the compiler reports which joins it needs.
- `offset` pagination with a non-unique sort key must append `id` to stay stable (house pattern: `desc(x.id)`).
- `?view=list` collision on Deals (above).
- jsonb string comparison follows the database collation; use `collate "C"` for ISO date strings.
- A shared view can reference a member, company or stage that later disappears: render a placeholder, skip the
  filter (companies/people) or let it match nothing (stages), never throw.
