# Tasks: Sales conversation insights

**Input**: `specs/012-sales-insights/` (spec.md, plan.md, research.md)
**Tests**: requested (constitution III). Each user-facing behaviour has a test task. The e2e spec is
`e2e/sales-insights.spec.ts`.

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green. Tasks that touch the schema, `src/lib/insights`,
`apply.ts` or `voice-notes.ts` also run `pnpm test:db`. `[P]` marks tasks that can run in parallel (different files,
no dependency on an unfinished task).

## Phase 1: Setup

- [x] T001 Re-check research facts before coding:
  - ElevenLabs `diarize`, `timestamps_granularity=word`, `words[].speaker_id` and the limits;
  - pg-boss `stately` and `schedule`;
  - `fs.openAsBlob`.

  Note any change in `specs/012-sales-insights/research.md`.
- [x] T002 Schema in `src/db/schema.ts`:
  - kind `analysis`;
  - `insight`, `notice_version`, `diarization`;
  - the checks `note_body_check`, `note_parent_check`, `note_recording_check` and `note_insight_check`;
  - the indexes `note_analysis_deal_idx` and `note_analysis_person_idx`.

  Then `pnpm db:generate --name sales_insights`, review the SQL, and add a DB test for the checks (an analysis on a
  company is refused; `insight` on a typed note is refused) in `src/lib/insights/insights.db.test.ts`.

## Phase 2: Foundational

- [x] T003 [P] `src/lib/insights/schema.ts`: the answer schema (strict, nullable), `Insight`, `Diarization`, the
  constants. Test in `src/lib/insights/schema.test.ts`: no emotion, sentiment, member or score keys (SC-007); the
  stored shape parses.
- [x] T004 [P] Export `plain` and `dateContext` from `src/lib/extraction/prompt.ts` (no behaviour change; the existing
  extraction tests stay green). Add `Payload.why` and `Payload.cites` in `src/lib/extraction/schema.ts`.
- [x] T005 Widen the kind check to `voice` and `analysis` in `src/lib/extraction/apply.ts:57,355`. Extend
  `src/lib/extraction/extraction.db.test.ts`: Confirm, Undo and Dismiss on an analysis note create and remove tasks
  linked to the deal.
- [x] T006 [P] `src/lib/queue.ts`: `INSIGHT_QUEUE` and `CONVERSATION_QUEUE` with their options, `queueAnalysis`,
  `queueConversation`.

## Phase 3: User Story 1 - A deal brief I can check (P1) 🎯 MVP

- [x] T007 [US1] `src/lib/insights/ground.ts` (`ground`). Tests in `src/lib/insights/ground.test.ts`:
  - cite mapping, including turn ranges;
  - drop and count items without valid cites;
  - an uncited signal becomes unknown;
  - due dates;
  - limits.
- [x] T008 [US1] `src/lib/insights/sources.ts` `gatherSources` (FR-002: eligible kinds, deal/person scope, budget,
  chronological aliases, turn rendering with labels, facts without emails, phones or member names). Tests: pure
  parts in `src/lib/insights/sources.test.ts`, scope queries in `src/lib/insights/insights.db.test.ts`.
- [x] T009 [US1] `src/lib/insights/prompt.ts` `insightMessages`. Test in `src/lib/insights/prompt.test.ts`:
  - content cannot close `</notes>`;
  - no author names, emails or phones;
  - the calendar is present.
- [x] T010 [US1] `src/lib/insights/run.ts`: `requestAnalysis` and `analyse` (claim, chatJson, ground, store with
  version check, failure keeps the previous output, retry once on passing errors, cost log). DB tests:
  - stale version;
  - deleted deal;
  - concurrent requests make one note;
  - failure keeps the insight.
- [x] T011 [US1] Worker: the `insight` queue in `src/worker/index.ts` (localConcurrency 2, logs the outcome and cost
  only).
- [x] T012 [US1] `src/app/(app)/insights/actions.ts` `analyseAction`: `requireMember`, rate limit 10 per hour,
  subject validation, `errors.*` codes.
- [x] T013 [US1] `src/lib/insights/read.ts` and the UI: `src/components/insights/insights-section.tsx` and
  `citation-chip.tsx`, mounted on `src/app/(app)/deals/[id]/page.tsx:93`.
  - Badges per DESIGN.md.
  - Status lines (FR-007).
  - Note anchors in `src/components/timeline.tsx`.
  - `listNotes` excludes analyses and `deleteNote` refuses them (`src/lib/notes.ts`); 011's
    `src/lib/live/queries.ts` excludes `kind = 'analysis'` from its note queries too, with a test that an analysis
    note never appears in live context.
  - Messages `insights.*` in `messages/pl.json` and `messages/en.json`.
- [x] T014 [US1] Fake LLM analysis answers in `e2e/fake-ai/server.mjs` (detects `<notes>`; budget, March,
  competition, injection and upstream phrases; always one `N99` claim). Add the `insights` project in
  `e2e/playwright.config.ts` in the chain `voice-crm → live-voice → insights → research` (`dependencies:
  ["live-voice"]`). The spec never deletes provider keys or other instance-wide settings (no `afterAll` cleanup of
  them); it upserts what it needs.
- [x] T015 [US1] E2E `e2e/sales-insights.spec.ts`, scenario "deal brief":
  - signals and citations;
  - N99 left out with its count;
  - the chip passage and link;
  - Analyse disabled without an LLM key.

## Phase 4: User Story 2 - Next steps become tasks (P1)

- [x] T016 [US2] Next-step proposals in `run.ts` (payload with `link`, `why`, `cites`). `ProposalRow` shows why and
  chips (`src/components/proposals/proposal-row.tsx`). "Added as task" links in the Insights section.
- [x] T017 [US2] E2E in `e2e/sales-insights.spec.ts`, scenario "next steps":
  - untick, edit a date, confirm → two tasks; Undo;
  - an existing open task is not proposed again;
  - a changed analysis refuses Confirm.

## Phase 5: User Story 3 - Record or upload a conversation (P1)

- [x] T018 [P] [US3] `src/lib/audio.ts` recording limits (100 MB, 2 h, 500 MB per member per day, 200 MB free floor);
  `src/lib/recordings.ts` `receiveAudio` (streamed with a byte cap, temp file), `adoptAudio` and `freeBytes`
  (`fs.promises.statfs`). Tests in `src/lib/audio.test.ts` and a recordings unit test: over the cap → temp removed.
- [x] T019 [US3] `createVoiceNote` accepts `notice` and a temp-file audio (`src/lib/voice-notes.ts`). Route
  `src/app/api/recordings/route.ts`; matcher exemption in `src/proxy.ts:68`. Test in
  `src/app/api/recordings/route.test.ts`: 400 `notice_required`, 411, 413 (header and stream), 415, 429 hourly,
  507 `storage_full` below 200 MB free, 429 `recording_quota` over 500 MB today (yesterday's files not counted),
  both before the body is read; duplicate `clientId` without reading the body; unknown parent → 404 with the file
  removed. `uploadNow` treats 429 and 507 as "later".
- [x] T020 [P] [US3] `src/lib/ai/transcribe.ts`: `diarize` option, `Blob` input, words schema, `turnsFrom`, 20-minute
  timeout. Tests in `src/lib/ai/transcribe.test.ts`: the fields sent, the forbidden fields never sent, merging.
- [x] T021 [US3] Conversation branch of `transcribeVoiceNote`: transcribe only when the transcription function is
  ElevenLabs with a connected key (never a saved key on its own); otherwise `waiting_provider` with
  `needs_elevenlabs` and a message linking to Integrations; `openAsBlob`; turns stored; `extraction_status = 'none'`.
  Per-queue resume and the `transcribe-conversation` worker (concurrency 1) in `src/worker/index.ts`. DB tests in
  `src/lib/voice-notes.db.test.ts`: turns stored; waiting with an ElevenLabs key saved but the function on
  OpenRouter; transcribed after switching; retention keeps the turns.
- [x] T022 [US3] Client UI:
  - `src/components/recorder/notice-dialog.tsx` (versioned text, script with retention days, tick gate);
  - `conversation-recorder.tsx` (10-second pieces to the IndexedDB `pieces` store, wake lock, 1 h 50 min warning,
    2 h stop, crash recovery);
  - `upload-recording.tsx` (type and 100 MB check with an M4A/MP3 hint, `<audio>` duration up to 2 h, XHR progress,
    `storage_full` and `recording_quota` messages);
  - `queue.ts` (DB version 2, raw upload for conversation items, pieces cleared with the queue);
  - entry points on the deal and person pages;
  - messages `recordings.*`, `errors.notice_required`, `errors.recording_too_large`, `errors.storage_full`,
    `errors.recording_quota`, `voice.errors.needs_elevenlabs`.
- [x] T023 [US3] `VoiceNote` shows recordings (badge, turns with times, "Show full transcript", "Play from here") in
  `src/components/voice-note.tsx`.
- [x] T024 [US3] Fake STT in `e2e/fake-ai/server.mjs`: a `diarize` multipart field and a `meeting` model → words with
  two `speaker_id`s.
- [x] T025 [US3] E2E in `e2e/sales-insights.spec.ts`, scenarios "record a conversation" (the notice gate, recording,
  two speakers) and "upload a recording" (generated WAV accepted, fake WAV refused).

## Phase 6: User Story 4 - Say who is who (P2)

- [x] T026 [US4] `saveSpeakerLabelsAction` in `src/app/(app)/insights/actions.ts` (speaker ids from turns, offered
  persons only, `jsonb_set`, `queueAnalysis`). `src/components/insights/speaker-labels.tsx`. DB tests for the
  validation in `src/lib/voice-notes.db.test.ts`.
- [x] T027 [US4] E2E in `e2e/sales-insights.spec.ts`: label two speakers → the transcript shows the labels → the
  analysis cites a turn (`N<k>:<i>`) and "Play from here" seeks.

## Phase 7: User Story 5 - Insights keep themselves current (P2)

- [x] T028 [US5] `dueAnalyses` in `src/lib/insights/sources.ts`:
  - open deals (`pipeline_stage.kind = 'open'`, 008);
  - quiet period, 7-day window, uncovered sources;
  - at most 20;
  - stale `pending`;
  - no LLM key → none.

  Schedule `insights-sweep` every minute in `src/worker/index.ts`. DB tests for every condition in
  `src/lib/insights/insights.db.test.ts`.
- [x] T029 [US5] E2E in `e2e/sales-insights.spec.ts`, scenario "automatic": a back-dated note is analysed without a
  click; a won deal is not.

## Phase 8: User Story 7 - Removing a source removes what it said (P2)

- [x] T030 [US7] `forgetSource` in `src/lib/insights/sources.ts`, called from `deleteNote` (`src/lib/notes.ts`) and
  `deleteVoiceNote` (`src/lib/voice-notes.ts`). The delete actions call `queueAnalysis`. DB tests: insight and
  proposed proposals cleared, applied tasks kept, other records untouched.
- [x] T031 [US7] E2E in `e2e/sales-insights.spec.ts`, scenarios "failure" (upstream → Retry, previous output kept)
  and "purge" (deleting the cited note clears and re-runs).

## Phase 9: User Story 6 - A brief on a person (P3)

- [x] T032 [US6] Person scope in `gatherSources` and next-step links `person:<id>`; mount `InsightsSection` on
  `src/app/(app)/people/[id]/page.tsx:90` (no automatic runs). DB test for the scope. E2E: Analyse on a person cites
  a note from their deal.

## Phase 10: Security and polish

- [x] T033 E2E injection scenario in `e2e/sales-insights.spec.ts`: the request log shows the note inside `<notes>`
  with brackets stripped; the malicious step is only a proposal; no task before Confirm.
- [x] T034 [P] Accessibility: axe on the insights section, the notice dialog and the labels in `e2e/a11y.spec.ts`;
  keyboard paths for the chips, the labels and the recorder; screen-reader announcements for the recorder state and
  "Analysing…".
- [x] T035 [P] Docs:
  - `AGENTS.md` Layout line for `src/lib/insights`;
  - the Integrations page note that recordings are transcribed only when the transcription function is ElevenLabs;
  - the notice text reviewed in pl and en (keys identical).
- [x] T036 Security gate: differential review of the diff, Semgrep, security review against SR-001…SR-013 and
  AC-1…AC-11, `pnpm audit` (no new dependency expected). Close every high or critical finding.
- [ ] T037 Phone (iOS Safari, Android Chrome) and desktop check in light and dark:
  - the Insights section;
  - citation chips;
  - the proposals bar;
  - the notice dialog;
  - a 10-minute real conversation recording with the screen-lock behaviour;
  - upload with progress;
  - speaker labelling.

  Then full checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke`, and the full e2e
  suite `pnpm test:e2e` on the compose stack.
