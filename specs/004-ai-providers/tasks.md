# Tasks: Speech and AI provider settings

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

- [x] T001 Research current endpoints and defaults (OpenRouter key info, chat with JSON schema, audio transcriptions and speech; ElevenLabs read-only key check, speech-to-text, text-to-speech; Polish-capable defaults) and note them with sources in `specs/004-ai-providers/research.md`.
- [x] T002 Schema: setting names, event types, migration `ai_providers`; review SQL.
- [x] T003 `src/lib/ai/providers.ts` + unit tests.
- [x] T004 `src/lib/ai/settings.ts` + `ai-settings.db.test.ts`.
- [x] T005 `src/lib/ai/test.ts`, sample audio, long-action registry entries.
- [x] T006 Fake provider server + compose.dev.yaml wiring.
- [x] T007 Messages pl/en; Integrations section UI.
- [x] T008 `ai-providers.spec.ts`; a11y addition.
- [x] T009 Browser check 390/1440, light/dark; full checks.
