# Implementation Plan: Custom fields

**Branch**: `feature/007-custom-fields` (on `main`) | **Spec**: `specs/007-custom-fields/spec.md` |
**Research**: `specs/007-custom-fields/research.md`

## Summary

One definitions table (`custom_field`) and one `custom jsonb` column on person, company, deal and task, keyed by
field id. One server module (`src/lib/custom-fields.ts`) owns definitions, the runtime zod schema, the save merge and
archive/restore/purge. Forms render a shared `<CustomFields>` block; detail pages a shared `<CustomValues>` list.
Extraction (006) gains per-call schema properties for AI-fillable fields. Settings gets `/settings` + `/settings/fields`.
No new packages.

## Constitution Check

| Principle | How |
|---|---|
| I Smallest complete change | one table + one column per entity; no EAV, no runtime DDL, no drag-and-drop package; lists/filters left to 009 |
| II Security | SR-001…009: runtime zod from definitions, bound params only, URL/email rules reused, caps + DB checks, `withoutQueryValues` |
| III Tested | unit (schema builder, value formatting), db (save merge, archive/restore/purge, caps, extraction apply/undo), e2e `custom-fields.spec.ts` |
| IV Member confirms AI | custom values only inside 006 proposals; Confirm writes, `voice_change` records `cf:<id>` |
| V Voice data | only labels/hints/option labels go to the model, never stored values (SR-008) |
| VI Design system | existing `Field`, `NativeSelect`, `Button`, `AlertDialog`, `SectionTabs`, `PageHeader`, `EmptyState`, `glass-dense` |

## Data (migration `0010_custom_fields`, `pnpm db:generate`)

```
custom_field   id uuid pk default random
               entity text not null check in ('person','company','deal','task')                     FR-001
               label text not null check (char_length between 1 and 100)                            FR-001
               type text not null check in ('text','number','money','date','select','multi_select',
                                            'url','email','phone','checkbox')                       FR-002
               options jsonb not null default '[]' check (jsonb_typeof(options) = 'array')          FR-001/004
                 check (type in ('select','multi_select') or options = '[]'::jsonb)
               position int not null                                                                FR-003
               ai_fill boolean not null default false                                               FR-011
               ai_hint text null check (char_length <= 300)                                         FR-011
               archived_at timestamp null                                                           FR-009
               created_by_id text fk user set null, updated_by_id text fk user set null             SR-006
               created_at, updated_at timestamp not null default now()
               unique index custom_field_label_idx on (entity, lower(label)) where archived_at is null   US1-4
               index custom_field_entity_idx on (entity, position)                                  forms/settings order

person, company, deal, task
               + custom jsonb not null default '{}'                                                 FR-005
               + check <t>_custom_check: jsonb_typeof(custom) = 'object' and octet_length(custom::text) <= 65536   SR-004
```

- Options: `[{ "id": uuid, "label": string ≤100, "archived": boolean }]`, array order = display order. Validated by
  zod on every write (the DB only checks it is an array).
- No index on `custom` in 007 (no filtering here); 009 adds a GIN `jsonb_path_ops` if its compiler needs it.
- `voice_change.field` is free text already: `cf:<uuid>` needs no migration.
- Constants `CUSTOM_ENTITIES`, `CUSTOM_TYPES` in `src/lib/crm-constants.ts` (next to `DEAL_STAGES`), used by the
  schema CHECKs via `inList` (`src/db/schema.ts:120`) and by zod.
- Ordering with 008: 007 lands first and takes `0010`; 008's pipeline migration follows as `0011`.

## Module: `src/lib/custom-fields.ts` (new, server only)

Every export is tied to a requirement; nothing else.

| Export | Does | Req |
|---|---|---|
| `type CustomField`, `type CustomValues = Record<string, unknown>` | row shape; values keyed by field id | FR-005 |
| `listFields(entity, { archived })` | active (position order) or archived fields, archived with `count(*) filter (where custom ? id)` per field | FR-003, US3-1 |
| `activeFields(entity)` | cached per request (`react` `cache`) for forms, pages, actions, extraction | FR-006 |
| `fieldInput` / `fieldUpdate` (zod) | create: entity, label, type, options, aiFill, aiHint; update: label, options, aiFill, aiHint — **no `type`, no `entity`** | FR-002, A4 |
| `createField(actorId, input)` | locks the entity's rows (`select … for update`), checks caps (50 active, 15 ai_fill), appends at `max(position)+1`, maps `label_taken` from the unique index | FR-004, FR-011 |
| `updateField(id, actorId, input)` | label/options/ai_fill/hint; options merge keeps existing ids, new options get `crypto.randomUUID()`; an option missing from input is an error (archive instead) | FR-003, US1-2 |
| `moveField(id, dir, actorId)` | swaps `position` with the neighbour in one transaction | US1-3 |
| `archiveField` / `restoreField` | sets/clears `archived_at`; restore checks label collision and the 50 cap, turns `ai_fill` off when 15 reached (spec OQ4), position = end | FR-009 |
| `setOptionArchived(fieldId, optionId, archived)` | flips the flag | FR-009 |
| `purgeField(id, actorId)` | only when archived: one transaction: `update <entity> set custom = custom - $id where custom ? $id`, `delete from voice_change where field = 'cf:' \|\| $id`, delete definition; `console.info` one line with id, entity, actor, count | FR-010, SR-006, OQ1 |
| `purgeOption(fieldId, optionId, actorId)` | only when archived: select → `custom - $f` where value = option; multi → `jsonb_set(custom, array[$f], jsonb_path_query_array(...))` with bound vars, key removed when the array is empty; option removed from `options` | US3-5 |
| `customSchema(fields)` | runtime `z.object` with keys `cf:<id>` from active fields; per type: text `optional(2000)`, url = `website` rule, email = `email` rule, phone `optional(MAX.phone)`, number `z.string()` → finite number ≤ 15 significant digits, money (`cf:<id>` amount via `parseAmount` + `cf:<id>:currency` via `z.enum(CURRENCIES)`), date `z.iso.date`, select = one of the field's **active** option ids or the record's current (possibly archived) one, multi = comma list of option ids (≤100), checkbox `"on"`/`"true"` → `true`; empty → `undefined` (key absent) | FR-005/006, SR-001/003 |
| `parseCustom(fields, form, current?)` | reads `FormData` (`getAll` for multi select, joined), runs `customSchema`, returns `{ ok, values }` or `{ errors }` keyed `cf:<id>` | FR-006 |
| `customFormValues(fields, custom)` | stored → form strings (inverse of the above), for forms, 006 `currentValues` and Undo | US2, FR-013 |
| `saveCustom(conn, table, id, fields, values)` | `update … set custom = (custom - $activeIds::text[]) \|\| $values::jsonb` — keeps archived values | FR-007, A8 |

The existing `crm-input.ts` rules (`email`, `website`, `optional`) are exported (today module-private) and reused, not
copied (`src/lib/crm-input.ts:9-33`).

## Record writes (files to touch)

- `src/lib/people.ts:77-95`, `src/lib/companies.ts:51-62`, `src/lib/deals.ts:150-186`, `src/lib/tasks.ts:107-136`:
  `create*`/`update*` take an optional `custom?: CustomValues` and, inside their existing transaction, call
  `saveCustom` after the row write (create: insert with `custom: values` directly). Existing callers without
  `custom` keep working (no write of `custom`).
- Actions `src/app/(app)/{people,companies,deals,tasks}/actions.ts` (`parseForm` at :17/:17/:23/:19): after
  `parseForm`, `parseCustom(await activeFields(entity), form)`; errors merged into `errors` (keys `cf:<id>`); wrapped in
  `withoutQueryValues` as today.

## UI

- **Nav & Settings shell**: `src/components/nav-links.tsx:24-30` Settings group gets `{ href: "/settings", key:
  "settings", icon: SlidersHorizontal }` (lucide, installed). New `src/app/(app)/settings/layout.tsx` (`PageHeader` +
  `SectionTabs` from `src/components/section-tabs.tsx` with Fields; 008 adds Pipelines) and
  `src/app/(app)/settings/page.tsx` → `redirect("/settings/fields")` (no empty index page; 008 adds its tab only).
- **`src/app/(app)/settings/fields/page.tsx`** (server): `requireMember()`, `?entity=` (zod enum, default `person`),
  entity tabs as links (`SectionTabs` pattern), active list on `glass-dense` (label, type badge, AI badge, Move up /
  Move down / Edit / Archive buttons, 44 px below `md`), `EmptyState` when none, "Archived" section with count,
  Restore, Delete permanently.
- **`fields/field-dialog.tsx`** (client, `Sheet` from `src/components/ui/sheet.tsx`): label, type (`NativeSelect`,
  disabled with help text when editing), options editor for selects (add, rename, move up/down, archive/restore,
  delete permanently for archived), AI-fill checkbox with counter "n/15" and hint input.
- **`fields/purge-dialog.tsx`**: `AlertDialog` (pattern of `src/components/delete-record.tsx`) with count and a typed
  label that must match before the destructive button enables.
- **`fields/actions.ts`**: `createFieldAction`, `updateFieldAction`, `moveFieldAction`, `archiveFieldAction`,
  `restoreFieldAction`, `purgeFieldAction`, `setOptionArchivedAction`, `purgeOptionAction`: each `requireMember()`,
  zod at the boundary, `{ ok } | { ok: false, error }`, `revalidatePath("/(app)", "layout")`.
- **`src/components/custom-fields.tsx`** (client): renders the controls for `fields` + initial form strings + errors:
  text/url/email/phone → `Field` with `type`, `maxLength`, `inputMode`; number → `Field inputMode="decimal"`; money →
  `Field` + currency `NativeSelect` (as `deal-form.tsx`); date → `Field type="date"`; select → `NativeSelect` with an
  empty option and the current archived option marked "(archived)"; multi → `fieldset` of checkboxes; checkbox →
  checkbox. Used in `src/app/(app)/people/person-form.tsx`, `companies/company-form.tsx`, `deals/deal-form.tsx`,
  `src/components/task-form.tsx`, each passing `fields` from its page (`new`/`edit` pages and `tasks/page.tsx`,
  `tasks/[id]/page.tsx`). Forms' error focus already uses `document.getElementById(<prefix>-<key>)`; ids are
  `cf-<id>`.
- **`src/components/custom-values.ts`** (server helper): `customDetails(fields, custom, t, format)` returns
  `[label, ReactNode][]` appended to the existing `details` arrays in `people/[id]/page.tsx:34`,
  `companies/[id]/page.tsx:35`, `deals/[id]/page.tsx:36` (links for url/email/phone as the built-ins; money/number via
  `format.number`; date `format.dateTime` medium; select labels; checkbox "Yes").
- **Timeline** `src/components/timeline.tsx:19-23,57-62`: labels for `cf:` keys from all definitions of the record's
  entity (archived included; missing → `fields.deleted`), values through the same formatter.
- **Messages** `messages/{pl,en}.json`: `nav.settings`, `settings.*` (title, tabs), `fields.*` (types, actions,
  dialogs, counters, errors `label_taken`, `too_many_fields`, `too_many_ai_fields`, `field_archived`,
  `invalid_number`, `not_archived`, `option_label_taken`, `purge_confirm_mismatch`), reused `errors.*` codes.

## Extraction (006)

- `src/lib/extraction/schema.ts:26-54`: `answerSchema` becomes `answerSchema(ai: AiFields)` where `AiFields` =
  per entity the AI-fillable active fields with aliases `F1…`; kinds whose entity has fields get
  `custom: z.strictObject({ F1: <type schema>.nullable().describe(label + hint), … })`: text-like and number/date as
  strings, money `{ amount: string, currency: enum }`, select `z.enum(activeOptionLabels)`, multi
  `z.array(z.enum(labels))`, checkbox `z.boolean()`. Without fields the schema is exactly today's (no `custom`).
  `FIELDS` (`:58-67`) stays for built-ins; `fieldsOf(kind, ai)` appends `cf:<id>` (and `cf:<id>:currency`).
- `src/lib/extraction/prompt.ts:32`: one added rule line: "custom: fill a property only when the transcript says it;
  otherwise null"; labels/hints pass `plain` (SR-007).
- `src/lib/extraction/run.ts`: loads `aiFields()` once per job and passes it to schema, prompt and `normalise`.
- `src/lib/extraction/normalise.ts:114-122`: custom properties mapped alias → `cf:<id>`, labels → option ids
  (case-insensitive, active), then validated field by field with `customSchema(fields).shape[key]`; invalid →
  `dropped`. Updates compare with `currentValues().form` (extended below), unchanged values removed
  (`:133-143`).
- `src/lib/extraction/context.ts:163-197` `currentValues`: selects `custom` and adds
  `customFormValues(fields, custom)` to `form`; `raw.custom` kept for `diff`.
- `src/lib/extraction/apply.ts:176-265`: before writing, split `values` into built-ins and `cf:` keys; custom keys
  re-validated with `customSchema(await activeFields(entity))` (a field archived since → item error
  `field_archived`), then passed as `custom` to the data functions. `diff` (`:268-272`) expands `custom` into one
  `voice_change` row per changed key `cf:<id>` instead of one row for the column. Undo restores each `cf:` key from
  `before` (absent → key removed) with the same `saveCustom` call.
- `src/components/proposals/proposal-row.tsx:73`: fields list from `fieldsOf`; `cf:` fields render with
  `<CustomFields>` controls and their labels from the definitions passed by the panel.
- `e2e/fake-ai/server.mjs:34-60`: new scripted phrase "branży produkcyjnej" → `create_company` Acme with `custom`
  filled for the first property whose description starts with "Branża" (`Produkcja`), and a bogus option label for a
  second property to exercise dropping.

## Packages

None (research.md "Packages").

## Test plan

- Unit `src/lib/custom-fields.test.ts`: `customSchema` per type (valid, empty → absent, invalid codes; URL
  `javascript:` refused; money limits and currency; number 15 digits; select archived current value accepted, other
  archived refused; multi > 100 refused; unknown `cf:` keys ignored); `customFormValues` round trip.
- DB `src/lib/custom-fields.db.test.ts`: create caps (50, 15), label uniqueness incl. case and restore collision,
  type/entity immutable (update ignores them), rename keeps values (SC-002), save merge keeps archived values
  (FR-007), archive/restore round trip (SC-003), purge field (values + `voice_change` rows gone), purge option
  (select cleared, multi pruned), purge refused when active, `custom` size CHECK.
- DB additions in `src/lib/extraction/extraction.db.test.ts`: proposal with custom values not written before
  Confirm (SC-005); confirm writes `voice_change` `cf:<id>`; field archived before confirm → item error; Undo
  restores the previous value and removes a newly set key.
- Unit additions in `src/lib/extraction/normalise.test.ts`: alias → id, label → option id, invalid label dropped,
  no `custom` property when no AI fields (schema identical to today's).
- E2E `e2e/custom-fields.spec.ts`: settings CRUD + reorder; fill on company/person/deal/task forms and see on
  detail pages; invalid URL error; archive hides and keeps value, restore brings it back; purge with typed label;
  voice note proposes an AI-fillable value (fake AI) and Confirm writes it; axe on `/settings/fields` and a form with
  every type (`wcagViolations`, light and dark).
- Smoke: `/settings/fields` renders for a member.

## Complexity tracking

None: no deviation from the constitution.
