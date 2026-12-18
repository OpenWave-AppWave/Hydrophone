# Feature Specification: Saved views on the People, Companies, Deals and Tasks lists

**Feature Branch**: `feature/009-saved-views` (stacked on `feature/007-custom-fields` and `feature/008-pipelines`)
**Created**: 2026-12-18
**Status**: Draft (provisional answers, owner to confirm)
**Input**: "Saved views on People, Companies, Deals list and Tasks: choose columns (built-in + custom fields from 007;
pipeline/stage from 008 for deals), filters per type, sort; personal or shared with the team; any member may edit/delete
a shared view, stamped 'updated by'; default view per entity; URL state `?view=<id>` with overrides; safe server-side
filter compiler."

## Context

Today each list has fixed columns and a fixed order (newest change first; tasks by due date). The only filters are a
text search (`?q=`) and a few hard-coded selects: deals by owner and stage (`?owner=me`, `?stage=`), tasks by assignee,
status and due window (`?assignee=anyone`, `?status=done`, `?due=overdue|today|week`). With custom fields (007) and
pipelines (008) a team needs to look at its records in its own ways ("My open deals in Partnerships above 10 000 zł",
"Companies in Kraków whose Industry is Logistics") and to keep those looks one click away.

## User Scenarios & Testing

### User Story 1 - Filter, sort and pick columns on a list (Priority: P1)

On People, Companies, Deals (list layout) and Tasks the member opens **Filters**, adds conditions on any built-in field
or active custom field of that record type, picks the operator that fits the field's type and a value, and the list
updates. They open **Columns** to show, hide and reorder columns (custom fields included), and click a column header
(or use the Sort control on phones) to sort by it. The state lives in the URL, so Back works and the link can be sent
to a colleague.

**Why this priority**: without the ad-hoc filter/sort/columns nothing can be saved; it is also useful on its own.

**Independent Test**: on `/companies`, add "City contains Krak" and "Industry (custom select) is Logistics", show the
Industry column, sort by Name ascending: only matching companies show, in that order, with the Industry column; reload
keeps it.

**Acceptance Scenarios**:

1. **Given** companies with a custom select "Industry", **When** the member adds the filter "Industry is any of
   Logistics, Retail", **Then** only companies with one of those options show and the count heading updates.
2. **Given** deals in two pipelines, **When** the member filters "Pipeline is Partnerships" and "Stage kind is open"
   and sorts by "Amount, highest first", **Then** only open Partnerships deals show, largest amount first, deals without
   an amount last.
3. **Given** tasks, **When** the member filters "Due is before today" and "Assignee is me", **Then** they see their
   overdue tasks (the same set the old `?due=overdue` gave).
4. **Given** a custom number field "Seats" on deals, **When** the filter is "Seats ≥ 10", **Then** deals with 10 or more
   seats show; deals without a value do not.
5. **Given** a filter value that is not valid for the type (text in a number field), **Then** the field shows an inline
   error and the list does not change.
6. **Given** the member hides the "Email" column on People and shows the custom field "LinkedIn", **Then** the table
   shows the name column first (always present), then the chosen columns in the chosen order.

### User Story 2 - Save a view, personal or shared (Priority: P1)

After setting filters, columns and sort the member clicks **Save as view**, names it, and chooses **Only me** or
**Whole team**. The view appears in the view picker of that list for them (personal) or for every member (shared).
Selecting it opens `?view=<id>` with its configuration.

**Why this priority**: saving is the point of the feature.

**Independent Test**: member A saves "Kraków logistics" as shared on Companies; member B opens `/companies`, picks it
from the view picker, sees the same filtered list and columns.

**Acceptance Scenarios**:

1. **Given** the member saved a personal view, **Then** other members do not see it in the picker, and opening its URL
   as another member shows the built-in view with the notice "This view does not exist or is not shared".
2. **Given** a shared view, **When** any member changes its filters and clicks **Save**, **Then** the view is updated
   for everyone and the picker shows "Updated by <name>, <date>" for it.
3. **Given** a view is open and the member changes a filter, **Then** the picker shows the view name with
   "Modified", and offers **Save** (overwrite), **Save as new** and **Reset**.
4. **Given** two members edit the same shared view, **When** the second saves with stale data, **Then** the save is
   refused with "Someone changed this view meanwhile; reload to see it" and nothing is overwritten.
5. **Given** a name already used by another shared view on the same list (or by one of the member's own personal views
   there), **Then** saving is refused with "A view with this name already exists".

### User Story 3 - Rename, share, unshare, delete (Priority: P2)

From the view picker the member can rename a view, switch a personal view to shared, switch their own shared view back
to personal, duplicate a view, and delete it. Any member may rename, edit or delete a shared view; only its owner may
make it personal again. Deleting asks for confirmation (naming it as shared when it is) and offers **Undo** in the toast.

**Acceptance Scenarios**:

1. **Given** member B deletes a shared view created by A, **Then** a confirmation names the view and says the whole team
   uses it; after confirming, the toast offers Undo; Undo restores it with the same id (links and defaults keep working).
2. **Given** member B is not the owner, **Then** "Make personal" is not offered on a shared view; **Duplicate** creates
   B's personal copy.
3. **Given** a personal view, **Then** only its owner sees its actions; a forged action call by another member returns
   `not_found`.

### User Story 4 - My default view per list (Priority: P2)

The member marks a view as **My default** for that list. Opening `/people` (no `?view=`) then shows that view. Without a
default, the built-in view shows (current behaviour). The built-in view is always reachable as "All people" /
"All companies" / "All deals" / "My open tasks" (`?view=all`).

**Acceptance Scenarios**:

1. **Given** the member set "Kraków logistics" as default on Companies, **When** they open `/companies`, **Then** that
   view is applied and selected in the picker.
2. **Given** the default view is deleted or made personal by its owner, **Then** the list falls back to the built-in
   view without an error.
3. **Given** member A's default, **Then** member B's `/companies` is unaffected.

### User Story 5 - Deals board follows the view's filters (Priority: P3)

On the Deals board the same view picker and Filters apply (the board's columns are the stages of the chosen pipeline,
so column and sort choices apply to the list layout only). A view saved from the list shows on the board with its
filters.

**Acceptance Scenarios**:

1. **Given** a view "Mine above 10k" (owner is me, amount ≥ 10 000 PLN), **When** the member switches to the board,
   **Then** only matching cards show and stage totals sum only those cards.
2. **Given** the member switches between board and list, **Then** `?view=` and the overrides are kept.

### Edge Cases

- A view references a custom field that was archived (007): the column is left out and the filter is skipped; the
  picker shows "1 condition uses a removed field" and Save drops it. Sorting by it falls back to the default order.
- A filter on a select option that was archived keeps working (values stay, 007) and shows the option as
  "<label> (archived)". A filter on an archived stage (008) matches nothing and shows "<stage> (archived stage)".
- A member filter ("Owner is Anna") whose member was deactivated keeps working and shows "Anna (deactivated)".
- A filter on a company or person that was deleted is skipped and shown as "removed record".
- "Owner/Assignee is me" stores the token `me`, resolved per viewer, so a shared "My open deals" view works for each
  member.
- Relative dates ("today", "today+7", "today-30") are stored as tokens and resolved against the current Warsaw day
  when the list loads (same rule as tasks today).
- Money filters compare within one currency (the filter carries it); deals in other currencies do not match.
- Empty values: "is empty" matches a missing custom key (007 never stores null), a null column and an empty text;
  "is not empty" the opposite. Checkbox: "is checked" = stored `true`; "is not checked" = key absent.
- Sorting by a field puts records without a value last in both directions; the record id breaks ties so pages are stable.
- A `?f=` or `?sort=` override that is malformed, too long or names an unknown field: the overrides are ignored, the
  view (or built-in view) shows, and a notice says "The link's filters could not be read".
- `?view=<id>` that is not a uuid, does not exist, belongs to another list or is someone else's personal view: built-in
  view plus the notice from US2-1; never a 404 page or 500.
- The old URLs `/deals?view=list`, `?owner=me`, `/tasks?assignee=anyone`, `?status=done`, `?due=…` still work: they
  are read as the equivalent filters (and `layout=list`), so bookmarks keep showing the same records. An old
  `?stage=lead` (not a uuid) is ignored; `?stage=<uuid>` / `?pipeline=<uuid>` on the list become filters (FR-013).
- A view filtering on two pipelines opened on the board shows the first pipeline by position (FR-013a); the list
  shows deals of both.
- Phones: the table scrolls sideways with the name column sticky; Filters, Columns and the view picker open as bottom
  sheets with 44 px targets.
- Many views: the picker lists personal views first, then shared, each alphabetically; it gets a search box over
  10 entries.
- The text search box (`?q=`) stays and combines with the view (AND); it is not stored in the view.

## Requirements

### Functional Requirements

- **FR-001**: People, Companies, Deals (list and board) and Tasks MUST show a view picker, a Filters control, and
  (lists) a Columns control and sortable column headers.
- **FR-002**: A view's configuration is `{ columns: string[], filters: {field, op, value}[], sort: {field, dir}[] }`.
  `field` is a built-in key of that list (see plan, field catalog) or `cf:<uuid>` of an active custom field (007) of
  the same record type. Filters combine with AND.
- **FR-003**: Operators per field type:
  - text, email, phone, url: `contains`, `not_contains`, `eq`, `empty`, `not_empty` (case-insensitive);
  - number, money: `eq`, `gte`, `lte`, `between`, `empty`, `not_empty` (money values carry a currency);
  - date and timestamp: `on`, `before`, `after`, `between`, `empty`, `not_empty`; values are ISO dates or relative
    tokens `today`, `today+N`, `today-N` (N ≤ 3650), resolved in Europe/Warsaw;
  - select and references (company, person, pipeline, stage, stage kind, task status): `any_of`, `none_of`, `empty`,
    `not_empty`;
  - multi_select: `any_of`, `all_of`, `none_of`, `empty`, `not_empty`;
  - member (owner, assignee): `any_of`, `none_of`, `empty`, `not_empty`; values are member ids or `me`;
  - checkbox: `checked`, `not_checked`.
- **FR-004**: Sort by up to 3 fields, each `asc` or `desc`; records without a value last; the record id breaks ties.
  Sortable: every built-in column except computed lists, and custom fields of type text, number, money (by amount),
  date, select (by option position), checkbox, url, email, phone. Multi-select is not sortable.
- **FR-005**: Columns: the record's name column is always first and cannot be hidden; up to 30 further columns in the
  chosen order. Custom field cells render per type (money formatted with its currency, dates in the member's locale,
  select labels, multi-select as badges, url/email/phone as links, checkbox as a check mark with a text label).
- **FR-006**: A member MAY save the current configuration as a named view (1–100 characters), personal or shared.
  Personal views are visible and changeable only by their owner. Shared views are visible to every member; any member
  MAY rename, change, duplicate or delete them; only the owner MAY make a shared view personal again.
- **FR-007**: Each view records who created it and, on every change, who changed it last and when ("Updated by").
- **FR-008**: Saving an existing view MUST refuse a stale write (the client sends the `updatedAt` it loaded; mismatch
  → `view_changed`).
- **FR-009**: View names are unique per list among shared views, and per member among that member's personal views
  (case-insensitive).
- **FR-010**: Each member MAY set one default view per list; `/people` etc. without `?view=` applies it when it still
  exists and is visible to them, else the built-in view. `?view=all` always shows the built-in view.
- **FR-011**: Built-in views (not stored, not editable): People and Companies: all, newest change first; Deals: all,
  newest change first (board: 008's default pipeline); Tasks: assignee is me, status open, by due date (today's
  behaviour).
- **FR-012**: URL state: `?view=<uuid|all>` selects the base view; overrides `?f=` (filters, base64url JSON),
  `?sort=<field>:<dir>[,…]`, `?cols=<field>[,…]`, plus the existing `?q=` and `?page=`; on Deals `?layout=board|list`
  (renamed from `?view=list`). An override replaces that part of the view; the picker then shows "Modified".
  Pager links and the board/list switch keep the view and overrides.
- **FR-013**: The old parameters (`/deals?view=list`, `owner=me`, `/tasks?assignee=anyone`, `status=done`,
  `due=overdue|today|week`) are translated into the equivalent `layout`/`f` by a redirect; `stage=<old stage key>` is
  dropped (stages become rows in 008 without a stable key). On the deals **list**, `?pipeline=<uuid>` and
  `?stage=<uuid>` (links from 008's pipeline pages and stage settings) become `pipelineId any_of [id]` /
  `stageId any_of [id]` filters; 009 owns all pipeline/stage list filtering (008 builds none).
- **FR-013a**: On the deals **board**, `?pipeline=<uuid>` stays a board parameter (kept in pager, layout switch and
  view links). The board shows: the `?pipeline=` pipeline when present and not archived; else the one pipeline the
  active view filters on (`pipelineId any_of` with exactly one id); else (several or none) the first pipeline by
  position. A stage filter for stages of another pipeline simply matches no cards.
- **FR-014**: Deleting a view asks for confirmation (AlertDialog; shared views say so) and the toast offers Undo
  (existing toast `undo`), which restores the view with the same id, configuration, sharing and the members' defaults
  that pointed to it.
- **FR-015**: Deals board: the active view's filters apply; columns and sort do not. Stage totals sum only the cards
  shown.
- **FR-016**: Strings pl/en (`views.*`, `errors.view_*`); all controls keyboard-operable and labelled; phone layout as in
  Edge Cases; WCAG 2.1 AA (axe in e2e).

### Security Requirements

Derived from the threats below (STRIDE per asset: list queries, saved view rows, URL overrides).

- **SR-001 (Injection)**: The filter/sort compiler MUST build SQL only from a server-side whitelist: a built-in key maps
  to a fixed Drizzle column/expression; a `cf:` key MUST parse as a uuid and exist among the active custom fields of
  the same record type, and its id is passed as a bound parameter (`custom -> ${id}`), never through `sql.raw` or
  string concatenation. Operators MUST be in the field type's allowed set; directions only `asc|desc`.
- **SR-002 (Input validation)**: Every configuration — from a Server Action, from a stored row on read, and from URL
  overrides — MUST pass the same zod schema: ≤ 20 filters, ≤ 3 sorts, ≤ 30 columns, no duplicates, text values
  ≤ 200 chars, id lists ≤ 50 uuids/member ids, numbers finite and within the field's bounds (amounts ≤
  `MAX_AMOUNT_MINOR`), dates ISO or relative tokens within range, `f` ≤ 4 KB before decoding. Values are then
  validated against the field type. Text matches go through `escapeLike`.
- **SR-003 (Authorization / IDOR)**: Every action and page calls `requireMember()`. Reading, applying, updating,
  sharing, unsharing, deleting or defaulting a view MUST check visibility in the same SQL statement
  (`shared or owner_id = me`); "make personal" MUST check `owner_id = me`. A view of another list type is
  `not_found`. A not-visible view behaves exactly like a missing one (no name, no config leaked).
- **SR-004 (Spoofing of authorship)**: `owner_id`, `created_by_id` and `updated_by_id` come from the session only;
  Undo restores the deleted row from a server-built snapshot whose authorship fields the client cannot change
  (signed with the existing secret helpers or re-read; see plan).
- **SR-005 (Information disclosure)**: List queries with view filters bind personal data; they MUST run inside
  `withoutQueryValues`. Errors from the compiler return codes, never SQL or values. Filter values in the URL are
  equivalent to today's `?q=` (same exposure in history and access logs); no new data is shown beyond what members
  already see.
- **SR-006 (Denial of service)**: Limits in SR-002 plus ≤ 50 personal views per member per list and ≤ 100 shared views
  per list; page size stays 50; the count query uses the same compiled `where`. Unknown/invalid configurations degrade
  to the built-in view instead of throwing.
- **SR-007 (Tampering with shared work)**: Shared-view edits are stamped with `updated_by_id`; stale writes are refused
  (FR-008); deletes are confirmed and undoable (FR-014).
- **SR-008 (XSS)**: View names, custom field labels and option labels render as text (React); url-type cells link
  only `http(s)` values (validated on write by 007) with `rel="noopener noreferrer"`.

### Abuse Cases

| # | Attacker / misuse | Attempt | Mitigation |
|---|---|---|---|
| A1 | Signed-in member | Crafts `?f=` with `field: "1=1); drop table person;--"` or `cf:` + SQL | SR-001: unknown key → override ignored; keys never reach SQL text |
| A2 | Signed-in member | Calls `updateView`/`deleteView` with another member's personal view id | SR-003: visibility in the `where`; returns `not_found` |
| A3 | Signed-in member | Opens `?view=<id>` of a colleague's personal view guessed from a shared screenshot | SR-003: same notice as a missing view, nothing leaked |
| A4 | Signed-in member | Saves a view with 10 000 filters or a 5 MB value to slow every teammate's list | SR-002/006 caps, DB check on config size |
| A5 | Signed-in member | Deletes or rewrites the team's shared views | SR-007: confirmation, Undo, "Updated by"; owner may restore from duplicates |
| A6 | Signed-in member | Forges `owner_id` in the Undo payload to plant a personal view on someone else | SR-004 |
| A7 | Signed-in member | Puts `<script>` or a `javascript:` URL in a view name or url custom field | SR-008 |
| A8 | Signed-out user | Opens `/deals?view=<id>` | Proxy + `requireMember()` redirect to sign-in (existing) |
| A9 | Signed-in member | Uses `between` with reversed bounds or `today+99999` | SR-002: zod refuses; override ignored with notice |
| A10 | Signed-in member | Sorts by a multi-select or archived field to trigger an error | Compiler refuses non-sortable or inactive fields → default order |

### Key Entities

- **Saved view**: list type (person, company, deal, task), name, owner (creator), shared flag, configuration, created
  and updated stamps with who.
- **Default view**: per member and list type, points to one saved view.

## Success Criteria

- **SC-001**: A member builds and saves a view with two filters, one extra column and a sort in under 60 seconds on a
  phone.
- **SC-002**: A shared view saved by one member is available to another member on their next page load, with the same
  records, columns and order.
- **SC-003**: Opening a list with a saved view of up to 20 filters over 10 000 records responds in under 500 ms on the
  production database (single team).
- **SC-004**: Every abuse case A1–A10 has a unit, db or e2e test showing it is refused or harmless.
- **SC-005**: Existing bookmarks with the old owner/assignee/status/due parameters show the same records as before.

## Assumptions (provisional)

- Filters combine with AND only; no OR groups in this version (people who need OR save two views).
- The text search stays separate from views and is not saved.
- Views do not store the deals layout (board/list); the member's last choice in the URL decides.
- No per-column widths, grouping, aggregation rows, bulk actions or CSV export in this version.
- No GIN index on `custom`: a single team's few thousand records scan in milliseconds (shortcut noted in the plan).
- Home agenda and the nav due-count pill keep their own fixed queries.
- Defaults adopted from the Open questions below (owner may overturn): the default view is per member; only the owner
  makes a shared view personal again (others duplicate); no audit trail beyond confirmation, Undo and "Updated by";
  no OR groups; old filter URLs keep working through the redirect; views do not store the deals layout; no seeded
  shared views.

## Open Questions (each with the recommended default, adopted in Assumptions above)

1. **Should the default view be per member or one team-wide default?** Recommended: per member (FR-010); a team-wide
   default would let one member change everyone's first screen.
2. **Who may make a shared view personal again?** Recommended: only its owner; everyone else can Duplicate (FR-006).
3. **Should deleting a shared view keep an audit trail beyond Undo?** Recommended: no; confirmation + 8 s Undo +
   "Updated by" are enough for a small, equal team.
4. **Should OR groups be supported?** Recommended: not now (Assumptions); the config shape can add a group level later
   without a migration.
5. **Do old filter URLs need to keep working?** Recommended: yes, a small redirect mapping (FR-013) — bookmarks of
   `/tasks?due=today` are likely.
6. **Should views store the deals layout (board/list)?** Recommended: no; layout stays a URL choice.
7. **Seed shared views (e.g. "My open deals", "Overdue tasks")?** Recommended: no; built-in views and US1 cover them,
   and seeds would be names in one language.
