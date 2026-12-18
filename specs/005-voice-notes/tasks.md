# Tasks: Voice notes

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green.

- [x] T001 Schema changes on `note`, setting name `recording_retention`; migration; review SQL.
- [x] T002 [P] `src/lib/audio.ts` + tests.
- [x] T003 `src/lib/recordings.ts`, `src/lib/voice-notes.ts` + db tests; compose volume.
- [x] T004 `src/lib/ai/transcribe.ts` (both providers) + tests with mocked fetch; fake server STT endpoints.
- [x] T005 `src/lib/queue.ts`; worker queues `transcribe` and `recordings-cleanup`; re-queue on provider change.
- [x] T006 Upload and playback route handlers; proxy body size; protection tests.
- [x] T007 Recorder component, IndexedDB queue, badge, sign-out clearing.
- [x] T008 Timeline voice items, Voice inbox page with assign, retention setting on Integrations.
- [x] T009 Messages pl/en.
- [x] T010 `voice-notes.spec.ts` with fake media devices; a11y additions.
- [x] T011 Phone check (390 px, iOS-like viewport) and desktop, light/dark; full checks.
