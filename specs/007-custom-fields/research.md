# Research: Custom fields (2026-12-18)

Based on the research brief of `ResearchCustomData` (2026-12-18), the 006 research on structured outputs
(`specs/006-voice-to-crm/research.md`) and the current code. Sources were read on the dates given; recheck exact names
before relying on them.

## Decision 1: one `jsonb` column per record + a definitions table

- **Chosen**: `custom_field` table (definitions) and `custom jsonb not null default '{}'` on `person`, `company`,
  `deal`, `task`, keyed by field id.
- **Why**: one read per record, no joins, drizzle-kit snapshots stay authoritative (no runtime DDL), renames touch
  only the definition. Volume is one small team, so per-key access without indexes is fine; 009 decides any index for
  filtering.
- **Rejected**:
  - Real columns created at runtime (Twenty's custom objects run their own metadata migrations):
    https://docs.twenty.com/developers/contribute/capabilities/backend-development/custom-objects — would drift from
    `drizzle/meta` snapshots and needs DDL rights at runtime.
  - EAV / value rows (Attio models attributes with typed values and archived options):
    https://docs.attio.com/rest-api/attribute-types/attribute-types-select — many joins per list for no gain at our
    scale.
- **Prior art for keying by opaque id**: Pipedrive names custom fields by hash keys, independent of the label
  (Fields API v2): https://developers.pipedrive.com/changelog/post/introducing-new-fields-api-v2

## Decision 2: value encoding

| Type | Stored as | Note |
|---|---|---|
| text, url, email, phone | JSON string | URL via the `website` rule in `src/lib/crm-input.ts` (http/https only) |
| number | JSON number | finite, ≤ 15 significant digits (IEEE double is exact to 15) |
| money | `{ "minor": int, "currency": "PLN" }` | same as `deal.amount_minor` + `currency` (`src/lib/money.ts`, `CURRENCIES`) |
| date | `"YYYY-MM-DD"` | `z.iso.date()` as `taskInput.dueDate` |
| select | option id (string) | label lives in the definition |
| multi_select | array of option ids | |
| checkbox | `true` | absent = unchecked |

- jsonb compares numbers numerically and strings by collation; ISO dates as strings therefore sort by date. Object >
  Array > Boolean > Number > String > Null in the btree ordering: https://www.postgresql.org/docs/18/datatype-json.html
  ("jsonb Indexing" section, ordering rules). Relevant for 009 sorting, recorded here because the encoding is chosen
  here.
- Removing keys in bulk: `custom - 'id'` (text) and `custom - '{a,b}'::text[]` (text array) delete keys; `||`
  concatenates objects with the right side winning: https://www.postgresql.org/docs/18/functions-json.html
  (Table "Additional jsonb Operators"). Saving a form is therefore `custom = (custom - $activeIds) || $newValues`,
  which keeps archived fields' values (FR-007) without reading them in the app.
- Removing an option id from a multi select inside SQL: `jsonb_path_query_array(custom -> $f, '$[*] ? (@ != $o)',
  jsonb_build_object('o', $opt))` with bound vars: https://www.postgresql.org/docs/18/functions-json.html#FUNCTIONS-SQLJSON-PATH
  — avoids string-built paths (SR-002).
- Size cap: `octet_length(custom::text) <= 65536` in a CHECK; `jsonb_typeof(custom) = 'object'` keeps arrays/scalars
  out (brief, "Pitfalls").

## Decision 3: archive, restore, purge

- Archive sets `archived_at` (field) or `archived: true` (option); values untouched. Restore clears it. Purge is
  separate and only for archived ones.
- Prior art: Attio archives select options instead of deleting them, so existing values keep resolving (link above);
  HubSpot restores deleted properties for a limited time [INFERENCE from HubSpot knowledge base, not re-read today:
  https://knowledge.hubspot.com/properties/restore-deleted-properties]. Our owner decision is stronger: archive keeps
  values indefinitely, purge is explicit.

## Decision 4: type is immutable

- Converting stored values between types (select id → number) is lossy and needs per-pair rules; the owner decided
  the type never changes. Enforced by the update schema not having `type` or `entity` (brief, "Type changes break
  stored values").

## Decision 5: validation from definitions at runtime

- zod ^4.6.7 (installed) builds object schemas at runtime; one `z.object` built from the active definitions validates
  `cf:<id>` keys next to `personInput` etc. No package needed.
- Form names: `cf:<uuid>` (same key 009 uses in view configs and 006 in `voice_change.field`). `FormData.getAll` for
  multi select checkboxes; joined as a comma list before parsing so all form values stay `Record<string, string>`,
  the shape `parseForm` and the 006 proposal payload already use (`src/lib/crm-input.ts:105-113`,
  `src/lib/extraction/schema.ts:81`). Option ids are uuids, so they never contain commas.

## Decision 6: extraction with AI-fillable fields

- OpenRouter strict JSON schema: every property in `required`, optional values `nullable`, no `const`, no length
  limits (006 research, https://openrouter.ai/docs/guides/features/structured-outputs). A per-call
  `z.strictObject` of nullable properties, built from the AI-fillable fields, fits this.
- Gemini supports `enum`, nested objects and arrays in structured output:
  https://ai.google.dev/gemini-api/docs/structured-output — select options are sent as an `enum` of their labels;
  the server maps labels back to option ids (case-insensitive, active options only).
- Properties are named by short aliases (`F1`…`Fn`) with the label and hint as `description`, like record aliases in
  006 (ids never in the prompt; labels may contain characters a schema key should not).
- Cap 15 AI-fillable fields per record type: 7 proposal kinds × 15 nullable properties keeps the schema small enough
  for strict mode [INFERENCE: no documented hard limit was found for the default model; the cap is the owner's
  decision and keeps prompt cost flat].
- Labels and hints are member input that reach the prompt (prompt-steering risk); impact is bounded because the
  model only proposes and every value is validated (brief, "Pitfalls").

## Packages

None. zod (`z.toJSONSchema`, runtime objects), drizzle-orm (jsonb, CHECK, partial unique index) and the existing UI
components (`NativeSelect`, `Field`, `AlertDialog`, `SectionTabs`) cover the feature. Drag-and-drop reordering
(`@dnd-kit`) is skipped: Move up/down buttons are accessible and enough for ≤ 50 fields.

## Code facts used by the plan

- `src/db/schema.ts:84-96` company, `:99-119` person, `:123-150` deal, `:225-250` task, `:120` `inList`,
  `:284-308` `voice_change` (`field text` already free-form, so `cf:<id>` needs no migration).
- `src/lib/crm-input.ts:25-33` `website` rule, `:16-22` `email`, `:62-67` `dealInput.amount` via `parseAmount`,
  `:105-113` `parseForm`.
- `src/lib/extraction/schema.ts:26-54` `answerSchema` (static today), `:58-67` `FIELDS`, `:81` `Payload`.
- `src/lib/extraction/normalise.ts:17` `SCHEMA_OF`, `:114-122` per-field validation through the form schemas (drop
  invalid), `:133-143` before/after for updates.
- `src/lib/extraction/context.ts:163-197` `currentValues` (raw + form), used by apply and Undo.
- `src/lib/extraction/apply.ts:176-265` `applyOne`, `:268-272` `diff` writes one `voice_change` per changed column.
- `src/components/timeline.tsx:19-23` `FIELD_LABELS`, `:57-62` value formatting.
- `src/components/nav-links.tsx:24-30` Settings group (`/integrations`, `/team`); no `/settings` route yet. Agreed
  with 008: `/settings` index + `/settings/fields` (007) and `/settings/pipelines` (008), whoever lands first creates
  the index; 007 lands first.
- `e2e/fake-ai/server.mjs:34-60` scripted extraction by transcript phrase.
