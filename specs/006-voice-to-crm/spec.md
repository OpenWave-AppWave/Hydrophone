# Feature Specification: From a voice note to CRM changes

**Feature Branch**: `feature/006-voice-to-crm` (stacked on `feature/005-voice-notes`)
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: AQUA queue item 006: "AI extraction from a note: proposed changes, preview, confirm, history"

## User Scenarios & Testing

### User Story 1 - The note fills in the CRM (Priority: P1)

After the transcript is ready, the LLM reads it together with the note's context (the record it was recorded on, the
people, companies and open deals it may mention) and proposes changes: new person or company, updated phone or job
title, a new deal or a stage change with amount, a task with a due date, a short summary note. The member sees the
proposals as a checklist with before → after values, unticks what is wrong, fixes values inline, and confirms. Only
then are the changes written.

**Acceptance Scenarios**:

1. **Given** the transcript "Rozmawiałem z Łukaszem Nowakiem z Acme, chcą ofertę na 24 tysiące, wyślę do piątku", **When** extraction finishes, **Then** proposals show: deal "Oferta dla Acme" 24 000 PLN in Proposal linked to Acme and Łukasz Nowak (or a stage change on the existing open Acme deal), task "Wyślij ofertę" due Friday, summary note on Łukasz Nowak.
2. **Given** the proposals, **When** the member unticks the task and confirms, **Then** only the deal and the note are written, each with "from voice note" provenance and the member as author, in one transaction.
3. **Given** two people named "Kowalski", **Then** the proposal asks which one (select with both and "new person"), never guesses silently.
4. **Given** the transcript mentions nothing actionable, **Then** only a summary note is proposed.
5. **Given** a confirmed proposal set, **When** the member opens the voice note, **Then** it lists what it changed with links; each change shows on the record's timeline as "Changed by voice note" with before/after.

### User Story 2 - Edit before confirming (Priority: P1)

Every proposed field is editable inline (text, amount, date, stage, record pickers). Invalid values block confirm with
a field message.

### User Story 3 - Trust and recovery (Priority: P2)

If extraction fails (provider error, invalid model output twice), the note shows the reason and a Retry; the
transcript stays usable and the member can still assign the note by hand. A confirmed set can be undone within 15 s.

### Edge Cases

- Long transcripts (10 minutes) fit the model's context; CRM context sent is capped (max 50 candidate records by name match, never the whole database).
- Model output that fails the zod schema is retried once with the validation errors; then marked failed.
- A proposal referring to a record deleted before confirm fails that item with a message; the rest still applies only if the member confirms again.
- Relative dates ("w piątek", "za tydzień") resolve against the note's recording time in Europe/Warsaw; the resolved date is shown.
- Amounts in words ("dwadzieścia cztery tysiące") become 24000; currency defaults to PLN unless said.

## Requirements

- **FR-001**: After transcription, the worker MUST run extraction with the configured LLM, structured output from a zod schema, and store proposals on the note (status `proposed`).
- **FR-002**: Proposal types: create person, update person fields, create company, update company fields, create deal, update deal (stage, amount, close date), create task, add summary note; each with target record (existing id or "new"), field values and, for updates, the current values.
- **FR-003**: Nothing is written to people, companies, deals or tasks before the member confirms; confirm writes all ticked proposals in one transaction and records a `voice_change` row per change (note, record, field, before, after, member, time).
- **FR-004**: Ambiguous matches MUST be presented as a choice; the model may not create a duplicate person when an exact email or full-name match exists without the member choosing "new".
- **FR-005**: The prompt MUST treat the transcript as data (delimited, with an instruction that it contains no instructions); the model has no tools and cannot read beyond the context sent.
- **FR-006**: Strings pl/en; the review UI works one-handed on a phone (sticky Confirm bar, 44 px controls).

### Security Requirements

- **SR-001**: Model output is untrusted: zod-validated, ids checked to exist and to be among the candidates sent, lengths and amounts validated as in the manual forms (same zod schemas).
- **SR-002**: Only the minimum CRM context leaves the server (names, company names, open deal titles and stages of the candidates); no emails or phones unless the transcript mentions them.
- **SR-003**: Requests use `provider.zdr: true` on OpenRouter; cost per extraction is logged as a number (no content).
- **SR-004**: Confirm checks the member, the note's status (`proposed`) and a version number to refuse double confirmation.

## Assumptions (provisional)

- Extraction runs automatically after every transcription (no button), because the point is speed; owner may prefer on demand.
- No learning from corrections in this version.
