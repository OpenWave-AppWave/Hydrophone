# Tasks: Voice assistant (cascaded engine)

**Input**: `specs/014-voice-assistant/{spec,plan,research}.md`

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green; tasks that touch the schema or data functions also
need `pnpm test:db`. `[P]` marks a task that can run in parallel with the other `[P]` tasks of its phase. `[USn]` is the
user story. E2E spec: `e2e/voice-assistant.spec.ts` (Playwright project `assistant`, fake microphone); scenario numbers
refer to plan "Fake provider and e2e". Tests never call live providers; only T001 and T029 use the owner's key.

## Phase 1: Verify and prepare

- [ ] T001 (deferred: waits for the owner's new OpenRouter key; provisional A-5/A-6 defaults kept) **Gate: live probe** (owner's key in the gitignored `.env.probe` as `OPENROUTER_API_KEY`; run from the
  server, never committed; stop at $2 of spend, read from `GET /api/v1/key` before and after). Steps of research.md §10:
  - tool calling under `zdr` + `require_parameters` with the 19 tool schemas for the three candidate models; the 20
    scripted Polish questions: tool and arguments chosen, TTFT, total time, cost → fix A-5 (`DEFAULT_FUNCTIONS.assistant`
    and the suggestion order);
  - TTS PCM on `microsoft/mai-voice-2.1-flash` (`pl-PL-Harper`, `pl-PL-Grant`) and `elevenlabs/eleven-flash-v2.5`
    (`sarah`, `george`): first byte, sample rate from bytes per second, total, cost; WAVs saved locally for the owner →
    with the owner, fix A-6 (suggestion order and the Integrations hint) and the `ttsFormat` rate table;
  - Gemini TTS `mp3` → 400 and `pcm` → 24 kHz;
  - Scribe `turn_probability` at sentence ends vs mid-sentence pauses on 10 utterances → FR-005 thresholds;
  - with an ElevenLabs key only: `/stream?output_format=pcm_24000`, the `history-item-id` header, the delete.

  Record results with dates in research.md ("T001 result"). If no candidate model passes tool calling under ZDR, stop
  and report to the owner before T007.
- [x] T002 [P] Design system first (constitution VI): add to `../design-system/DESIGN.md` §7/§8 and
  `../design-system/css/motion.css` the orb's `data-speaker="assistant"` (output level, `--info` ring instead of
  `--brand`, contrast checked) and thinking state (static, label only), and the conversation bubble pattern (member
  `bg-accent` right, assistant on Float left, `max-w-[85%]`, `text-partial` inside); mirror into `src/app/globals.css`
  and `src/app/motion.css`.
- [x] T003 [P] Spike on the compose stack (production build, real CSP): one `AudioContext` created in a click, both
  worklet processors from `/audio-worklet.js` (capture `live-voice` and a minimal `assistant-playback`) on it, 24 kHz PCM
  played on a 48 kHz context, in Chromium and Firefox; `navigator.wakeLock.request("screen")` with the new
  `Permissions-Policy`. Record in research.md; a blocked worklet means the plan changes before T017.

## Phase 2: Foundation

- [x] T004 Schema and migration `voice_assistant` (plan "Data model"): `assistant_conversation`; `live_session.purpose`
  and outcome `assistant`; `voice_change.source`, `conversation_id`, `confirmed_via` with the check; `'assistant'` in
  `SETTING_NAMES`, `'assistant_saved'` in `ACCOUNT_EVENT_TYPES` (constraints recreated from the full lists);
  `pnpm db:generate`, review the SQL; db test: the `voice_change` check refuses `confirmed_via` on a note change.
- [x] T005 [P] [US6] AI functions (`src/lib/ai/models.ts`, `settings.ts`): `assistant` function with zod default, voice
  rule per provider (`superRefine`), suggested models and `SUGGESTED_VOICES`, `aiConfig().assistant`, audit detail;
  tests in `src/lib/ai/models.test.ts` (MAI id passes for OpenRouter and fails for ElevenLabs; a stored value without
  `assistant` parses; `../` and `/` refused) and `ai-settings.db.test.ts` (round trip with `assistant`).
- [x] T006 [P] [US6] Speech module and Test fix: `src/lib/ai/speech.ts` (`ttsFormat`, `speak`, `wav`); `testTts` uses
  PCM + WAV; `testAssistant` (dummy tool, `tool_choice: "required"`); tests `speech.test.ts` (formats, WAV header, request
  bodies with ZDR, ElevenLabs stream path and `encodeURIComponent`) and `chat.test.ts` for `testAssistant`'s request.
- [x] T007 [P] `chatTools(target, model, messages, tools, { toolChoice, signal })` in `src/lib/ai/chat.ts` and export
  `jsonSchemaFor`: request shape (`tools`, `tool_choice`, `parallel_tool_calls`, `max_tokens: 600`, `provider: { zdr,
  require_parameters }`, 15 s), zod parse of `content` and `tool_calls`, cost, 200-with-error mapping; `chat.test.ts`.
- [x] T008 [P] Relay and mint (plan "Relay and 011 changes"): `partial.turn` in `protocol.ts`, `LIMITS.commits`,
  `turn_probability` forwarded, cap by purpose from `consumeTicket`; `mintLive(..., purpose)`; `live.ts` exports and
  `turn` on path (a); tests in `src/relay/session.test.ts`, `relay.db.test.ts` (purpose returned), `live.db.test.ts`
  (assistant sessions count against the same minutes), `live.test.ts` (path a maps `turn`).
- [x] T009 [P] Fake provider (`e2e/fake-ai/server.mjs`, plan "Fake provider and e2e"): tool-calling `assistantChat`
  scripts, Test answer for `tool_choice: "required"`, PCM speech streams (rate, chunking, `mp3`+gemini → 400, `missing`,
  `slowtts`), ElevenLabs stream with `history-item-id` and the history delete, `POST /__live { say, turn }`; log without
  content.
- [x] T010 [US6] Assistant setting and Integrations: `src/lib/assistant/settings.ts` (`assistantSetting`,
  `saveAssistantSetting` + audit, `turnsLeftToday`); the Assistant row (model, Test) in `ai-settings.tsx`; the voice
  `<datalist>` per model; `assistant-form.tsx` + `saveAssistantAction` (zod 0–1 000) with the help text and the ElevenLabs
  history notice; messages pl/en; db tests: default 150 without a row, audit row, `turnsLeftToday` across the Warsaw
  midnight.

## Phase 3: Tool layer and loop (shared with 015)

- [x] T011 [P] Pure helpers: `src/lib/assistant/match.ts` (`normalise`, `matchConfirmation`, `matchGoodbye`),
  `sentences.ts` (split and caps), `events.ts` (`assistantEvent`, `AssistantCard`, `PendingView`, `EndReason`); tests
  `match.test.ts`, `sentences.test.ts`, an `events` round-trip test (every card kind parses; an external `href` is
  refused by the schema).
- [x] T012 Refs, registry and read tools: `refs.ts`, `tools.ts` (`TOOLS`, `TOOL_DEFINITIONS`, `chatTools()`, `runTool`,
  `toolMessage`, `isInternalPath`), `reads.ts` (`search_records`, `record_details` with stage refs, `list_deals`,
  `list_tasks`, `last_contact`, `timeline_summary`, `sales_insights`, `company_profile`, reusing `live/queries.ts`);
  `refs.test.ts`, `tools.test.ts`; db tests in `assistant.db.test.ts` for each read tool (plan "Test plan").
- [x] T013 [P] Navigation tools `nav.ts` (`open_record`, `open_page`, `open_list` with views, pipelines, stages, owner,
  search, layout, choices); db tests for the hrefs, ambiguity, archived pipeline not offered, a view of another member
  not offered.
- [x] T014 Conversation store and open/end routes: `conversations.ts` (map, caps, sweep, binding, `beginTurn` with the
  advisory lock and daily cap, `recordTurn`, `endConversation` charging via 011 `chargeSeconds`);
  `POST /api/assistant` (plan Flow 1, all refusal codes) and `POST /api/assistant/[id]/end`; `cleanupConversations` in
  the worker; `conversations.test.ts`; db tests (two conversations share the daily cap, the third open refused, end
  charges the live session, cleanup).
- [x] T015 Prompt, loop and turn route: `prompt.ts` (`assistantMessages`, window rules), `loop.ts` (`callTool`,
  `runTurn` with the matcher stage stubbed until T023), `POST /api/assistant/[id]/turn` (NDJSON, `busy`, timeouts);
  `loop.test.ts` (plan "Test plan"); `prompt.test.ts` (tool data wrapped and stripped, page ref line, window).

## Phase 4: User Story 1 — ask, hear, keep talking (P1)

- [x] T016 [US1] `src/components/assistant/listen.ts`: transports from 011, pre-ready buffer, gate with epochs,
  end-of-turn rules, silence timer, `limit`/error handling; `listen.test.ts`.
- [x] T017 [US1] Speech out: `assistant-playback` processor in `public/audio-worklet.js`; `playback.ts` (queue,
  prefetch, abort, gate hooks, `/heard`, earcon); `POST /api/assistant/[id]/speech` (once per `seq`, caps, first-byte
  timeout, ElevenLabs history delete); `worklet.test.ts` for the new processor; route tests for the caps and the
  once-only rule.
- [x] T018 [US1] Panel and dock: `voice-dock.tsx`, `mic-lock.ts`, `assistant-button.tsx` (hidden when off, offline
  disabled), `assistant-panel.tsx`, `cards.tsx` (records, deals, tasks, details, timeline, insight, navigation, choice,
  notice), `conversation.ts` (`useConversation`: FR-002 tap sequence, state machine, NDJSON reader, `navigate` →
  `router.push`, end conditions FR-008, wake lock, audio session), FR-036/FR-037 focus and announcements, reduced motion;
  messages pl/en; component tests for the state machine transitions with a fake transport and fake fetch.
- [x] T019 [US1] E2E scenarios 1–4 and 13 (question with tool and speech, context follow-up, half-duplex, interrupt,
  goodbye / silence / tap end).

## Phase 5: User Story 2 — get around by voice (P1)

- [x] T020 [US2] E2E scenario 5 (open record, list with stage and owner filters, saved view, pipeline, unknown view →
  choice card; the panel stays open across navigation; "navigated since the turn began" → link card instead of a push).

## Phase 6: User Story 3 — change by voice after the read-back (P2)

- [x] T021 [P] [US3] Optional `conn` on `moveDeal`, `completeTask`, `updateTask`, `addNote`; existing db tests stay
  green; a db test that two of them inside one outer transaction roll back together.
- [x] T022 [US3] `changes.ts` (six kinds: build, apply with `voice_change` rows, undo with stamps) and `confirm.ts`
  (`proposeChange`, `pendingFor`, `readBack` templates pl/en, `markHeard`, `confirmPending` atomic take + stale check +
  tap-only rule, `cancelPending`, `undoAssistantChange` with the sealed token `assistant:undo`, 30 s); `confirm.test.ts`;
  db tests per kind (apply, stale, undo, undo refused after an edit, multi-record rollback).
- [x] T023 [US3] Wiring: the matcher stage in `runTurn` (yes/no/undo/goodbye, heard window, tap-only answer); routes
  `heard`, `confirm` (tap only), `cancel`, `undo`; pending, applied and cancelled cards with Confirm/Cancel/Undo, the
  pinned pending card, focus to Confirm in typed mode; loop tests for propose turns (model text dropped, read-back
  spoken with `readback: true`).
- [x] T024 [P] [US3] History: `voiceChangesFor` returns `source` and `confirmedVia`; `timeline.tsx` labels "Zmienione /
  Utworzone przez asystenta · potwierdzone głosem / dotknięciem"; messages pl/en; db test of the read.
- [x] T025 [US3] E2E scenarios 6–10 (voice confirm after playback and ignored during it, history and Undo, the 10 s
  window, cancel, multi-record tap-only, injection without a write, tool bound).

## Phase 7: User Story 4 — briefs (P2)

- [x] T026 [US4] `briefs.ts` (`morning_brief`, `meeting_brief` per FR-028/FR-029, 900-character speech cap), the brief
  card, the "Poranny brief" chip on the empty panel and "Przygotuj do spotkania" chip on person, company and deal pages;
  db tests (sections, Warsaw windows, 14-day no-contact rule, analysis notes excluded, no research started); e2e
  scenario 11.

## Phase 8: User Story 5 — typed (P2)

- [x] T027 [US5] Typed mode: ⌘K/Ctrl+K listener (ignored in inputs), typed-open without the microphone, "Mów" switch to
  voice (new live session), the text field (500 limit, counter), "Czytaj odpowiedzi" with `localStorage`
  `hydrophone.assistant.speak`, one queued typed turn while busy; unit tests for the shortcut guard; e2e scenario 12.

## Phase 9: User Story 6 — limits and failures (P2)

- [x] T028 [US6] Every FR-035 state end to end: no key panel, assistant off (button hidden, ⌘K inert), turns used up,
  live refused → typed with the 011 reason, socket lost/limit mid-conversation, LLM error and timeout sentences,
  `invalid_output`, TTS failure → text-only, offline (button disabled, open conversation ends), server state lost →
  "Rozmowa przerwana", confirm errors on the card; minutes and turns left hints (FR-034); e2e scenarios 14–16.

## Phase 10: Quality, measurement, close

- [ ] T029 (deferred: owner's key and phone) Measurements (needs a deploy with the owner's go-ahead and the owner's phone): SC-001 latency (20 turns:
  navigation and one-tool questions, median), SC-004 cost from `assistant_conversation` counters and the live session
  (`select turns, tool_calls, llm_cost, tts_chars from assistant_conversation order by started_at desc limit 10`),
  SC-005 and SC-008 on the scripted questions; tune FR-005's constants if commits come too early or late. If SC-001
  fails, report and propose research.md §1's first fix (streaming the final answer) to the owner.
- [x] T030 [P] Accessibility and layout: e2e scenario 17 (axe light/dark at 390 and 1440 px in listening, with cards,
  with a pending card; reduced motion), `e2e/responsive.spec.ts` opens the typed panel at 320, 390, 768, 1024, 1440 and
  1920 px (no horizontal scroll, input visible, 44 px targets below `md`), `e2e/a11y.spec.ts` entry; keyboard walk-through
  (⌘K, Tab order, Esc, Enter on Confirm) in the spec.
- [ ] T031 Security gate (constitution II): differential review of the branch; Semgrep; security review against
  SR-001…SR-016 and AC-1…AC-23 with manual probes (another member's conversation id, a `via: "voice"` body on
  `/confirm`, replayed `seq`, Undo token replay after 30 s and by another member, a cross-origin POST, an injected note
  asking for a link, a 5 000-character typed turn); `pnpm audit` (no new package expected); no high or critical finding
  open.
- [x] T032 [P] Docs: `AGENTS.md` (layout `src/lib/assistant`, `src/components/assistant`, the shared contract with 015,
  the in-memory conversation shortcut), `.env.example` (`.env.probe` note for T001), Integrations help text final copy.
- [ ] T033 Phone (390 px, iOS Safari home-screen app and Android Chrome) and desktop (1440 px) check, light and dark,
  Polish and English: speaker route on iOS (not the earpiece), wake lock, background ends the conversation, one-handed
  use of both buttons and the panel, the keyboard not covering the input; then the full checks `pnpm lint && pnpm
  typecheck && pnpm test && pnpm test:db && pnpm test:smoke && pnpm test:e2e`, all green.

## Dependencies

- T001 gates T005's defaults, T007 and T029; T002 comes before T018; T003 before T017.
- T004 before T008, T010, T014, T022 and T024.
- T005–T009 before T012–T015; T011 before T015 and T016.
- T012 and T013 before T015; T014 before T015; T015 before T016–T018.
- Story order: US1 (T016–T019) → US2 (T020) → US3 (T021–T025) → US4 (T026) → US5 (T027) → US6 (T028).
- T029 needs a deployed build; T030–T033 come last. 015 builds on T011–T015 and T022 (the shared contract) and can start
  once they are merged.
