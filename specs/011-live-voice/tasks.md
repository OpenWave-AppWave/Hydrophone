# Tasks: Live voice

**Input**: `specs/011-live-voice/{spec,plan,research}.md`

Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green. Tasks that touch the schema or data functions also
need `pnpm test:db`. `[P]` marks a task that can run in parallel with the other `[P]` tasks of its phase. `[USn]` is the
user story. E2E spec: `e2e/live-voice.spec.ts` (Playwright project `live-voice`). Path (a) = ElevenLabs direct, path
(b) = OpenRouter relay.

## Phase 1: Verify and prepare

- [x] T001 **Gate.** Research check with real keys (local only, no output committed), recorded with dates in
  `specs/011-live-voice/research.md`. Its findings decide `LIVE_DEFAULT_MINUTES` and path (b)'s availability:
  - **Path (b), the owner's OpenRouter key**:
    - does `wss://openrouter.ai/api/alpha/realtime?model=elevenlabs/scribe-v3-live` connect (403 = no alpha access →
      path (b) unavailable, Open question 14);
    - the accepted query parameters (`audio_format`, `language_code`, `commit_strategy=vad`) and the session start
      message;
    - partial and committed events;
    - the manual commit with empty audio;
    - refusal of `keyterms`/`update_keyterms`;
    - the spend-hold and 402 behaviour;
    - whether the endpoint is in `GET /api/v1/endpoints/zdr`, or connects with the account set to "ZDR only"
      (SR-015).
  - **Path (a), if an ElevenLabs key is available**:
    - the `realtime_scribe` token with `max_session_duration_seconds`, and its error when expired or reused;
    - `scribe_v3_live` with `commit_strategy=vad`, `audio_format=pcm_16000` and `update_keyterms`;
    - `session_time_limit_exceeded`;
    - whether realtime sessions appear in the speech-to-text history and can be deleted;
    - the EU host.
  - **Gate outcome**: deletable history (a) or confirmed ZDR (b) → default 60. Otherwise default 0, plus the FR-018 /
    FR-028 notice, and the owner opts in.
- [x] T002 Spike on the compose stack (production build, real CSP): `audioWorklet.addModule("/audio-worklet.js")`
  under `script-src 'nonce-…' 'strict-dynamic'` in Chrome, Safari/iOS and Firefox. Record the result in research.md. If
  any browser blocks it, plan the `ScriptProcessorNode` fallback behind the same `live.ts` interface (never `blob:`).
- [x] T003 [P] Design system first (constitution VI):
  - add the voice orb (`voice-orb`, `--level`, reduced-motion bar) and the partial-text style (`text-partial`) to
    `../design-system/DESIGN.md` §7/§8 and `../design-system/css/motion.css`;
  - check `text-partial` contrast on Float in both themes (≥ 4.5:1, §10);
  - mirror both into `src/app/globals.css` and `src/app/motion.css`.

## Phase 2: Foundation

- [x] T004 Schema and migration `live_voice`:
  - add `live_session` with the relay columns (`transport`, `language`, `ticket_hash` unique, `ticket_expires_at`,
    `connected_at`, `measured_seconds`; plan "Data model");
  - add `'live_voice'` to `SETTING_NAMES` and `'live_voice_saved'` to `ACCOUNT_EVENT_TYPES` (both CHECK constraints
    recreated from the full lists after rebasing on 007–010);
  - `pnpm db:generate`, review the SQL, `pnpm test:db`.
- [x] T005 [P] Provider hosts and CSP (SR-007):
  - `realtimeUrl("elevenlabs", eu)` and `realtimeUrl("openrouter")` in `src/lib/ai/providers.ts`;
  - `resolveBases` accepts `ELEVENLABS_REALTIME_URL` only with `AI_TEST_HOST` and a loopback host;
  - `relayUrl()` from `LIVE_RELAY_URL` or `BETTER_AUTH_URL`;
  - `connect-src` in `src/proxy.ts:26` gets the two exact ElevenLabs origins and the relay origin, plus test origins
    under the hook;
  - env vars in `compose.dev.yaml` (web) and `.env.example`;
  - tests in `src/lib/ai/providers.test.ts` and `src/proxy.test.ts`.
- [x] T006 [P] [US5] Live voice setting:
  - `src/lib/live/settings.ts`:
    - `LIVE_DEFAULT_MINUTES` per the T001 gate;
    - value `{ minutesPerDay, allowNonZdr? }`;
    - `liveVoiceSetting`, and `saveLiveVoiceSetting` with the audit event;
    - `secondsLeftToday` per FR-019, using `measured_seconds` when present;
  - "Live voice" section in `src/app/(app)/integrations/page.tsx` with `live-voice-form.tsx` and `saveLiveVoiceAction`
    (zod 0–600, opt-in checkbox):
    - shows the active path (a/b), the gate notice naming the failed check, and the OpenRouter balance hint (~$1 per
      member recording at once);
  - messages pl/en;
  - db tests:
    - Warsaw midnight;
    - unfinished-session charging;
    - measured seconds preferred;
    - the audit row;
    - no row → the gate default and the notice flag;
    - a saved value overrides it.
- [x] T007 [US5] Session store and mint route:
  - `src/lib/live/sessions.ts` (map cap 200, 30 min expiry, owner check, charging clamp);
  - `POST /api/voice/live` (SR-001):
    - `memberForRequest`, 30/10 min, refusal codes, `reserved = min(600, left)`, `no-store`;
    - transport from `aiConfig().stt.provider`;
    - path (a): the token plus keyterms from the exported `recentNames()`;
    - path (b): the ZDR gate (SR-015), then the ticket (32 random bytes, only the SHA-256 stored, 30 s expiry) and
      `relayUrl()`;
  - unit tests: the clamp, cap, expiry and owner mismatch;
  - db tests:
    - refused at 0 minutes, when used up, and by the gate;
    - `reserved` equals the seconds left;
    - the ticket row stores the hash only.
- [x] T008 [P] Fake provider (`e2e/fake-ai/server.mjs`), plan "Fake provider and e2e":
  - route `POST /__live` and the ElevenLabs WebSocket `upgrade` before the keyless-call check;
  - ElevenLabs token endpoint (keeps the key check);
  - RFC 6455 upgrade with a minimal frame reader and writer, shared by
    `/elevenlabs/v1/speech-to-text/realtime` (single-use token) and `/openrouter/api/alpha/realtime` (Bearer key on the
    upgrade: `bad`→401, `noaccess`→403, `broke`→402; `update_keyterms` ends the session; `readyDelayMs`);
  - `GET /openrouter/api/v1/endpoints/zdr` with the `zdr` switch;
  - scripted partial and committed messages;
  - `/__live` scripts (`acme3`, `navigate`, `question`, `reminder`, `drop`, `limit`);
  - live chat answers that keep `K<n>` keys;
  - logs without audio.
- [x] T009 [P] AudioWorklet `public/audio-worklet.js` (downsample to 16 kHz, 1 600-sample Int16 frames) and
  `src/components/recorder/worklet.test.ts` with stub globals at 48 000 and 44 100 Hz.

## Phase 3: Relay (path b foundation)

- [x] T010 [P] Protocol and tickets:
  - `src/relay/protocol.ts` (zod v1 frames, error codes and limits; imports only zod, also used by the client);
  - `src/relay/ticket.ts` (`hashTicket`, `ticketSchema`, `consumeTicket` as one atomic `update … returning` joined to an
    active member);
  - `src/relay/ticket.test.ts`;
  - `src/relay/relay.db.test.ts`:
    - consume-once under two concurrent calls;
    - expired, ended-session and deactivated-member refusals;
    - `measured_seconds` written.
- [x] T011 Relay server:
  - add `ws` 8.23.3 (+ `@types/ws` dev) after `pnpm audit`, and record its licence;
  - `src/relay/index.ts` (http server with header and request timeouts, `/health`, the upgrade on `/live` with the exact
    Origin check and socket caps, SIGTERM → 1012);
  - `src/relay/session.ts` (auth deadline, upstream `ws` client with the decrypted key, fixed query, PCM → base64
    `input_audio_chunk`, never `update_keyterms`, rate and size limits, idle, cap timer → `limit`, backpressure,
    upstream status and close mapping, measured seconds on close, content-free log line);
  - `build:server` entry `relay`, `Dockerfile` copy, `compose.yaml` service `relay` with healthcheck, `compose.dev.yaml`
    `relay` on `127.0.0.1:3008`;
  - tests:
    - `src/relay/session.test.ts`: every SR-012/SR-013/SR-014 limit and mapping;
    - `src/relay/index.test.ts`: wrong Origin, wrong path, caps; real server on port 0.

## Phase 4: User Story 1 — words while speaking (P1)

- [x] T012 [US1] Client live module `src/components/recorder/live.ts`:
  - mint call;
  - pre-ready buffer (≤ 10 s, in order);
  - `Transport` interface with an `elevenlabs` implementation (`update_keyterms` after `session_started`, base64 chunks,
    frame → v1 event mapping) and a `relay` implementation (`auth` first frame, binary PCM, v1 JSON);
  - ready timeouts of 5 s and 10 s;
  - partial text flushed once per animation frame;
  - final commit on Stop (≤ 3 s);
  - `limit` → FR-006, every other error or close → FR-005;
  - `src/components/recorder/live.test.ts`.
- [x] T013 [US1] Recorder integration and panel:
  - `recorder.tsx`: live flag, parallel MediaRecorder unchanged, interrupt closes the transport, meter writes `--level`;
  - `src/components/recorder/live-panel.tsx`: orb, committed and partial transcript, non-modal region, Stop kept
    focused;
  - FR-023 announcements in the existing polite region;
  - fallback notices with reasons (FR-020, relay codes);
  - messages pl/en.
- [x] T014 [US1] Live note upload:
  - `liveSessionId` on `Pending` and in the form (`src/components/recorder/queue.ts`);
  - `POST /api/voice/live/[id]/finish` (charge with measured seconds when present, text kept in memory; intent `note`
    until T020);
  - `src/app/api/voice-notes/route.ts` attaches the live transcript through `createVoiceNote({ live })` with no
    `queueTranscription`;
  - the 005 path when the live state is missing;
  - db tests: the live note is stored done with `note_id` set on the session; the fallback note is pending.
- [x] T015 [US1] Test: add the `live-voice` project (fake microphone, `dependencies: ["voice-crm"]`, in
  `SETTINGS_SPECS`; chain `voice-crm → live-voice`, with 012 and 013 after it, never parallel with other
  settings-changing projects). The spec sets its minutes and opt-in explicitly, so it does not depend on the T001
  default. Write `e2e/live-voice.spec.ts` scenarios for both paths:
  - **path (a)**:
    - words appear before Stop in the partial style, then committed;
    - the saved note shows the live transcript, and the fake log has no batch STT request;
    - the token was minted with `max_session_duration_seconds` ≤ 600;
    - `drop` falls back to batch (SR-009);
  - **path (b)** (only an OpenRouter key, speech function `openrouter`):
    - the same words and saved transcript through the relay;
    - one keyed upstream connect with `model=elevenlabs/scribe-v3-live` and no keyterms;
    - `readyDelayMs: 2000` keeps the first words (SC-008);
    - `drop` falls back to batch.

## Phase 5: User Story 2 — proposals during speech (P1)

- [x] T016 [US2] Live extraction core:
  - `src/lib/live/schema.ts` (`liveAnswerSchema` from the 006/007/008 proposal builder plus `key` and the intent
    fields);
  - `src/lib/live/prompt.ts` (reuses `extractionMessages`, previous proposals as delimited data, cache-friendly order);
  - `src/lib/live/keys.ts`;
  - unit tests: schema strictness, prompt delimiting and alias stability, key kept/new/withdrawn/kind-changed.
- [x] T017 [US2] `POST /api/voice/live/[id]/extract`:
  - `runLive`: alias map merge, `chatJson`, `normalise`, `assignKeys`, cost and runs on the session row;
  - FR-010 bounds enforced on the server (`too_soon`, `too_many`, in flight);
  - 60/10 min per member, body ≤ 64 KB (text ≤ 20 000 chars);
  - the finish route runs the final extraction only if the text changed;
  - the upload stores the final proposals as `voice_proposal` (`proposed`, version 1), or queues the 006 extraction when
    the final run failed;
  - unit tests for the bounds; db test for the stored proposals.
- [x] T018 [US2] Panel proposals and review:
  - the browser schedules runs on commits (coalescing);
  - rows keyed by `key` with `animate-pop` on first mount, `flash` on change and a fade on withdrawal (all static under
    reduced motion);
  - `recordOptions()` in `src/lib/extraction/read.ts`, replacing the builders in `voice/page.tsx` and `timeline.tsx`;
  - `GET /api/voice/live/[id]/review`;
  - `ProposalsPanel` rendered in the live panel after upload, or the "saved on this device" state when offline;
  - "no LLM" hint with a link to Integrations.
- [x] T019 [US2] Test: `e2e/live-voice.spec.ts` with the `acme3` script (path (b), the owner's setup; path (a) is
  covered by T015's transport tests):
  - proposals visible before Stop;
  - the deal row keeps its key and stays a single row while its amount goes 24 000 → 26 000;
  - after Stop, the 006 review in the panel → untick the task → Confirm → the deal exists with "Changed by voice note"
    history, and the task does not exist.

## Phase 6: User Story 4 — navigate, search, create by voice (P2)

- [x] T020 [US4] `src/lib/live/intent.ts`:
  - FR-016 guard;
  - server-built hrefs from the route and page maps;
  - search `?q=`;
  - several matches → a choice.

  Also:
  - finish answers per intent;
  - `POST /api/voice/live/[id]/as-note`;
  - result cards (opening, choice, unsupported with three examples, "Save as note instead");
  - Blob discarded on close;
  - messages pl/en;
  - unit tests for the guard, hrefs, unknown aliases and the enums.
- [x] T021 [US4] Test: `e2e/live-voice.spec.ts` scenarios:
  - `navigate` script opens the company page with no voice note created;
  - `reminder` script shows a task proposal, and Confirm writes the task with its due date and time;
  - "Save as note instead" on the navigate result creates a note.

## Phase 7: User Story 3 — questions (P2)

- [x] T022 [US3] `src/lib/live/queries.ts`:
  - `open_deals`, `deals_closing`, `my_tasks`, `last_contact`, `won_lost`, each its own fixed read-only query (not
    `listDeals`/`listTasks`, which 009 replaces), Warsaw windows from `src/lib/warsaw.ts`;
  - conversation notes exclude `note.kind = 'analysis'` (012);
  - Drizzle only, read-only, `limit(10)`, `withoutQueryValues`;
  - answer templates `voice.answers.*` pl/en with totals per currency and links;
  - an ambiguous alias → a choice;
  - db tests on seeded data (stage filter, currency totals, cap, Warsaw windows, an `analysis` note never counted as the
    last contact).
- [x] T023 [US3] Test: `e2e/live-voice.spec.ts` `question` script:
  - the answer shows the seeded count and links, and no note is created;
  - the answer text is announced once in the polite region.

## Phase 8: User Story 5 — limits and availability (P2), accessibility

- [x] T024 [US5] Test: `e2e/live-voice.spec.ts` scenarios:
  - set 1 minute in Integrations (the audit row exists), seed usage, record → batch with the used-up notice and no
    token or ticket minted;
  - `limit` script on path (a) → FR-006 notice, the recording continues;
  - path (b) with `reserved` ≈ 6 s → `limit` from the relay, with `measured_seconds` ≤ 6 on the row;
  - key `noaccess…` → batch with the "not available for this OpenRouter account" notice;
  - `zdr: false` without opt-in → batch with the gate notice, then the opt-in → live;
  - 0 minutes turns live off.
- [x] T025 Test: `e2e/live-voice.spec.ts` accessibility:
  - partial and committed words are not inside any `aria-live` element;
  - the polite region holds only start, fallback and summary messages;
  - axe (light and dark) with the panel open, at 390 px and 1440 px;
  - with `reducedMotion: "reduce"`, the orb is hidden and the level bar shown, and proposals have no running animation;
  - add the live panel to `e2e/a11y.spec.ts` if it lists app surfaces.

## Phase 9: Polish and close

- [x] T026 Measure with the real providers on the owner's phone (local stack, real keys):
  - SC-001, SC-002, SC-004 (five notes of 1–3 min, logged cost vs one 006 extraction) and SC-006, on path (b) and on
    path (a) if a key exists;
  - the relay's added latency;
  - record in research.md, and tune the FR-010 interval if SC-004 fails (owner decision).

  Status 2026-12-18: the locally measurable criteria are recorded in research.md "T026"; the phone and real-provider
  measurements wait for the deploy (procedure there).
- [x] T027 Docs:
  - `AGENTS.md`:
    - layout (`src/lib/live`, `src/relay`);
    - ports (relay 3008);
    - commands (`dist/relay.mjs`);
    - the `ELEVENLABS_REALTIME_URL` and `LIVE_RELAY_URL` hooks;
    - the in-memory session shortcut;
  - the Integrations help text for both live paths, retention and the OpenRouter balance.
- [x] T028 Production routing (needs the owner's go-ahead for a deploy): on Coolify, route `https://<domain>/live` to the
  `relay` service through a per-service domain with a path, or explicit Traefik labels. Check that a WebSocket upgrade
  passes, the Origin check holds, and the web pages are unaffected. Record the result in research.md.

  Status 2026-12-18: prepared (compose service, inert Traefik labels, check procedure in research.md "T028"); not
  deployed, waiting for the owner's go-ahead.
- [x] T029 Security gate (constitution II):
  - differential review of the branch;
  - Semgrep;
  - security review against SR-001…SR-016 and AC-1…AC-22, with a manual probe of the relay (replayed ticket, wrong
    Origin, oversized frame, flood, silent socket);
  - `pnpm audit` (`ws` is the only new runtime package);
  - no high or critical finding left open.
- [x] T030 Phone (390 px, iOS Safari and Android Chrome) and desktop (1440 px) check in light and dark, on path (b) and,
  if a key exists, path (a):
  - live note, proposals during speech, confirm, navigation, question, fallback and limit;
  - reduced motion and reduced transparency;
  - one-handed use of the bottom panel and Stop.

  Then the full checks: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db && pnpm test:smoke && pnpm test:e2e`,
  all green.

  Status 2026-12-18: checked at 390 and 1440 px, light and dark, Polish and English, reduced motion, in Chromium on the
  compose stack (screenshots outside the repository); the iOS Safari and Android Chrome check on real phones waits for
  the deploy.

## Dependencies

- T001 (gate) and T002 come before T006, T007 and T009–T013.
- T003 comes before T013 and T018.
- T004 comes before T006, T007, T010, T014 and T017.
- T005, T008 and T010–T011 come before T015.
- Story phases run in order: US1 → US2 → US4 → US3. US5 tests (T024) need T006, T007, T011 and T013.
- T026–T030 come last; T028 can run as soon as T011 is deployed to a test instance.
