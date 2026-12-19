# Tasks: Speech-to-speech assistant mode (realtime engine)

**Input**: `specs/015-realtime-voice/{spec,plan,research}.md`

**Start**: these tasks begin only after 014 (`specs/014-voice-assistant`) is merged into `main`. 015 builds on 014's
tool layer, conversation store, confirmation, panel, playback worklet, setting and e2e project.

**Rules for every task**:
- Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green. Tasks that touch the schema or data functions
  also need `pnpm test:db`.
- `[P]` marks a task that can run in parallel with the other `[P]` tasks of its phase. `[USn]` is the user story.
- E2E spec: `e2e/voice-realtime.spec.ts` (Playwright project `realtime`, between `assistant` and `insights`).
- Tests never call live providers. Only T001 and T019 use the owner's key.

## Phase 1: Verify and prepare

- [ ] T001 **Gate.** *Open (2026-12-19): no OpenRouter key for the probe yet. The provisional values stay:
  `REALTIME_VOICE = "marin"`, `REALTIME_VOICE_CONFIRM = true`, `silence_duration_ms` 500, the plan's event names and
  `REALTIME_PRICES` of 2026-12-19. Run it before enabling Fast on the owner's instance.* Live probe with the owner's key from the gitignored `.env.probe` (`OPENROUTER_API_KEY`). Local
  only, no output committed, a hard budget of $3 (the probe script stops when the summed `response.done` cost or the
  `/credits` delta reaches it). Follow research.md "T001 probe plan" steps 1–9 and record the results with dates in
  research.md:
  - **Access**: `openai/gpt-realtime-2.1` in `GET /api/alpha/realtime/models` for the key; connect with the Azure pin.
    A 403 → the engine stays unavailable (`not_listed`), and the rest of this feature still ships behind the gate.
  - **Schema**: the exact plan `session.update` with 014's `TOOL_DEFINITIONS` is accepted with no
    `session_option_ignored` or `unsupported_option`. Record the real event sequence around audio, transcript,
    function calls and `response.done`. Fix plan.md "Realtime session" and the event list before T009 if anything
    differs.
  - **Cancellation**: a response cancelled while a function call is pending ends `cancelled`.
  - **Timing**: from the end of speech to the first `response.output_audio.delta` for 10 Polish questions, at
    `silence_duration_ms` 500. Tune it if Polish pauses cut turns.
  - **Cost**: `usage` per response including `cached_tokens` (does cached audio bill at $0.40/M?). Confirm or update
    `REALTIME_PRICES`.
  - **Read-back match rate** on 20 Polish read-backs → `REALTIME_VOICE_CONFIRM` (≥ 90 % → true, SC-005).
  - **Scribe**: `pcm_24000` with 20 manual commits 2 s apart in `vad` mode (`commit_throttled`?).
  - **Voice**: the owner chooses `REALTIME_VOICE` after listening to `marin`, `cedar` and one more voice in Polish.
- [x] T002 [P] Fake provider (`e2e/fake-ai/server.mjs`), plan "Fake provider and e2e":
  - `GET /openrouter/api/alpha/realtime/models` (`rtListed`);
  - ZDR entry `openai/gpt-realtime-2.1` / `Azure` (`rtZdr`);
  - the OpenAI-Realtime-shaped upgrade on `/openrouter/api/alpha/realtime?model=openai/gpt-realtime-2.1`:
    - the 011 key rules plus `rtRefuse`;
    - 400 for a provider parameter other than the Azure pin;
    - a `session.update` check that fails on any beta or `transcription` key, plus `rtSchema: "reject"`;
    - fake VAD (6 / 12 chunks);
    - `rtScript` turns with `call` and `say` steps, read-back verbatim or `paraphrase`;
    - `cancelCall`, `dropAfter`, `stall`, `claimSaved` and a large-usage option for the cost cap;
  - Scribe `pcm_24000` with turn text on manual commit;
  - log fields without audio;
  - `/__live` accepts the new options.
- [x] T003 [P] Align names with the merged 014. Check every 014 symbol, route, column, setting key, event and project
  name used in spec.md, plan.md and this file against the code:
  - `TOOL_DEFINITIONS`, `callTool`, `beginTurn`, `recordTurn`;
  - `proposeChange`, `readBack`, `confirmPending`, `cancelPending`, `undoAssistantChange`;
  - `matchConfirmation`, `matchGoodbye`;
  - `AssistantEvent`, `/heard`, `assistant-playback`;
  - `assistant_conversation`, `live_session.purpose`;
  - the `assistant` setting and the `assistant` e2e project.

  Fix this spec's text where 014 differs. Code follows in the tasks below.

## Phase 2: Foundation

- [x] T004 Schema and migration `realtime_voice`:
  - `assistant_conversation` gains `engine`, `fallback_reason` (check list), `fallback_at`, `realtime_cost`, and the
    partial index on `fallback_at`;
  - 014's `assistant` setting schema gains `engine` (default `cascaded`);
  - `pnpm db:generate`, then review the SQL;
  - db test: defaults, the check constraints reject unknown values.
- [x] T005 [P] `src/lib/assistant/realtime.ts` (pure; no db or Next imports, because the relay imports it):
  - the constants, including `REALTIME_VOICE` and `REALTIME_VOICE_CONFIRM` from T001;
  - `FALLBACK_REASONS` / `COUNTED_REASONS`;
  - `REALTIME_RULES` and `READ_BACK_RULE` in pl and en;
  - `realtimeTools`, `readBackMatches`.

  `src/lib/assistant/realtime.test.ts` per plan "Test plan".
- [x] T006 [P] Signing (SR-001):
  - `firstEncryptionKey()` in `src/lib/secrets.ts`;
  - `src/lib/assistant/relay-auth.ts` (`relayKey`, `signRelayRequest`, `verifyRelayRequest` with the window, `seq`,
    forwarded-header and `Origin` refusals, `timingSafeEqual`);
  - `src/lib/assistant/relay-auth.test.ts` (every SC-007 signing probe).
- [x] T007 Availability gate (FR-002):
  - `zdrListed(key, model, provider)` in `src/lib/live/settings.ts`, with `zdrAllowed` kept for Scribe;
  - `src/lib/assistant/realtime-gate.ts`: `realtimeListed`, `realtimeAvailable`, and `realtimeStatus` (last
    fallback; paused = ≥ 3 counted fallbacks in 30 min);
  - tests: each reason; failures not cached; ZDR requires provider Azure; the existing 011 ZDR tests stay green.
- [x] T008 Internal route and ops (FR-009, FR-013–FR-015, FR-021, FR-023, SR-001, SR-004):
  - `src/lib/assistant/relay-ops.ts` (`start`, `turn`, `tool`, `reply`, `heard`, `fallback`, plan "Internal route");
  - `src/app/api/assistant/[id]/relay/route.ts`: verify, zod body ≤ 32 KiB, conversation binding, 300/min per
    conversation, `no-store`, 404 on any refusal, no body logging;
  - 014's `/heard` route refuses realtime conversations, unless they fell back;
  - `src/lib/assistant/relay-ops.db.test.ts` per plan "Test plan".

## Phase 3: Relay

- [x] T009 [P] `src/relay/realtime.ts` (pure):
  - `realtimeUpstreamUrl`, `sessionUpdate`;
  - the `upstreamEvent` zod union with bounds;
  - `ResponseTable` (the cancelled, incomplete and failed drop rule);
  - `truncateEvent`, `REALTIME_PRICES`, `priceUsage`.

  `src/relay/realtime.test.ts`: the `session.update` serialisation has no `transcription` or beta keys; the call rule
  for each status; pricing; zod bounds.
- [x] T010 Relay orchestration (FR-005–FR-008, FR-010, FR-012, FR-013, FR-016–FR-020, FR-022–FR-024, SR-002, SR-003,
  SR-005–SR-008, SR-011):
  - `src/relay/web.ts` (signed client, 5 s timeout, 64 KiB answer cap, zod answers, monotonic `seq`);
  - `src/relay/assistant.ts` `serveRealtime` (plan "Flow" steps 2–10):
    - dual connect, ready gating;
    - Scribe manual commit and the 1 500 ms wait;
    - turn actions;
    - the response table, held calls, tool round trips, read-back and `heard`;
    - speaking gate, `played`/`interrupt`, the downstream queue ≤ 4 MiB;
    - every fallback trigger, the breaker, the capacity counters;
    - closing both upstreams within 1 s;
    - the content-free log line with the internal-call latency counter;
  - `session.ts` handoff and `upstreamUrl(language, sampleRate)`; `ticket.ts` consume join; `protocol.ts` new frames
    and `LIMITS`; `index.ts` deps and env;
  - `compose.yaml` / `compose.dev.yaml` relay env `ASSISTANT_INTERNAL_URL: http://web:3000`; `.env.example`;
  - tests:
    - `src/relay/assistant.test.ts` (plan "Test plan");
    - `src/relay/relay.db.test.ts` (consume returns `engine` and `conversationId`);
    - the existing 011 relay tests stay green.

## Phase 4: User Story 1 — fast spoken answers (P1)

- [x] T011 [US1] Start and client (FR-003, FR-006, FR-007, FR-016, FR-025):
  - 014's `POST /api/assistant` chooses the engine (`realtimeAvailable`), records `unavailable`, and mints relay with
    `sampleRate: 24000` (`src/lib/live/mint.ts`);
  - typed conversations stay cascaded;
  - `public/audio-worklet.js` `targetRate`;
  - `src/components/recorder/live.ts`: binary downstream, `sendJson`, rate-aware pump;
  - `src/components/assistant/conversation.ts` realtime branch (plan "Server and client modules"):
    - `assistant` frames go into the shared reducer;
    - `say` is a caption only;
    - playback from binary frames, `played` on drain;
    - mic gated while playing;
    - no `/turn` or `/heard` posts;
  - `assistant-panel.tsx` "Fast mode" `Badge`; messages pl/en;
  - tests: `worklet.test.ts` at 24 kHz; `conversation.test.ts` realtime cases.
- [x] T012 [US1] Test, `e2e/voice-realtime.spec.ts` (US1 acceptance 1–5):
  - setting `engine: realtime` with the fake gate passing → the conversation starts realtime (badge visible);
  - a scripted deals question → one `tool` op (fake log: one `function_call_output`), the deal card, captions, audio
    frames played (the playback node received samples), member words from Scribe;
  - the fake log has no chat-completions and no `/audio/speech` request;
  - while the scripted answer plays, the fake mic keeps producing frames, but the fake realtime log counts 0 appends
    and Scribe gets 0 chunks for that interval;
  - "otwórz pierwszą" → the navigate tool opens the deal page from the server href;
  - the polite region holds only 014's announcements.

## Phase 5: User Story 2 — voice confirmation identical to 014 (P1)

- [x] T013 [US2] Read-back and confirmation glue (FR-014, FR-015, SR-004):
  - the read-back `response.create` (session instructions + `READ_BACK_RULE` + sentence, `tools: []`);
  - `heard` only after `played` for that response;
  - notes from tap confirm, cancel and Undo delivered by the next `turn`;
  - `REALTIME_VOICE_CONFIRM` honoured;
  - the tap-only state comes from 014's `requireTap`, and the card shows 014's "Dotknij Potwierdź";
  - the `turn` op runs the matchers before `beginTurn` (matcher turns are not counted), tested in
    `relay-ops.db.test.ts`;
  - unit tests in `assistant.test.ts` and `relay-ops.db.test.ts` for the ordering ("tak" before `heard` → `respond`;
    after a matched `heard` → `confirmed`).
- [x] T014 [US2] Test, `e2e/voice-realtime.spec.ts` (US2 acceptance 1–5):
  - create-task script → read-back audio + pending card. The Scribe turn "tak" after playback → the task exists with
    014's assistant history, the card shows Undo, Undo removes it, and the acknowledgement response had `tools: []`
    and one system note;
  - `paraphrase: true` → the card says "Confirm by tapping", "tak" writes nothing, a tap writes it, and the next
    response is preceded by a system note;
  - "nie" → cancelled, nothing written;
  - `cancelCall: true` after a tap-interrupt → no card, no `function_call_output` for that call id, no `tool` op;
  - `claimSaved: true` → the model says "Zapisane" and no record is written;
  - "cofnij" within 30 s of a voice confirmation → the task is gone (`undone`, 014's history);
  - a change to several records (014's tap-only kind) → "tak" does not confirm, a tap does.

## Phase 6: User Story 3 — automatic fallback (P1)

- [x] T015 [US3] Test, `e2e/voice-realtime.spec.ts` (US3 acceptance 1–5, SC-003). Implementation is in T010 and T011;
  this task also adds the `assistant.fallback.*` reason copy. Scenarios:
  - `rtRefuse` 402, 403, 429 → the conversation starts and is answered by cascaded (fake chat + TTS in the log), with
    `fallback_reason` stored and the notice shown and announced once;
  - `dropAfter: 1` while the second answer is due → `engine` frame ≤ 1 s, the `retryText` question answered once by
    cascaded, the same conversation id, a pending change still pending;
  - `rtSchema: "reject"` → cascaded, counted;
  - `stall: true` → cascaded after 5 s;
  - the large-usage option → `cost_cap` notice after that response;
  - three counted failures → the next conversation starts cascaded without a realtime upgrade (fake log), and
    Integrations shows "Fast mode paused".

## Phase 7: User Story 4 — the Integrations switch (P2)

- [x] T016 [US4] "Assistant mode" in 014's Integrations form (FR-001, FR-002, FR-026, FR-027):
  - the native radio fieldset, the disabled reason via `aria-describedby`;
  - alpha notice, cost line, balance hint, Global-region note;
  - the last fallback and paused state from `realtimeStatus()`;
  - 014's save action accepts `engine`; audit detail;
  - messages pl/en.

  E2E:
  - `rtZdr: false` → Fast disabled with the ZDR reason;
  - `rtListed: false` → the not-available reason;
  - live minutes 0 → the live-off reason;
  - save Fast → the audit row exists and the next voice conversation is realtime;
  - a running conversation keeps its engine;
  - ⌘K typed question → cascaded (fake chat in the log, no realtime upgrade).

## Phase 8: User Story 5 — interrupt, end and limits (P2)

- [x] T017 [US5] Test, `e2e/voice-realtime.spec.ts` (US5 acceptance 1–4):
  - a tap on 014's interrupt control during a long scripted answer → playback stops (the playback node is drained
    within 200 ms), and the fake log has `response.cancel` and a truncate with `audio_end_ms` within ±200 ms of the
    played time; listening resumes;
  - goodbye script → short goodbye, then `end_reason = goodbye`;
  - 20 s silence → 014's silence end;
  - reservation ≈ 6 s → limit; both fake upstream sockets closed; `measured_seconds` ≤ 6 counted by
    `secondsUsedToday`.

## Phase 9: Polish and close

- [x] T018 Test, `e2e/voice-realtime.spec.ts` accessibility (FR-025, FR-026, SC-006):
  - axe in light and dark at 390 and 1440 px with the panel in fast mode, and with the Integrations section;
  - the engine-switch notice appears once in the polite region; captions follow 014's live-region rule;
  - `reducedMotion: "reduce"` as in 014;
  - the Integrations section at 320, 390, 768, 1024, 1440 and 1920 px has
    `document.documentElement.scrollWidth <= innerWidth`, and the radios are keyboard-operable (arrow keys, the
    disabled one skipped).
- [ ] T019 *(open: owner's phone, after the deploy go-ahead)* Measure with the real provider on the owner's phone, after the deploy go-ahead:
  - SC-001 (no tool / one tool, 4G);
  - SC-004 (five scripted 5-minute conversations, logged cost);
  - SC-005 recheck;
  - the internal-call latency from the relay log.

  Record in research.md. Tune `COST_CAP_USD` or `silence_duration_ms` with the owner if the numbers demand it.
- [x] T020 Docs: `AGENTS.md`:
  - the realtime engine;
  - `src/relay/{assistant,realtime,web}.ts`;
  - the internal route and its signing;
  - `ASSISTANT_INTERNAL_URL`;
  - the in-process breaker.

  The Integrations help text covers the modes, cost, balance and alpha status.
- [ ] T021 Security gate (constitution II): *partly run 2026-12-19: Semgrep (p/typescript, p/nodejs, p/secrets) on the
  new code: 0 findings; `pnpm audit --prod`: none; the SR-001/SR-006/SR-007 probes are unit and db tests
  (`relay-auth.test.ts`, `relay-ops.db.test.ts` route block, `src/relay/assistant.test.ts`). Open: the independent
  differential review and the manual probes against a deployed instance.*
  - differential review;
  - Semgrep;
  - security review against SR-001…SR-011 and AC-1…AC-19, with manual probes of the internal route (unsigned,
    replayed, forwarded header, foreign member) and of the relay (forged `played`, unknown `responseId`, oversized
    upstream event via the fake);
  - `pnpm audit` (no new package expected);
  - no high or critical finding left open.
- [ ] T022 *(open: owner's devices)* Device check (iOS Safari and Android Chrome at 390 px, desktop at 1440 px, light and dark):
  - a realtime conversation with a question, a tool, a read-back + "tak", an interrupt, a fallback (key without
    balance on a test instance) and a goodbye;
  - speaker routing and echo with half-duplex.

  Then the full checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke &&
  pnpm test:e2e`, all green.

## Dependencies

- 014 merged → everything.
- T001 → T005 (constants), T009 (schema), T013 (`REALTIME_VOICE_CONFIRM`). T002 and T003 can start at once.
- T004 → T007, T008, T010.
- T005, T006 → T008, T009, T010.
- T007 → T011, T016.
- T008, T009 → T010 → T011 → T012, T013 → T014.
- T010, T011 → T015, T017.
- T002 → every e2e task (T012, T014–T018).
- T012–T018 → T019–T022.

## Coverage map (user-facing behaviour → test task)

| Behaviour | Requirement | Test |
|---|---|---|
| Realtime answer with tool, card, captions, audio | FR-005–FR-007, FR-011–FR-013 | T012 |
| Half-duplex (no mic audio while speaking) | FR-016 | T012, T010 unit |
| Navigation by voice | FR-013 | T012 |
| Voice "tak" after a matched read-back | FR-008, FR-009, FR-014 | T014 |
| Paraphrased read-back → tap only | FR-014, SR-004 | T014, T008 db |
| Tap confirm reaches the model | FR-015 | T014 |
| Cancelled calls never run | FR-012, SR-003 | T014, T009 unit |
| No write from model speech | SR-004 | T014 |
| Fallback on refusal, drop, schema, stall, cost | FR-018–FR-020, FR-023 | T015 |
| Breaker | FR-019 | T015, T010 unit |
| Capacity → cascaded | FR-024 | T010 unit |
| Integrations switch, reasons, audit | FR-001, FR-002, FR-026 | T016 |
| Typed stays cascaded | FR-003 | T016 |
| Interrupt by tap | FR-017 | T017 |
| Goodbye, silence, minutes cap | FR-022, US5 | T017 |
| Fast-mode badge, notice, a11y, widths | FR-025–FR-027 | T018 |
| Internal route security | SR-001 | T006, T008, T021 |
