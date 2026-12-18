# Tasks: From a voice note to CRM changes

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

- [x] T001 Research: OpenRouter structured outputs request/response shape and errors for the default model; record in `specs/006-voice-to-crm/research.md` with sources.
- [x] T002 Schema: note extraction columns, `voice_proposal`, `voice_change`; migration; review SQL.
- [x] T003 `src/lib/ai/chat.ts` + unit tests (mocked fetch).
- [x] T004 `src/lib/extraction/schema.ts`, `prompt.ts`, `context.ts`, `normalise.ts` + unit/db tests.
- [x] T005 `src/lib/extraction/apply.ts` (confirm, undo, dismiss) + db tests.
- [x] T006 Worker `extract` queue; chained from transcription; re-run action.
- [x] T007 Fake provider chat endpoint with scripted answers.
- [x] T008 Proposals panel UI, actions, timeline "Changed by voice note" entries; messages pl/en.
- [x] T009 `voice-to-crm.spec.ts`; a11y additions.
- [x] T010 Phone and desktop check, light/dark; full checks and full e2e.
