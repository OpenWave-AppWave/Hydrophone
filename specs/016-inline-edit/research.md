# Research: inline editing of CRM fields (2026-12-20)

Sources:
- the codebase brief `Research016Inline` (2026-12-20), with every reference re-checked for this document;
- `../design-system/DESIGN.md` §5 (layout, widths), §7 (feedback rules, toasts), §8 (components), §10 (accessibility);
- the Next.js 16.5 docs in `node_modules/next/dist/docs`:
  - `app/api-reference/functions/refresh.md`;
  - `app/getting-started/mutating-data.md` (Server Functions are dispatched one at a time);
- inline edit patterns:
  - Atlassian's inline edit component: https://developer.atlassian.com/platform/forge/ui-kit/components/inline-edit/;
  - public accessibility notes on inline edit: focus restoration, IME composition, a named trigger
    (https://llamapress.ai/patterns/inline-editing; https://github.com/deangaddie/ReadToMe/issues/475).

Labels: **[repo]** is read in this repository at the cited line. **[doc]** is documented by the framework.
**[practice]** is common practice from the pattern sources above.

## Decision summary

| Question | Decision | Why |
|---|---|---|
| One action per record type, or one generic action | One `saveFieldAction` and one `undoFieldAction` with a server catalog of field units per record type | The contract asks for a single surface with a whitelist. Four near-identical actions would repeat the lock, compare, write and history steps. |
| How to write a field | Lock the row with `currentValues(tx, type, id, true)`, compare, merge `{...current.form, ...value}`, parse with the Edit page's schema, write through `updatePerson` / `updateCompany` / `updateDeal` / `updateTask` in the same transaction, then add `voice_change` rows | This is the assistant's `update_deal` path [repo `assistant/changes.ts:271-280`], so the link rules, the description sources rule and the stage rules are reused unchanged. A per-column `UPDATE` would bypass them. |
| Custom fields | Validate only the edited field (`checkCustom([field], raw, current.custom)`, which still checks the whole document against the 60 000-byte cap), then write one key with a new `saveCustomField` | `saveCustom` replaces every active key [repo `custom-fields.ts:238`]. Passing the merged set would work, but it re-validates every other value, so one legacy value would block an unrelated save. |
| Conflict detection | Per field unit: compare the stored canonical form strings with the loaded ones under the row lock (compare-and-set). Equal new value → no-op success. | Owner decision 3 says "that field". `updatedAt` is per record and would block saves after any change to another field. A version column per field would need a migration for every custom field. |
| Refresh after a save | `refresh()` from the action | Re-renders only the current route in the same round trip [doc `refresh.md`]. `saveTaskAction` and `setTaskDoneAction` already do this [repo `tasks/actions.ts:27,39`]. `revalidatePath("/(app)", "layout")` re-renders the layout for every field. |
| Server Action or route handler | Server Action | Sequential dispatch per tab [doc] keeps saves of one tab in order, which the "loaded value" chain relies on. A save is a short database transaction, so it is not a `LONG_ACTIONS` case. |
| History | `voice_change` rows with a new source `inline` (migration of the CHECK) | Owner decision 4. The timeline already renders this table [repo `timeline.tsx:88-130`], and record deletes already remove its rows [repo `people.ts:119`, `companies.ts:176`, `deals.ts:273`, `tasks.ts:188`]. |
| Undo | A sealed token (`encryptSecret`, AAD `inline:undo`, 15 s). Undo re-runs the same validated write with loaded = after and value = before, and deletes its own history rows | The deal move's sealed Undo [repo `deals/actions.ts:50-88`] and the assistant's single-use Undo [repo `assistant/confirm.ts:175-205`]. Going through the validated path keeps the deal person/company invariant. |
| Client control | One `InlineField` client component (detail and cell variants) with `useOptimistic` + `useTransition` + `useToast`; editors built from the existing `Input`, `Textarea`, `NativeSelect`, `RecordCombobox`, `Field` | `TaskCheckbox` and `useDealMove` use the same feedback pattern [repo `task-checkbox.tsx`, `deal-move.tsx:31-60`]. No new package. |
| Lists | `ViewTable` stays a server component. It wraps an editable cell's server-rendered content in `InlineField` (a client component with server children). | The display stays server-formatted (Intl, option labels, links), and only editable cells ship client code. |
| Task page | It becomes a read view with inline fields. The form moves to `/tasks/[id]/edit`. | Owner decisions 1 and 6: tasks get both paths like the other records [repo `tasks/[id]/page.tsx` is only the form today]. |
| Packages | None | React 19 (`useOptimistic`), zod, `node:crypto` through `secrets.ts`, the in-memory limiter, and the existing UI components cover everything. |

## What exists and is reused [repo]

- **Whole-form saves**:
  - `savePersonAction` `people/actions.ts:15`, `saveCompanyAction` `companies/actions.ts:29`, `saveDealAction`
    `deals/actions.ts:32`, `saveTaskAction` `tasks/actions.ts:17`;
  - schemas `personInput`, `companyInput`, `dealInput`, `taskInput` in `src/lib/crm-input.ts`;
  - writers `updatePerson` `people.ts:100`, `updateCompany` `companies.ts:96`, `updateDeal` `deals.ts:215`,
    `updateTask` `tasks.ts:134`.

  Every writer accepts a transaction (`conn`) and treats an omitted `custom` as "keep the stored values".
- **`updateCompany`** clears `descriptionSources` when the description changes, and clears the registry facts when the
  NIP changes (`keepUnless`, `companies.ts:103-106`). The inline path never passes `nip` (`companyInput.nip` is
  optional), so registry facts cannot move.
- **`updateDeal`**:
  - locks the stage (share) before the deal row, the order a stage deletion uses;
  - refuses `changed` if the stage moved since `loadedStageId`;
  - checks the links (`checkLinks` `deals.ts:169`: `person_missing`, `person_not_in_company`, `owner_inactive`; a
    deactivated owner may stay);
  - sets `lostReason` from the stage kind (`closing`).
- **`updateTask`** locks the row and refuses a new deactivated assignee (`assigneeProblem`).
- **`currentValues(conn, type, id, lock)`** (`extraction/context.ts:171`): the stored row (`raw`) and the Edit form's
  strings (`form`, custom values as `cf:<id>` through `customFormValues` with `.` decimals). It has no task branch:
  tasks use `taskRow`/`formOf` (`assistant/changes.ts:83-93`).
- **The assistant's stale check**: it compares `before` with `raw` under the lock and throws `ApplyFailed("stale")`
  (`changes.ts:271-280`). Its history insert is `history()` (`changes.ts:47`).
- **`voice_change`** (`schema.ts:446`):
  - `CHANGE_SOURCES = ["note", "assistant"]` (`:437`) with `voice_change_source_check` (`:465`; SQL in
    `drizzle/0017_voice_assistant.sql:36`);
  - `voice_change_assistant_check` requires null `conversation_id` and `confirmed_via` for non-assistant rows, which
    inline rows satisfy.
- **Timeline** (`components/timeline.tsx`):
  - it groups change rows by `noteId` + `createdAt` (one save = one transaction = one group);
  - `FIELD_LABELS` (`:19-23`) lacks the company description, the deal owner and lost reason, and all task fields;
  - links render as "{field} changed" without names (`voice.changes.linkChanged`).

  Tasks have no timeline.
- **Toasts**: `useToast` with `undo` gives 8 s (`toast.tsx:52`). The Undo patterns are in `task-checkbox.tsx` and
  `deal-move.tsx:41-61`.
- **Custom values on record pages**: `customDetails` shows only filled fields (`custom-values.tsx:43-60`). The list
  cell rendering is `view-table.tsx:71-127`. The cell wrapper `CELL = "block max-w-56 truncate"` is at `:16`.
- **Pickers**:
  - `RecordCombobox` (`record-combobox.tsx`): server search, several types as `type:id`, ARIA 1.2 combobox;
  - `searchDealPeopleAction` (`deals/actions.ts:25`) limits contacts to a company.
- **Rate limiter**: `allow(key, limit, windowMs)` (`rate-limit.ts:10`), in memory.
- **Sealing**: `encryptSecret(plaintext, aad)` / `decryptSecret` (`secrets.ts:32-41`).

## Conflict detection: options

| Option | Verdict |
|---|---|
| Record `updatedAt` stamp (the assistant's Undo) | Rejected for saves. It blocks a save after any other field changed, which is not the owner's rule. |
| Value compare-and-set per unit under the row lock (**chosen**) | Precise to the field. Works for every path, including the Edit page, which writes no history. It needs the loaded value in the request: a few hundred bytes, at most 8 000 characters per string. |
| Version column per field | Needs a schema change per custom field. Rejected. |
| A single `UPDATE … WHERE col = $loaded` | Cannot run the link rules, the custom merge or the history in one statement. Rejected. |

**Canonical form**: the strings `currentValues` produces (`.` decimal, option ids comma-joined, `HH:MM` times, `""` for
empty). The page renders them into the editor's loaded value. The editor shows the locale's decimal sign, and the
number and amount parsers accept both signs [repo `custom-fields.ts:115-130`, `money.ts`].

**Equal-value rule**: the new value is compared with the stored value after parsing, so `"acme.pl"` equals the stored
`"https://acme.pl"`. Equal means success with no write. This makes a retried or doubled request harmless, and a
colleague's identical change is no conflict.

**Lock order (deals)**: `updateDeal` share-locks the stage first, then the deal. If `currentValues(lock)` took the deal
lock first, the order would be inverted against a stage deletion (stage → deals), and a deadlock could follow. The
inline path for deals therefore:
1. reads the deal's `stageId` without a lock;
2. calls `lockStage` (share);
3. calls `currentValues(…, lock)`;
4. if `stageId` changed between steps 1 and 3, rolls back and reruns the transaction once; if it changed again,
   answers `stale`.

This is sharp edge SE-4 in plan.md. The assistant's `update_deal` has the same inverted order today; this feature does
not change it (noted for the security gate).

## Refresh and ordering

- Server Actions are awaited one at a time per tab [doc]. A member who tabs through five fields queues five saves,
  each a short transaction plus one `refresh()` render of the current route.
- With `revalidatePath("/(app)", "layout")` (the Edit page actions), every save would also invalidate the client cache
  of every route. `refresh()` does not, but other routes are dynamic and fetched again on navigation anyway (no
  `staleTimes` configured). A prefetched list then shows the new value on the next visit.
- Ordering matters for a chain of edits to the same field. The second edit's loaded value is the first edit's value,
  which is correct only if the first is processed first, and sequential dispatch guarantees that.

## Inline edit UX [practice]

- The trigger is a button named with the field and its current value. A separate edit button is used when the value is
  a link, so a tap never both navigates and edits.
- Enter saves, Escape cancels, and blur saves (owner decision 2).
- Ignore Enter and Escape while an IME composition is active (`event.isComposing`). Polish diacritics on some mobile
  keyboards compose.
- **Focus survives the save**: after Enter or Escape, focus returns to the trigger. When the save re-renders the row,
  the client component must keep its identity (a stable key per record and unit). When a refresh removes the row
  (filtered out), focus moves to the list's count heading, which is announced.
- After an outside click, focus is not pulled back; the member's click wins.
- The error is attached with `aria-describedby` and announced with `role="alert"`, once.
- DESIGN.md has no inline edit pattern. Its save-bar rule ("Unsaved edits: one sticky save bar") targets multi-field
  forms. Inline fields never hold unsaved state beyond the open editor, so the pattern is added to DESIGN.md as an
  explicit exception (FR-032).

## Packages and skills

- **Packages**: none. Considered:
  - react-hook-form: not needed for single inputs;
  - a headless "editable" component: none is in the toolkit, and DESIGN.md requires the house components and native
    selects;
  - TanStack Table: not needed, because `ViewTable` exists.
- **Skills**:
  - during implementation: `impeccable` or `web-design-guidelines`, and `accessibility-review`, for the UI review;
  - for the security gate: `differential-review`, `semgrep` and `security-review`;
  - `sharp-edges` was run on the new action surface (plan.md "Sharp edges").

## Alternatives considered

| Alternative | Why not |
|---|---|
| An "edit mode" toggle on the record page with a save bar | Contradicts owner decision 2 (save at once). It is the Edit page by another name. |
| Popover editors (Float) for list cells | More code (positioning, focus return, scroll), and DESIGN.md's No-Nesting Rule is fine either way. In-place editors in the cell fit, because the table already scrolls inside its panel. Revisit only if T029 or T031 shows cramped cells at 390 px. |
| Reverse history rows on Undo (extraction's way) | They add noise for an 8-second mistake. 014's precedent deletes them, and the owner asked for "Undo", not "a counter-change". |
| Recording Edit page saves in history too | Not asked (decision 4 says inline). Kept out of scope (spec A19). |
| Auto-retry on network failure | It could save a value the member already corrected. The editor reopens with the value instead. |
| A websocket or polling to push colleagues' changes live | Not asked. The conflict rule makes stale pages safe. |

## Risks

1. **Lost updates on the Edit page remain** (A19): the Edit page still overwrites without a field check. Inline saves
   are protected, and Edit page saves are not.
2. **Lock-order deadlock** on deals: mitigated by the stage-first order (SE-4). The assistant path keeps its current
   order.
3. **Refresh cost on large lists**: each save re-runs the list query (≤ 50 rows per page). This is acceptable. T032
   measures SC-006.
4. **Legacy values** that fail today's schema block inline saves of other built-in fields on that record
   (`record_invalid`, with a link to the Edit page). This is expected to be rare.
5. **Polish strings are longer** in edit button labels and conflict messages, so they are checked at 320 px (T031).

## Measurements (T032, 2026-12-20, local compose stack, production build)

50 sequential inline saves of a person's job title through the UI (Playwright, 1440 px):

| Measure | p50 | p95 | Target |
|---|---|---|---|
| Enter → saved value and toast (the field's `aria-busy` cleared) | 116 ms | 220 ms | SC-001: ≤ 1 s |
| `saveFieldAction` POST on localhost (server work + the `refresh()` render) | 67 ms | 87 ms | SC-006: ≤ 300 ms |

The server time is read from the browser's request timing, an upper bound of the action's own time (no temporary log
in the image).
