# Implementation Plan: Live voice

**Branch**: `feature/011-live-voice` (on top of 007–010) | **Spec**: `specs/011-live-voice/spec.md` |
**Research**: `specs/011-live-voice/research.md`

## Summary

The microphone gets a live mode with two transports behind one client interface (owner decision 2):

- **(a) ElevenLabs direct**, when the speech function uses ElevenLabs. The server mints a single-use
  `realtime_scribe` token capped to the member's remaining daily minutes, and the browser streams 16 kHz PCM from an
  AudioWorklet straight to Scribe v3 Live.
- **(b) OpenRouter relay**, when the speech function uses OpenRouter (the owner's setup). The server mints a single-use
  relay ticket. The browser streams the same PCM as binary frames to Hydrophone's relay (`wss://<app>/live`, a separate
  Node process from the same image). The relay opens OpenRouter Realtime `elevenlabs/scribe-v3-live` with the
  server-side key, enforces the cap and measures usage.

Both render partial and committed words through the same "Live protocol v1" events. MediaRecorder keeps recording in
parallel, as in 005. Committed segments trigger bounded incremental runs of the 006 extraction. Proposals keep stable
keys and stay in server memory. On Stop:

- A note is uploaded through the existing 005 queue with the live session id. The server saves the live transcript and
  the final proposals with it, and the 006 review opens in the live panel.
- For navigation, search and question intents, the result is shown and the recording is dropped.

Every failure falls back to the current batch path.

## Technical context

Next.js 16 App Router route handlers (not Server Actions: they run one at a time per tab, and an extraction run takes
seconds). Drizzle/PostgreSQL 18 for one new table and one setting.

The relay is `src/relay/index.ts`, bundled by the existing `build:server` esbuild command to `dist/relay.mjs` and run as
the compose service `relay` (`command: ["node", "relay.mjs"]`), port 3008. It uses `ws` 8.23.3 (MIT), the only new
runtime package (research.md "Relay: `ws` vs a hand-written RFC 6455 server").

The pg-boss worker only gains a cleanup line. The e2e fake provider gains:
- an ElevenLabs token endpoint;
- a minimal WebSocket server serving both the ElevenLabs realtime path and the OpenRouter realtime path;
- live chat scripts.

## Constitution check

| Principle | How this plan complies |
|---|---|
| I Smallest complete change | Reuses the 005 recorder, queue and upload route, the 006 context, prompt, normalisation, review panel and confirm, and `aiRequest`/`allow`/`memberForRequest`/`aiConfig`. The relay exists only because OpenRouter gives no browser credentials (owner decision 2); one package (`ws`), no SSE parser. Ponytail table below. |
| II Security | SR-001…SR-016 (relay: tickets, Origin, frame limits, upstream cost); tokens, tickets and keys are never logged; zod on every provider message, relay frame and model answer; exact CSP origins; the security gate runs before close (T029). |
| III Tested | Unit tests for keys, bounds, charging, intents, queries, tickets and relay framing limits; db tests for usage, consume-once tickets and upload attachment; `e2e/live-voice.spec.ts` covers both transports with fake realtime sockets. |
| IV Member confirms | Live proposals are read-only. Writes go only through the 006 Confirm with `voice_change` history. Navigation and questions are read-only. |
| V Voice is personal data | Audio and text go only to the configured speech provider: ElevenLabs direct, or OpenRouter Realtime behind the SR-015 ZDR gate. Extraction goes to OpenRouter with ZDR. The relay holds audio only in flight and logs no content. Command audio is never stored. Live text lives only in memory. `live_session` holds no content. |
| VI Design system | The orb pattern and the partial-text style go into `../design-system` first (T003); everything else uses existing tokens (`glass-float`, `animate-pop`, `flash`, `--ease-glide`). |

## Data model (migration `live_voice`, next free number at implementation time)

```
live_session   id uuid pk default gen_random_uuid(),
               member_id text not null fk user on delete cascade,
               started_at timestamp not null default now(),
               reserved_seconds integer not null check (reserved_seconds between 1 and 600),
               charged_seconds integer null check (charged_seconds >= 0 and charged_seconds <= reserved_seconds),
               last_seen_at timestamp not null default now(),
               ended_at timestamp null,
               outcome text null check in ('note','navigate','search','question','unsupported','discarded','fallback'),
               llm_runs integer not null default 0,
               llm_cost double precision not null default 0,
               note_id uuid null fk note on delete set null,
               transport text not null check in ('elevenlabs','relay'),
               language text not null check in ('pl','en'),
               ticket_hash text null unique,             -- relay: SHA-256 (base64url) of the single-use ticket
               ticket_expires_at timestamp null,         -- relay: mint + 30 s
               connected_at timestamp null,              -- relay: ticket consumed
               measured_seconds integer null check (measured_seconds >= 0 and measured_seconds <= reserved_seconds)
               index live_session_member_day_idx (member_id, started_at)
               check (transport = 'relay' or ticket_hash is null)
app_setting    SETTING_NAMES + 'live_voice'            (CHECK constraint recreated; value {"minutesPerDay": 0..600};
               no row → LIVE_DEFAULT_MINUTES, 60 or 0 per the T001 retention gate, FR-018)
account_event  ACCOUNT_EVENT_TYPES + 'live_voice_saved' (CHECK constraint recreated)
```

- Timestamps follow the existing `timestamp(...)` columns in `src/db/schema.ts`.
- 007–010 also extend `SETTING_NAMES`/`ACCOUNT_EVENT_TYPES`. This migration recreates both constraints from the full
  lists at implementation time, so it must be generated after rebasing on them.
- The daily cleanup (`src/worker/index.ts:51-56`, `recordings-cleanup`) also deletes `live_session` rows older than 90
  days.
- No `voice_proposal` or `note` change: live proposals are stored as ordinary 006 proposals when the note is saved.

## Flow

1. **Start** (`recorder.tsx` `start()`, line 138):
   - The browser calls `getUserMedia` and starts MediaRecorder exactly as today.
   - In parallel, if `navigator.onLine`, it calls `POST /api/voice/live` with `{ parent }`.
   - The server checks, in order:
     1. `memberForRequest`.
     2. `allow("live-token:"+id, 30, 600_000)`.
     3. `aiConfig().stt` has a key. Its provider picks the transport: `elevenlabs` → `elevenlabs`, `openrouter` →
        `relay`.
     4. The `live_voice` minutes are above 0.
     5. Seconds left today (Warsaw day, FR-019) ≥ 5.
     6. `relay` only: the SR-015 gate passes (`zdrAllowed()` or `allowNonZdr`), so a refused relay connection is rare
        and the notice is precise. The relay checks again before connecting upstream.
   - It then inserts `live_session` with `reserved = min(600, left)`, `transport` and `language` (the member's locale).
   - **`elevenlabs` transport**: it calls
     `aiRequest(target, "/v1/single-use-token/realtime_scribe?max_session_duration_seconds="+reserved, { json: {} })`
     and answers `{ transport: "elevenlabs", sessionId, token, url, keyterms, secondsLeft }` with
     `Cache-Control: no-store`:
     - `url` is the realtime endpoint of the key's region with `model_id=scribe_v3_live`, `audio_format=pcm_16000`,
       `language_code`, `commit_strategy=vad` and `token`.
     - `keyterms` are built from the batch keyterm source (`recentNames()`, exported from
       `src/lib/voice-notes.ts:156`) through `keyterms()` (`src/lib/ai/transcribe.ts:19`).
   - **`relay` transport**: it creates `ticket = base64url(randomBytes(32))` and stores
     `ticket_hash = base64url(sha256(ticket))` with `ticket_expires_at = now + 30 s` on the row. It answers
     `{ transport: "relay", sessionId, ticket, url: relayUrl(), secondsLeft }` with `Cache-Control: no-store`.
     `relayUrl()` is `LIVE_RELAY_URL`, or else `wss://<BETTER_AUTH_URL host>/live`.
   - Refusals return codes (`live_off`, `live_used_up`, `live_unavailable`, `rate_limited`, AI codes). The browser stays
     in batch mode and shows one notice (FR-020).
2. **Stream**: the worklet (`/audio-worklet.js`) is loaded on the same `AudioContext` as the meter at once. Frames
   (16 kHz PCM16, 100 ms) go into a buffer of ≤ 10 s until the transport says `ready`, then are flushed in order (FR-005,
   SC-008). `live.ts` opens the transport chosen by the mint answer. Both implement
   `Transport = { send(frame: Int16Array), commit(), close(), onEvent(cb) }` and emit the protocol-v1 events (below):
   - **`elevenlabs`**:
     - opens the ElevenLabs socket;
     - on `session_started` sends `update_keyterms` and emits `ready`;
     - sends `input_audio_chunk` (base64, `sample_rate: 16000`, `commit: false`);
     - maps `partial_transcript`/`committed_transcript` to `partial`/`committed`, `session_time_limit_exceeded` to
       `limit`, and other errors to `error`.
   - **`relay`**: opens `url`, sends `{ type: "auth", v: 1, ticket }` as its first frame, then binary frames; receives
     protocol-v1 JSON as is.
   - Above the transport: it keeps `partial` (string) and `segments` (committed strings) in state.
   - If `ready` has not arrived after 5 s (`elevenlabs`) or 10 s (`relay`), or on close or error before Stop, it switches
     to batch: notice, keep recording (FR-005).
   - On `limit` it shows the FR-006 notice.
3. **Incremental extraction**: on each `committed_transcript`, if no run is in flight and ≥ 10 s have passed since the
   last run started, the browser calls `POST /api/voice/live/[id]/extract` with `{ text, final: false }` (`text` is all
   committed segments joined, ≤ 20 000 chars). Otherwise it marks "dirty" and retries when the in-flight run ends or the
   10 s pass.
   - The server checks the member and session, the bounds (FR-010, `too_soon`/`too_many` → 429) and the per-member
     limit. It then runs `runLive(state, text)`:
     - context: `buildContext(text, parent)` (`src/lib/extraction/context.ts:88`) merged into the session's alias map
       (existing aliases kept, new records appended);
     - prompt: `liveMessages(...)`;
     - `chatJson(..., liveAnswerSchema, ...)` (`src/lib/ai/chat.ts:52`);
     - `normalise(...)` (`src/lib/extraction/normalise.ts:32`) per proposal;
     - `assignKeys(previous, next)`.
   - It updates `llm_runs`, `llm_cost` and `last_seen_at`, and answers `{ intent, proposals: LiveProposalView[] }`.
   - LLM not configured → `{ intent: "note", proposals: [], llm: false }` without a call.
4. **Stop**:
   - The browser calls `transport.commit()`, waits ≤ 3 s for the final `committed`, closes the transport (relay:
     `{ type: "stop" }`) and stops MediaRecorder:
     - `elevenlabs`: the commit is a last `input_audio_chunk` with `commit: true`;
     - `relay`: the commit is `{ type: "commit" }`.
   - It then calls `POST /api/voice/live/[id]/finish` with `{ text, audioSeconds }`. The server sets `ended_at` and
     `charged_seconds`: the relay's `measured_seconds` when present, otherwise the reported seconds clamped (FR-019,
     FR-027). It runs the final extraction if the text changed. It sets `outcome` from the
     intent and the FR-016 guard, keeps `{ text, proposals }` in memory for the upload, and answers with the intent
     result:
     - `note` → `{ intent: "note", proposals }`;
     - `navigate` → `{ href, label }` or `{ choices: [{ href, label }] }`;
     - `search` → `{ href }`;
     - `question` → `{ answer: { key, values, links } }`;
     - `unsupported` → `{ examples }`.
   - The browser waits up to 20 s for the answer. After that it treats the outcome as a note, and the upload route
     awaits the in-flight final run.
5. **Note**: `save()` (`recorder.tsx:90`) runs as today with `liveSessionId` added to the `Pending` item
   (`src/components/recorder/queue.ts:8`) and to the form (`queue.ts:79-87`).
   - `src/app/api/voice-notes/route.ts` accepts optional `liveSessionId` (uuid). When the in-memory session belongs to
     the uploader and has a final text, it calls
     `createVoiceNote({ ..., live: { transcript, proposals, sessionId } })`. In one transaction, this inserts the note
     with `body = transcript`, `transcriptStatus = 'done'`, `extractionStatus = proposals.length ? 'proposed' : 'none'`
     and `extractionVersion = 1`, inserts the `voice_proposal` rows, and sets `live_session.note_id`.
   - If the live state is missing, or the final run failed, it does today's path instead: `queueTranscription`, or
     `extractionStatus 'pending'` with the transcript, plus `queueExtraction`.
   - No batch STT call is made for live notes.
   - The live panel then calls `GET /api/voice/live/[id]/review` (`memberForRead`) →
     `{ noteId, version, proposals, options }`, using `noteProposals` (`src/lib/extraction/read.ts:6`) and a new
     `recordOptions()` that replaces the duplicated option builders at `src/app/(app)/voice/page.tsx:33-37` and
     `src/components/timeline.tsx:49-54`. It renders `<ProposalsPanel>`
     (`src/components/proposals/proposals-panel.tsx:15`) unchanged.
   - If the upload is still queued (offline), the panel says "Saved on this device, you can review it once uploaded"
     (existing 005 wording).
6. **Not a note**:
   - `navigate`/`search` → `router.push(href)` (the server-built path) and one announcement.
   - `question` → answer card with links.
   - `unsupported` → help card.
   - All three keep the recorded Blob in memory until the panel closes, for "Save as note instead". That action calls
     `POST /api/voice/live/[id]/as-note` to set `outcome = 'note'`, then uploads like step 5 with the transcript but
     without proposals; the 006 worker extracts.
   - Closing the panel discards the Blob (`outcome` stays, no note).

## Live protocol v1 (browser ↔ relay; the client maps ElevenLabs frames onto the same events)

All text frames are JSON, parsed with zod on the receiving side. Unknown `type` → ignored by the browser, close 1008 by
the relay.

| Direction | Frame | Rules |
|---|---|---|
| browser → relay | `{"type":"auth","v":1,"ticket":"<43 base64url chars>"}` | First frame, within 5 s of the upgrade, ≤ 512 bytes; anything else first → close 1008 `auth_failed` |
| browser → relay | binary PCM16LE mono 16 kHz | After `ready` only; even length, 2–6 400 bytes; ≤ 64 KiB/s and ≤ 50 frames/s over 2 s |
| browser → relay | `{"type":"commit"}` | Final commit; relay sends `input_audio_chunk` with empty audio and `commit: true` |
| browser → relay | `{"type":"stop"}` | Relay closes upstream (after the final commit is answered or 3 s), then closes 1000 |
| relay → browser | `{"type":"ready","sessionId","maxSeconds"}` | After ticket consume + upstream `session_started`; `maxSeconds` = reserved |
| relay → browser | `{"type":"partial","text"}` / `{"type":"committed","text"}` | From upstream `partial_transcript` / `committed_transcript` (`text` ≤ 10 000 chars) |
| relay → browser | `{"type":"limit"}` | Reserved cap reached; close 1000 follows |
| relay → browser | `{"type":"error","code"}` | `auth_failed`, `bad_frame`, `rate_exceeded`, `idle`, `upstream_unavailable`, `upstream_refused`, `quota_exceeded`, `rate_limited`, `access_denied`, `server_restart`; close follows (1008 for client faults, 1011 for upstream, 1012 for restart) |

Upstream mapping (relay → OpenRouter, research.md):

- HTTP 402 → `quota_exceeded`, 403 → `access_denied`, 429 or 1006 during the handshake → `rate_limited`/`upstream_unavailable`.
- Close 1008 `budget_exhausted`/`reservation_expired` → `quota_exceeded`; 1011/1012 → `upstream_unavailable`/`server_restart`.
- Scribe `session_time_limit_exceeded` or OpenRouter `max_session_duration` → `limit`.
- Any other Scribe error or `{message_type:"error"}` → `upstream_refused`.

## Relay (`src/relay/`)

- **`index.ts`** (entry, ~150 lines):
  - `http.createServer` with `headersTimeout`/`requestTimeout` 10 s. `GET /health` → 200 for the compose
    healthcheck; everything else 404.
  - `new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false })`.
  - `server.on("upgrade")` accepts only `pathname === "/live"` and an exact `Origin` equal to the `BETTER_AUTH_URL`
    origin (SR-011). It refuses with 403 when 20 sockets are unauthenticated or 50 are open in total (SR-012). Then
    `handleUpgrade`.
  - Per socket, `session.ts` drives the state machine.
  - SIGTERM: send `error: server_restart` and close 1012 to every socket, close upstreams, exit after 2 s.
- **`ticket.ts`**:
  - `hashTicket(t)` (SHA-256, base64url);
  - `ticketSchema` (43 base64url chars);
  - `consumeTicket(ticket)`: one statement, wrapped in `withoutQueryValues`:
    `update live_session s set ticket_hash = null, connected_at = now() from "user" u where s.ticket_hash = $1 and
    s.ticket_expires_at > now() and s.ended_at is null and s.connected_at is null and u.id = s.member_id and
    u.deactivated_at is null returning s.id, s.member_id, s.reserved_seconds, s.language`;
  - also enforces ≤ 2 authenticated sockets per member (an in-process counter).
- **`session.ts`**: the state machine for one connection (`await_auth → connecting_upstream → live → closing`). The
  upstream:
  - `new WebSocket(realtimeUrl("openrouter") + "?model=elevenlabs/scribe-v3-live&audio_format=pcm_16000&language_code=" +
    language + "&commit_strategy=vad", { headers: { Authorization: "Bearer " + key }, perMessageDeflate: false,
    maxPayload: 65536, handshakeTimeout: 10_000 })`;
  - the key comes from `providerKey("openrouter")` (`src/lib/ai/settings.ts:61`) and is held only in this closure;
  - binary frames → `{ message_type: "input_audio_chunk", audio_base_64, commit: false, sample_rate: 16000 }`; the
    relay never sends `update_keyterms` (it ends Scribe sessions on OpenRouter, research.md).

  Rate limiting is a token bucket on bytes and frames. A cap timer (`reserved_seconds` from `ready`) sends `limit` and
  closes. An idle timer (15 s without a frame either way) closes. Backpressure: `bufferedAmount` > 256 KiB on either
  socket → close `buffer_overflow`.

  On close, it writes `measured_seconds = min(reserved, ceil(seconds from ready to close))` and
  `last_seen_at = now()`, and logs `live-relay <sessionId> <reason> <seconds>s` (no content).
- **`protocol.ts`** (shared with `src/components/recorder/live.ts`): zod schemas and TypeScript types of the v1 frames,
  the error codes and the frame limits. One source for both sides.
- **ZDR check (SR-015)**:
  - before connecting upstream, `zdrAllowed()` (in `src/lib/live/settings.ts`, shared with the mint route) reads
    `GET /api/v1/endpoints/zdr` through `aiRequest`, cached 10 min per process, and looks for
    `elevenlabs/scribe-v3-live`;
  - or it passes because `live_voice.allowNonZdr` is true;
  - not allowed → `error: access_denied`.

  The setting value `{ minutesPerDay, allowNonZdr? }` is written only by the FR-018 notice's explicit opt-in.
  `shortcut: if T001 shows realtime endpoints are never listed, the gate reduces to allowNonZdr only.`
- **Build and run**:
  - `package.json` `build:server` adds `relay=src/relay/index.ts` (same esbuild flags);
  - the `Dockerfile` copies `dist/relay.mjs`;
  - `compose.yaml` adds the service `relay` (`build: .`, `command: ["node", "relay.mjs"]`, `environment: *app-env`,
    `PORT: 3008`, healthcheck `fetch('http://127.0.0.1:3008/health')`, `depends_on: web healthy`, restart);
  - production routing of `https://<domain>/live` to `relay:3008` uses Coolify's per-service domain with a path, or
    explicit Traefik labels (research.md, T028);
  - `compose.dev.yaml` adds `relay` with `*local-env` and `127.0.0.1:3008:3008`, and the web env
    `LIVE_RELAY_URL: ws://localhost:3008/live`.

## Server modules

- `src/lib/live/settings.ts`: `LIVE_DEFAULT_MINUTES` (60 if T001 shows live transcripts can be deleted from the
  ElevenLabs history, else 0, with `liveRetentionNotice = true` rendering the FR-018 notice in Integrations).
  `liveVoiceSetting()`, `saveLiveVoiceSetting(minutes, memberId)`, following
  `recordingRetention`/`saveRecordingRetention` (`src/lib/voice-notes.ts:238-258`) with the account event
  `live_voice_saved`. Also `secondsLeftToday(memberId, now)`: one `sum(coalesce(charged_seconds, least(reserved_seconds,
  extract(epoch from last_seen_at - started_at)::int + 60)))` over today's Warsaw day (`warsawToday`,
  `src/lib/warsaw.ts:5`).
- `src/lib/live/sessions.ts`:
  - The in-memory map `sessionId → { memberId, parent, aliases, proposals (keyed), lastText, runs, lastRunAt, inFlight:
    Promise | null, final: { text, proposals } | null, expiresAt }`.
  - Capped at 200 entries and swept on access, 30 min after the last activity.
    `shortcut: in-memory, correct for the single web container (same as rate-limit.ts); move to Postgres if web scales
    out.`
  - Also holds `startSession`, `runLive`, `finishSession`, `takeFinal(sessionId, memberId)` (awaits `inFlight`) and the
    charging clamp.
- `src/lib/live/schema.ts`: `liveAnswerSchema`.
  - The 006 proposal union (from the same builder 007/008 extend in `src/lib/extraction/schema.ts`) with
    `key: z.string().max(4).nullable()` added to each member.
  - Plus `intent: z.enum(["note","navigate","search","question","unsupported"])`.
  - Plus `navigate: { target: refs, page: z.enum(PAGES).nullable() } | null`.
  - Plus `search: { text: string ≤ 100, list: z.enum(["people","companies","deals","tasks"]) } | null`.
  - Plus `question: z.union([...one strictObject per named query with enum/alias args]) | null`.
  - Strict-mode rules from 006 research apply (nullable for absent fields, one-value enums, no length keywords).
- `src/lib/live/prompt.ts`: `liveMessages(text, context, previous, now)` reuses `extractionMessages`
  (`src/lib/extraction/prompt.ts:32`). It adds to the system prompt:
  - the speaker may still be talking;
  - keep keys;
  - return the full list;
  - the intent rules with the page, list and query enums described;
  - commands are short.

  The previous proposals go into the user message as data lines (`K1: create_deal title=… amount=…`, through the same
  `plain()`), before `<transcript>`. Order: system, records, previous proposals, transcript (cache-friendly prefix,
  research.md).
- `src/lib/live/keys.ts`: `assignKeys(previous, next)`:
  - a key from the answer is kept if it exists in `previous` with the same kind;
  - otherwise a new `K<n>` is assigned (n monotonic per session);
  - previous keys absent from the answer are withdrawn.

  Pure function, unit-tested.
- `src/lib/live/intent.ts`:
  - `resolveIntent(answer, context, text, durationS)`: applies the FR-016 guard (≤ 30 words, ≤ 30 s, no proposals other
    than `add_note`), maps aliases to ids and builds hrefs from
    `ROUTES = { person: "/people/", company: "/companies/", deal: "/deals/" }` and the fixed page map (`/`, `/tasks`,
    `/deals`, `/people`, `/companies`, `/voice`, `/integrations`, `/team`, `/account`).
  - Search href: `/<list>?q=<encodeURIComponent(text)>` (the existing `q` of `src/components/list-search.tsx:14`).
- `src/lib/live/queries.ts`: the five named queries (FR-015), each its own fixed read-only Drizzle select with
  `limit(10)`, wrapped in `withoutQueryValues`. They are deliberately not built on `listDeals`/`listTasks`, whose
  signatures 009 replaces. Date windows come from `warsawToday`/`addDays` (`src/lib/warsaw.ts:5,9`).
  - `open_deals` filters by 008 `stage_id`/kind `open` and company/person id.
  - `deals_closing` uses `expected_close` windows.
  - `my_tasks` selects `task` where `assignee_id = member`, `done_at is null` and `due_date` falls in the window
    (today, tomorrow, this week, overdue, all open).
  - `last_contact` takes the newest `note` by parent id with `kind in ('note','voice')`, so 012's `analysis` notes
    never count as contact, plus the open task count.
  - `won_lost` filters by stage kind and closed date window.

  Each returns `{ key: "answers.<query>", values, links: [{ href, label }] }`; totals are grouped per currency
  (`src/lib/money.ts` formatting on the client).

## Routes

| Route | Auth | Limits | Purpose |
|---|---|---|---|
| `POST /api/voice/live` | `memberForRequest` | 30/10 min/member | open session; mint an ElevenLabs token (path a) or a relay ticket (path b) (SR-001, SR-010) |
| `POST /api/voice/live/[id]/extract` | `memberForRequest` + owner | 60/10 min/member, FR-010 bounds, body ≤ 64 KB (text ≤ 20 000 chars) | incremental run |
| `POST /api/voice/live/[id]/finish` | `memberForRequest` + owner | once per session | final run, charge, intent result |
| `POST /api/voice/live/[id]/as-note` | `memberForRequest` + owner | once | rescue a non-note result as a note |
| `GET /api/voice/live/[id]/review` | `memberForRead` + owner | — | 006 review data for the saved note |

All routes use zod bodies, answer `{ ok:false, error }` codes like `src/app/api/voice-notes/route.ts:25`, and never log
text.

## Files to touch

| File | Change | Reuse |
|---|---|---|
| `src/db/schema.ts` (`:29`, `:328`) | `live_session`, `live_voice` setting, `live_voice_saved` event | existing check-list pattern `:343` |
| `drizzle/00xx_live_voice.sql` + meta | generated + custom constraint SQL | `0008_voice_to_crm.sql` style |
| `src/lib/ai/providers.ts:9,31-43` | `realtimeUrl("elevenlabs", eu)` from `DEFAULT_BASES` (https→wss) and `realtimeUrl("openrouter")` = `wss://openrouter.ai/api/alpha/realtime`, derived from the OpenRouter base (test: `ws://fake-ai:3006/openrouter/api/alpha/realtime`, already pinned to `AI_TEST_HOST`); `resolveBases` accepts optional `ELEVENLABS_REALTIME_URL` only with `AI_TEST_HOST` and a loopback host | `aiRequest` `:71` for the mint and the ZDR list |
| `src/relay/{index,session,ticket,protocol}.ts` | the relay (plan "Relay") | `providerKey` `settings.ts:61`, `db`, `withoutQueryValues`, `realtimeUrl` |
| `package.json` | `ws` 8.23.3 in `dependencies`, `@types/ws` in devDependencies; `build:server` adds `relay=src/relay/index.ts` | existing esbuild command `:10` |
| `Dockerfile:21` | copy `dist/relay.mjs` | — |
| `compose.yaml` | service `relay` (same image, `command: ["node", "relay.mjs"]`, healthcheck, port 3008 internal) | `worker` service pattern |
| `compose.dev.yaml` | `relay` with `*local-env`, `127.0.0.1:3008:3008`; web `LIVE_RELAY_URL: ws://localhost:3008/live` | `fake-ai`/`web` blocks |
| `src/lib/voice-notes.ts:30,156` | `createVoiceNote` takes optional `live`; export `recentNames` | insert/transaction as is |
| `src/app/api/voice-notes/route.ts:13-22,48-55` | optional `liveSessionId`; `takeFinal` before `createVoiceNote`; skip `queueTranscription` for live notes; `queueExtraction` when the final run failed | `src/lib/queue.ts:39` |
| `src/app/api/voice/live/**/route.ts` | 5 routes above | `api-auth.ts`, `rate-limit.ts:10` |
| `src/lib/live/{settings,sessions,schema,prompt,keys,intent,queries}.ts` | new (above) | `extraction/*`, `ai/chat.ts` |
| `src/lib/extraction/read.ts` | `recordOptions()`; callers `voice/page.tsx:33-37`, `timeline.tsx:49-54` switch to it | — |
| `src/proxy.ts:26` | `connect-src 'self' wss://api.elevenlabs.io wss://api.eu.residency.elevenlabs.io <relay origin>` (+ test origins, SR-007) | `contentSecurityPolicy` signature stays |
| `src/proxy.test.ts` | assert exact origins | — |
| `public/audio-worklet.js` | AudioWorkletProcessor: downsample to 16 kHz, Int16 frames of 1 600 samples posted to the main thread | — |
| `src/components/recorder/recorder.tsx` | live mode in `start`/`finish`/`save`, interrupt closes the socket (`:174-181`), meter writes `--level` (`:187-195`), renders `LivePanel` | all existing states and limits |
| `src/components/recorder/live.ts` | `openLive(mint, stream, audio)`: worklet + pre-ready buffer + one of two transports (`elevenlabs`, `relay`) emitting protocol-v1 events + extract scheduling; returns `{ stop(): Promise<{ text, audioSeconds }>, close() }` and emits state | `src/relay/protocol.ts` schemas |
| `src/components/recorder/live-panel.tsx` | panel: orb, transcript (partial/committed), proposals by key, result cards, 006 review | `ProposalsPanel`, `subject()` from `proposal-row.tsx:41`, `glass-float`, `Button` |
| `src/components/recorder/queue.ts:8,79-87` | `liveSessionId?` on `Pending` and in the form | — |
| `src/app/(app)/integrations/page.tsx` + `live-voice-form.tsx` + `actions.ts` | "Live voice" section: the active path (a/b), the minutes form, the gate notice with the explicit `allowNonZdr` opt-in for path (b), the balance hint ($0.50 hold per session), `saveLiveVoiceAction` | `retention-form.tsx`, `saveRetentionAction` `actions.ts:99` |
| `src/app/globals.css`, `src/app/motion.css` | mirror the design-system orb and partial-text classes | — |
| `../design-system/{DESIGN.md §7, css/motion.css}` | orb pattern (`voice-orb`, `--level`) and `text-partial` | constitution VI |
| `messages/{pl,en}.json` | `voice.live.*`, `voice.answers.*`, `integrations.live.*`, `errors.live_*` | — |
| `src/worker/index.ts:53-56` | delete `live_session` older than 90 days | — |
| `e2e/fake-ai/server.mjs` | token endpoint, WebSocket upgrade for both realtime paths, `POST /__live` script control, ZDR list, live chat scripts | existing log and scripts |
| `compose.dev.yaml:46-50` | `ELEVENLABS_REALTIME_URL: ws://localhost:3006/elevenlabs` on web | — |
| `e2e/playwright.config.ts:5,27` | `live-voice` project with `dependencies: ["voice-crm"]` (chain `voice-crm → live-voice`; 012 and 013 chain after it), fake microphone; add to `SETTINGS_SPECS`; never parallel with other settings-changing projects | — |
| `e2e/live-voice.spec.ts` | new | `fixtures.ts`, helpers of `voice-to-crm.spec.ts` |
| `.env.example` | `ELEVENLABS_REALTIME_URL` (test hook, local only), `LIVE_RELAY_URL` (optional; default `wss://<BETTER_AUTH_URL host>/live`) | — |
| `AGENTS.md` | layout (`src/relay`), ports (relay 3008), commands (`dist/relay.mjs`) | — |

## Client design

- **State machine** in `VoiceControls`: `idle → starting → recording(live | batch) → finishing → saving → result → idle`.
  Live is a property of the recording, so a fallback only flips `live` to false.
- **Rendering cost**: partial messages arrive several times per second. They are written to a ref and flushed to state at
  most once per animation frame, alongside the existing meter loop, so React does not re-render per message.
- **Proposal list**: keyed by `key`. React keeps rows by key; the `animate-pop` class applies only on first mount. A row
  whose `values` changed gets `flash` via a `data-changed` attribute that changes with the value hash. Withdrawn rows stay
  for one `--dur-micro` with `opacity: 0`, then are removed.
- **Orb**: `<span class="voice-orb" style="--level: …">`. CSS:
  - `scale: calc(1 + var(--level) * .35)`, `transition: scale var(--dur-micro) linear`;
  - a mint `--brand` fill with a soft ring (`box-shadow` colour mix) whose opacity follows `--level`;
  - `@media (prefers-reduced-motion: reduce)` hides it and shows the existing bar (`recorder.tsx:241-243`).
  - No keyframes besides the existing `animate-live` dot.
- **Transcript**: `<p>` with committed text followed by `<span class="text-partial">` (muted foreground, no italics,
  contrast ≥ 4.5:1 on Float per DESIGN.md §10). Auto-scrolls only while the member has not scrolled up.
- **Panel landmarks**: `role="region"` labelled "Live transcript" (not modal), the transcript `aria-live="off"`, and the
  existing polite `<p>` at `recorder.tsx:227` used for FR-023 messages.

## Fake provider and e2e

`e2e/fake-ai/server.mjs` (plain Node, no packages). The fake refuses keyless calls (the check right after `/__log` in
its request handler), but neither the browser socket nor the test control carries a provider key. So `POST /__live`
and the ElevenLabs WebSocket `upgrade` are routed before the key check, like `/__log`. The token mint carries
`xi-api-key` from the server and keeps the key check. The OpenRouter realtime upgrade checks `Authorization: Bearer` on
the upgrade itself, as OpenRouter does: keys starting with `bad` → 401, `noaccess` → 403, `broke` → 402, before the
upgrade.

- `POST /elevenlabs/v1/single-use-token/realtime_scribe` → `{ token: "sutkn_<n>" }`. It remembers the token and logs
  `max_session_duration_seconds`.
- `server.on("upgrade")` for `/elevenlabs/v1/speech-to-text/realtime`:
  - Handshake: SHA-1 of the key plus the RFC 6455 GUID.
  - A minimal frame reader (masked client frames, 7/16/64-bit lengths, text, close, ping) and a writer (unmasked text).
  - Unknown or reused token → `auth_error` and close.
  - Otherwise `session_started`; after every 4 audio chunks the next scripted word as `partial_transcript`; at each
    scripted segment end a `committed_transcript`; `commit: true` commits the rest.
  - The log records model, language, commit strategy, chunk count and keyterm count, never audio.
- `server.on("upgrade")` for `/openrouter/api/alpha/realtime?model=elevenlabs/scribe-v3-live&…` (the relay's upstream):
  - the same frame code and scripts;
  - `session_started` after a configurable delay (script option `readyDelayMs`, 2 000 in the SC-008 test);
  - an `update_keyterms` frame ends the session (as OpenRouter documents), so a relay that forwards it fails the e2e;
  - the log records `model`, the query parameters, `keyed` and the chunk count.
- `GET /openrouter/api/v1/endpoints/zdr` → a list containing `elevenlabs/scribe-v3-live`, unless `/__live` sets
  `zdr: false`.
- `POST /__live { script }` selects the script: `acme3` (three segments, then a correction), `navigate`
  (`Pokaż Acme <tag>`), `question` (`Ile mam otwartych szans w negocjacjach?`), `reminder`, `drop` (close the socket after
  the first segment), `limit` (`session_time_limit_exceeded` after the first segment).
- The chat endpoint recognises the live system prompt. It answers with keys taken from the `K<n>:` lines in the prompt,
  so the e2e can prove identity is stable: deal `null` → `K1` with amount 24000 → `K1` with 26000.

`e2e/live-voice.spec.ts` (project `live-voice`, serial, fake microphone), scenarios:

1. Words appear before Stop (partial then committed style); proposals pop in before Stop; the deal row keeps its key
   while its amount changes (a single row); Stop → the 006 review in the panel → untick the task → Confirm → the deal
   exists, and the note on the company timeline has the live transcript; the fake log shows no batch STT request and a
   token minted with `max_session_duration_seconds` ≤ 600.
2. Navigation: "Pokaż Acme" → the company page opens; no voice note row for the member.
3. Question: seeded deals in Negocjacje → the answer shows the count and the links; no note.
4. Reminder → a task proposal → Confirm → the task exists with its due date.
5. Socket dropped mid-recording → notice, recording continues → the note is transcribed by batch (fake STT) and gets
   006 proposals.
6. Limit: set minutes to 1 in Integrations (audited) and seed usage → the next recording is batch with the used-up
   notice; the token endpoint is not called.
7. Accessibility: partial words are not in a live region; the polite region holds the start and summary messages; axe
   in light and dark with the panel open; with `reducedMotion: "reduce"` the orb is hidden and the bar is shown.
8. Relay path (only an OpenRouter key; speech function `openrouter`):
   - the `acme3` script over the relay: words and proposals appear, and the note is saved with the live transcript;
   - the fake log shows one keyed upstream connect with `model=elevenlabs/scribe-v3-live`, no `keyterms` and no
     `update_keyterms`;
   - `readyDelayMs: 2000`: the first scripted words still arrive (pre-ready buffer, SC-008);
   - `drop` → batch fallback with the note transcribed;
   - key `noaccess…` → 403 → batch with the "not available for this OpenRouter account" notice;
   - `zdr: false` without opt-in → batch with the gate notice; after the opt-in in Integrations → live;
   - minutes so low that `reserved` is 6 s → `limit` after ~6 s and `measured_seconds` ≤ 6 on the row.

## Test plan (unit and db)

- `src/lib/live/keys.test.ts`: kept, new, withdrawn and kind-changed keys; monotonic numbering.
- `src/lib/live/intent.test.ts`: the FR-016 guard (word count, duration, proposals); alias → href only for known
  aliases; page and list enums; search text encoding; unknown alias → `unsupported`.
- `src/lib/live/schema.test.ts`: the strict JSON schema has no length keywords; an extra intent or query name is rejected.
- `src/lib/live/sessions.test.ts`: FR-010 bounds (`too_soon`, `too_many`, in-flight), map cap and expiry, the charging
  clamp, owner mismatch.
- `src/lib/live/prompt.test.ts`: previous proposals and the transcript are delimited and stripped of `<>`; aliases stay
  stable across runs; no emails or phones unless spoken (006 rule).
- `src/lib/ai/providers.test.ts`: the `ELEVENLABS_REALTIME_URL` rules (needs `AI_TEST_HOST`, loopback only);
  `realtimeUrl` per region.
- `src/proxy.test.ts`: exact `connect-src` origins; the test origin only under the hook.
- `src/lib/live/live.db.test.ts`: `secondsLeftToday` across the Warsaw midnight, with unfinished sessions; the mint
  refuses at 0; `createVoiceNote` with `live` stores the transcript, the proposals and `note_id` in one transaction; the
  upload without live state takes the 005 path; each named query on seeded data (stage filter, totals per currency, cap
  10, ambiguous alias).
- `src/relay/ticket.test.ts`: ticket format and schema; the hash is deterministic and never equal to the ticket;
  malformed tickets are rejected before any query.
- `src/relay/session.test.ts` (fake sockets, fake timers): auth deadline 5 s; non-auth first frame → 1008; oversized,
  odd-length or text-instead-of-binary frames → 1008 `bad_frame`; byte and frame rate limits → `rate_exceeded`; idle
  15 s; the cap timer sends `limit`; backpressure close; upstream close codes and HTTP statuses map to the v1 codes;
  no `update_keyterms` is ever sent upstream; upstream text over 10 000 chars is dropped; the log line has no content
  (asserted on the captured console).
- `src/relay/index.test.ts`: upgrade refused for a wrong `Origin`, a wrong path, and over the unauthenticated or total
  socket caps (real `http` server on port 0, `ws` client).
- `src/relay/relay.db.test.ts`: `consumeTicket` succeeds once and only once under two concurrent calls; refused when
  expired, when the session has ended, or when the member is deactivated; `measured_seconds` is written and used by
  `secondsLeftToday`.
- `src/components/recorder/live.test.ts`: the pre-ready buffer keeps ≤ 10 s in order and flushes on `ready`; the
  ElevenLabs transport maps frames to v1 events; the timeouts are 5 s and 10 s.
- `src/components/recorder/worklet.test.ts`: loads `public/audio-worklet.js` with stub globals
  (`AudioWorkletProcessor`, `registerProcessor`, `sampleRate` 48 000 and 44 100). It drives `process()` with a known sine
  and checks 16 kHz Int16 frames of 1 600 samples (length, clipping, frequency kept) without duplicating the code.

## Ponytail: every addition tied to a requirement

| Addition | Requirement | Why nothing smaller works |
|---|---|---|
| `live_session` table | FR-019, SR-001 (usage per day, mint count) | Usage must survive restarts and be summed per Warsaw day; the in-memory rate limiter resets on deploy |
| `live_voice` setting + audit event | FR-018 | Same pattern as recording retention |
| In-memory session map | FR-004, FR-008, FR-010 | Keys, aliases and the final text are needed only for minutes; persisting transcripts would add personal data at rest |
| 5 route handlers | FR-001, FR-007, FR-004, FR-016, FR-011 | Server Actions serialise per tab and would block the page during runs |
| `liveAnswerSchema`, `intent.ts`, `queries.ts` | FR-012–FR-016, SR-003, SR-004 | The allow-list must be code |
| `keys.ts` | FR-008, FR-009 | Stable identity is the owner's requirement |
| Worklet file | FR-002 | MediaRecorder cannot emit PCM; ScriptProcessorNode only as the T002 fallback |
| `recordOptions()` | FR-011 | Replaces two duplicates and serves the review route |
| Fake WebSocket in `server.mjs` | Acceptance (e2e) | No packages in the fake container |
| Relay process `src/relay/` + compose service | FR-025–FR-027, owner decision 2 | OpenRouter Realtime is server-side only; Next.js route handlers cannot take WebSocket upgrades; a separate process isolates failures (SR-016) |
| Ticket columns on `live_session` (not a table) | SR-010 | One row per session already exists; consume-once is one `update` |
| `protocol.ts` shared by client and relay | FR-026 | One schema for both ends instead of two copies |
| `ws` (only new runtime package) | FR-025, SR-012 | Hardened server framing, limits and upstream client (research.md) |

Skipped on purpose: LLM streaming, relaying path (a) too, a second realtime model, TTS answers, ⌘K palette, command
history, team usage view, custom-field questions (spec Open questions).

## Complexity tracking

| Deviation | Justification |
|---|---|
| In-memory server state (not Postgres) | Same documented shortcut as `src/lib/rate-limit.ts`; the loss mode is a graceful fallback to 005/006 |
| Plain JS worklet in `public/` (not TypeScript) | Worklets load one standalone same-origin file; bundling it would need build config for ~30 lines |
| Third process (relay) in the deployment | Owner decision 2; OpenRouter gives no browser credentials. It uses the same image and env, and its failure degrades to batch |
