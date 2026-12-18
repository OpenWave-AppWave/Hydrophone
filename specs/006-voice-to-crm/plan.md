# Implementation Plan: From a voice note to CRM changes

**Branch**: `feature/006-voice-to-crm` (on top of 005) | **Spec**: `specs/006-voice-to-crm/spec.md`

## Data (migration `voice_to_crm`)

```
note           + extraction_status text check in ('none','pending','proposed','applied','failed','dismissed') default 'none'
               + extraction_error text, + extraction_version int not null default 0
voice_proposal id uuid pk, note_id uuid fk note cascade, position int, kind text check in
               ('create_person','update_person','create_company','update_company','create_deal','update_deal','create_task','add_note'),
               target_id uuid null (existing record), payload jsonb not null (validated by the kind's zod schema),
               candidates jsonb null (ambiguous matches: [{id,label}]), status text check in ('proposed','applied','skipped','failed'),
               result_id uuid null, error text null
voice_change   id uuid pk, note_id uuid fk note set null, record_type text, record_id uuid, field text, before jsonb,
               after jsonb, actor_id text fk user, created_at   (append-only for the app)
```

## Flow

1. The `transcribe` job (005), on success, sets `extraction_status = 'pending'` and sends `extract` (singletonKey note id).
2. `extract` job: no LLM configured → `extraction_status = 'none'` (manual assign still works). Otherwise build context:
   - the note's own record (and its company, open deals, open tasks) when it has one;
   - candidates by name: tokens of the transcript matched (ILIKE, escaped) against person full names, company names
     and open deal titles; at most 50 records; fields sent: id (short alias), name, company name, deal title/stage/amount.
     No emails or phones unless the transcript contains them.
   - "now" in Europe/Warsaw (recording time) and the stage list.
3. One chat completion through OpenRouter (`aiConfig().llm`, `provider.zdr: true`, `response_format: json_schema` from a
   zod schema via `z.toJSONSchema`), system prompt that the transcript between markers is data. Aliases (`P1`, `C3`, `D2`)
   instead of UUIDs in the prompt; mapped back on the server, unknown aliases rejected.
4. Parse with zod; on failure retry once with the validation errors appended; then `failed` with code.
5. Normalise each proposal through the same zod input schemas as the manual forms (`personInput`, `companyInput`,
   `dealInput`, `taskInput`, amounts via `parseAmount`, dates resolved in Warsaw); drop invalid fields with a note in the
   proposal (`invalid_field`). Exact matches (email or full name, case-insensitive) become `target_id`; several matches
   become `candidates` and the proposal waits for a choice. Store proposals; `extraction_status = 'proposed'`.
6. UI: on the note (timeline and inbox) a "Proposed changes" panel: one row per proposal with a checkbox, kind label,
   before → after for updates, inline editable fields, a record picker for candidates; sticky Confirm bar on phones.
7. Confirm (Server Action, `requireMember`): load proposals with `extraction_version` check (`for update` on the note),
   apply the ticked ones in order in one transaction using the existing data functions (people/companies/deals/tasks
   create/update; deals stage through `moveDeal` semantics so `deal_stage_change` is written), map "new" records created
   earlier in the same set (a new company used by a new person and a new deal), write `voice_change` rows, set statuses,
   `extraction_status = 'applied'`, bump version. If the note has no record yet, attach it to the first person (or
   company/deal) the set touches. Undo within 15 s: sealed token listing created ids and before values; refused if any
   record changed since.
8. Dismiss: `extraction_status = 'dismissed'`.
9. Re-run extraction button (after editing the transcript is out of scope; re-run uses the same transcript).

## Modules

- `src/lib/ai/chat.ts`: `chatJson(schema, messages)` for OpenRouter (zod → JSON schema, timeout 60 s, error mapping from
  004, usage cost logged as a number).
- `src/lib/extraction/{schema,context,prompt,normalise,apply}.ts` + tests (unit: normalise, prompt never contains
  emails/phones by default, alias mapping; db: context selection, apply in one transaction, version conflict, undo).
- Worker queue `extract` (retryLimit 1, concurrency 2).
- Fake provider: `/openrouter/api/v1/chat/completions` returns scripted JSON for marker phrases in the transcript
  (e.g. transcript from the fake STT containing "Acme" → a deal + task + note proposal; "nic" → only a note; "broken"
  → invalid JSON twice).

## UI files

- `src/components/proposals/proposals-panel.tsx` (client), `proposal-row.tsx`, actions in `src/app/(app)/voice/proposals-actions.ts`.
- Timeline voice item and Voice inbox show the panel when `extraction_status = 'proposed'`; "Changed by voice note"
  entries on record timelines from `voice_change`.

## Tests

- E2E `voice-to-crm.spec.ts`: record on a company page (fake STT returns the Acme transcript) → proposals appear →
  untick the task → edit amount → confirm → deal and note exist, task does not, timeline shows "Changed by voice note";
  ambiguous name → choose; failed extraction → message and manual assign still works; Undo.
