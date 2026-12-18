# Research: live voice (2026-12-18)

Sources: the research brief of `ResearchLiveVoice` (same day) plus the ElevenLabs API reference read again for this
spec. Recheck exact field names before implementing (T001). "Unverified" marks claims nobody has tested yet.

## Decision summary

| Question | Decision | Why |
|---|---|---|
| Live STT provider, path (a) | ElevenLabs Scribe v3 Live, browser → ElevenLabs directly with a single-use token, when the speech function uses ElevenLabs | Same key, DPA and Polish quality as batch; no relay |
| Live STT provider, path (b) (owner decision 2) | `elevenlabs/scribe-v3-live` through OpenRouter Realtime (alpha), browser → own relay (`wss://<app>/live`) → OpenRouter, when the speech function uses OpenRouter | OpenRouter gives no browser tokens; the owner has only an OpenRouter key |
| Relay WebSocket library | `ws` 8.23.3 (MIT, no dependencies) | An internet-facing server needs a hardened RFC 6455 implementation (below) |
| Audio capture | AudioWorklet from `/public`, downsampled to 16 kHz PCM in the worklet; MediaRecorder in parallel | Works at every device rate; the parallel recording is the fallback (SR-009) |
| Segmentation | `commit_strategy=vad`, manual commit on Stop | Committed segments drive incremental proposals |
| Keyterms | `update_keyterms` message after `session_started` | Documented message; keeps names out of URLs and logs |
| Proposals during speech | Incremental 006 extraction on committed segments, ≥ 10 s apart, ≤ 20 runs, stable keys | Owner decision; bounded cost; no flicker |
| LLM streaming (SSE) | Not used | Incremental runs already show proposals early; saves a streaming parser |
| Answers to questions | Named queries + translated templates | No CRM results to the LLM, no invented numbers |
| Packages | `ws` for the relay only | Browser: native WebSocket, AudioWorklet, CSS; `motion` not needed |

## ElevenLabs realtime speech-to-text

Source: https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime (AsyncAPI, read 2026-12-18).

- Endpoint `GET wss://api.elevenlabs.io/v1/speech-to-text/realtime`; EU residency `wss://api.eu.residency.elevenlabs.io/`
  (also US, India, Singapore hosts). Auth: `xi-api-key` header (server only) or `token` query parameter from the
  single-use token endpoint ("use tokens if you want to transcribe audio from the client side").
- `model_id`: `scribe_v2_realtime` (default) or `scribe_v3_live`.
- Query parameters used here: `model_id`, `token`, `audio_format=pcm_16000` (enum pcm_8000…pcm_48000, ulaw_8000; default
  pcm_16000), `language_code`, `commit_strategy=vad` (enum `manual` default, `vad`, `turn_prediction` "only for models
  that predict turns"). Others exist and are left at defaults: `vad_threshold`, `vad_silence_threshold_secs`,
  `min_speech_duration_ms`, `min_silence_duration_ms`, `include_timestamps`, `keyterms` (array), `no_verbatim`,
  `diarize`, `entity_detection`/`entity_redaction`, `keepalive_interval_ms`, `enable_logging` (default `true`).
- Client → server: `input_audio_chunk` `{ message_type, audio_base_64, commit, sample_rate, previous_text? }`
  (`previous_text` only with the first chunk); `update_keyterms` `{ message_type, keyterms }`, answered with
  `keyterms_updated` or `keyterms_update_rejected` (`too_many_terms`, `too_many_characters`, `invalid_keyterm`).
- Server → client: `session_started` (`session_id`, `config`), `partial_transcript` (`text`), `committed_transcript`
  (`text`), `committed_transcript_with_timestamps`, `eager_end_of_turn`/`turn_resumed` (turn prediction only),
  `diarized_transcript` (with `diarize`), `warning`, and errors: `error`, `auth_error`, `quota_exceeded`,
  `commit_throttled`, `unaccepted_terms`, `rate_limited`, `queue_overflow`, `resource_exhausted`,
  `session_time_limit_exceeded`, `input_error`, `invalid_request`, `chunk_size_exceeded`,
  `insufficient_audio_activity`, `transcriber_error`. → The client treats `session_time_limit_exceeded` as FR-006 (cap
  reached), every other error as FR-005 (fallback), and ignores unknown types (SR-008).
- `diarize` exists for realtime: relevant to 012 (call recordings), not used here.

### Single-use tokens

Source: https://elevenlabs.io/docs/api-reference/tokens/create (read 2026-12-18).

- `POST /v1/single-use-token/realtime_scribe` on the same hosts (EU residency available), optional query
  `max_session_duration_seconds` ("closes the realtime transcription session opened with this token after this many
  seconds; only for realtime_scribe tokens"). Answer `{ "token": "sutkn_…" }`: "expires after 15 minutes. Will be consumed
  on use."
- The token does not bind query parameters: the holder chooses model, features and logging (AC-3). The only server-side
  bound is the session duration → always set (SR-001).
- Soniox temporary keys bind more (`single_use`, `max_session_duration_seconds`, `client_reference_id`;
  https://soniox.com/docs/guides/temporary-api-keys) but would be a third provider and a new DPA (brief).

### Price and retention

- Scribe v3 Live ≈ $0.22 per hour (https://elevenlabs.io/pricing/api, per the brief): a 10 s command ≈ $0.0006, a
  60-minute daily allowance ≈ $0.22 per member per day. The LLM runs dominate (SC-004).
- `enable_logging=false` (zero retention) is Enterprise-only (`specs/005-voice-notes/research.md:15-25`). Batch notes
  delete the account-history transcript by `transcription_id` (`src/lib/ai/transcribe.ts:58-72`). **Unverified**: whether
  realtime sessions create history items and whether `DELETE /v1/speech-to-text/transcripts/{id}` accepts a realtime
  `session_id`. T001 checks this with a real key and is a gate (spec FR-018): if not deletable, live voice ships off by
  default (`LIVE_DEFAULT_MINUTES = 0`) with a notice in Integrations, and the owner switches it on. If deletable, the
  finish endpoint deletes it best effort like
  `forgetTranscript`; if not, Integrations' privacy text says so (AC-13).

## Browser audio

- Both paths take the same 16 kHz PCM16 frames from the worklet. Path (a) base64-encodes them into `input_audio_chunk`
  in the browser. Path (b) sends them as binary WebSocket frames, and the relay base64-encodes them upstream: about 33 %
  less upload than JSON+base64 from a phone.
- AudioWorklet module from a same-origin file: CSP3 classifies the fetch as destination `audioworklet`, governed by
  `script-src-elem` → `script-src` (https://www.w3.org/TR/CSP3/#effective-directive-for-a-request; summarised at
  https://voiceinput.dev/docs/content-security-policy). Hydrophone's `script-src` is `'self' 'nonce-…' 'strict-dynamic'`
  (`src/proxy.ts:22`); under `'strict-dynamic'` `'self'` is ignored, but CSP3's pre-request check allows requests whose
  parser metadata is not "parser-inserted", which a worklet module fetch is not. **Unverified in browsers** → T002 spike
  in Chrome, Safari and Firefox. Fallback if blocked: `ScriptProcessorNode` (deprecated but universally available, no
  module fetch) behind the same interface; never `blob:` in `script-src` (SR-007).
- Firefox refused `createMediaStreamSource` into an `AudioContext` created with a different `sampleRate`
  (https://bugzilla.mozilla.org/show_bug.cgi?id=1725336, duplicate of
  https://bugzilla.mozilla.org/show_bug.cgi?id=1674892). → Create the context at the device rate and downsample to
  16 kHz in the worklet (linear interpolation, ~10 lines); send `sample_rate: 16000`.
- The existing level meter (`src/components/recorder/recorder.tsx:187-195`, AnalyserNode RMS) drives the orb through a CSS
  custom property; no second analyser.
- Web Speech API rejected: Chrome sends audio to Google, Safari to Apple, Firefox has none
  (https://textintoaudio.com/speech-recognition-browser-support, third-party) → audio to an unconfigured processor,
  against constitution V.

## Incremental extraction cost

- Each run re-sends the system prompt, the record list and the transcript so far. OpenRouter keeps routing to the same
  provider endpoint after a cached request ("provider sticky routing") and most providers cache prompt prefixes
  automatically (https://openrouter.ai/docs/guides/features/prompt-caching); cache reads cost 0.1–0.5× input
  (https://openrouter.ai/blog/prompt-caching-sticky-routing/). Gemini 2.5+ caches implicitly
  (https://ai.google.dev/gemini-api/docs/generate-content/caching). → Prompt order: system prompt, stable record list
  (aliases append-only within a session), previous proposals, transcript last, so consecutive runs share the longest
  prefix. Savings are not guaranteed ("no cost saving guarantee" for implicit caching); SC-004 measures.
- The brief's alternative (one streamed extraction after release, OpenRouter structured-output streaming,
  https://openrouter.ai/docs/guides/features/structured-outputs#streaming-with-structured-outputs) is cheaper but
  shows nothing during speech; the owner chose proposals during speech. Streaming is not added on top: the final run
  after Stop usually changes little because earlier runs covered most segments.
- Bounds chosen: ≥ 10 s between run starts, ≤ 20 runs before Stop, one final run only if the text changed. A 2-minute
  note → about 6–8 runs.

## OpenRouter Realtime (alpha), path (b)

Primary source: https://openrouter.ai/docs/guides/overview/multimodal/realtime (same text as
https://github.com/OpenRouterTeam/docs/blob/main/guides/overview/multimodal/realtime.mdx), read 2026-12-18. Model page:
https://openrouter.ai/elevenlabs/scribe-v3-live (llms.txt variant). The API is alpha: "endpoint path, event schema,
supported models, pricing, and limits can change without notice". The relay pins what is listed here, and T001
re-reads it.

- **Endpoint and auth**:
  - The endpoint is `wss://openrouter.ai/api/alpha/realtime?model=<slug>`, authenticated with
    `Authorization: Bearer <key>` on the upgrade.
  - "Connections are server-side only for now: browser client secrets are not available during the alpha. Never put
    your API key in client code" → relay required.
  - An optional JSON `provider` query parameter accepts only `order`, `only`, `ignore`, `allow_fallbacks` and `sort`;
    any other key gives 400. So there is **no per-request `zdr` flag** here, unlike HTTP calls (004's `ZDR`).
- **Access**: "Access can be limited to accounts that OpenRouter enables: a key without access gets HTTP 403 before the
  WebSocket opens". A third-party test on 2026-12-16 got 403 for both Scribe models on its key
  (https://news.sulat.com/2026/12/16/openrouter-realtime-audio/, not primary). **Unverified for the owner's key** → T001.
- **Region**: "Realtime runs only in the Global data region"; a key restricted to another region gets 403.
  `elevenlabs/scribe-v3-live` "is not currently available through EU in-region routing" (model page). Path (b) audio
  therefore leaves the EU region via OpenRouter; path (a) can use ElevenLabs' EU residency host.
- **Protocol for Scribe**: native, not the OpenAI Realtime schema:
  - "Send audio as `input_audio_chunk` frames and configure the session with ElevenLabs' query parameters such as
    `audio_format`, `language_code`, and `commit_strategy`."
  - "`keyterms`, `transcript_edit`, `token`, and `enable_logging` are refused, and `update_keyterms` frames end the
    session." → No keyterms on path (b), and the relay must never forward `update_keyterms`.
  - Transcript events are Scribe's own (`partial_transcript`, `committed_transcript`, …, see the ElevenLabs section
    above).
  - "Scribe sessions get Scribe's own error messages, plus a `{"message_type": "error"}` frame naming the option when
    OpenRouter rejects a client frame."
  - The same protocol and options apply to `elevenlabs/scribe-v2-realtime`.
- **Commit/VAD**: `commit_strategy` as a connection parameter (`vad` or `manual`, as in ElevenLabs' API); a manual
  commit is `input_audio_chunk` with `commit: true`. **Unverified** whether OpenRouter passes
  `vad_silence_threshold_secs` → defaults are used.
- **Lifecycle**:
  - On connect, OpenRouter authenticates, checks access, resolves the provider endpoint and places a spend hold. If a
    provider fails (502/504), it tries the next eligible endpoint before the socket opens.
  - Refusals arrive as HTTP errors before the upgrade: 400 (missing model), 402 (balance), 403 (guardrail, preset,
    access, region), 429 (connect rate or concurrent slots).
  - "Most WebSocket clients don't expose the response body of a failed upgrade, so the 429 can show up only as a failed
    handshake or a `1006` close" → the relay maps the handshake status it gets from `ws`'s `unexpected-response` event,
    and treats a 1006 as `upstream_unavailable`.
- **Keepalive**: "GPT-Live, ElevenLabs Scribe, and Inworld sessions do not get [`openrouter.keepalive`], so keep those
  sockets busy yourself". The relay streams audio continuously while recording and closes on idle anyway.
- **Errors and close codes**:
  - `client_frame_rejected` → 1008.
  - `provider_unavailable`, `relay_error`, `authorization_unavailable`, `server_restart` → session ends.
  - `idle_timeout`, `max_session_duration`, `reservation_expired`, `session_limit_reached` → session ends.
  - Close codes: 1000 (client_closed / provider_closed / idle_timeout / max_session_duration), 1008 (client_frame_rejected,
    budget_exhausted, access_revoked, rate_limited, reservation_expired), 1011 (relay_error, buffer_overflow,
    authorization_unavailable), 1012 (server_restart).
  - "Malformed JSON and a client that sends faster than the provider accepts still end the session" → the relay paces
    nothing itself but caps the inbound rate (SR-012).
- **Limits (alpha defaults)**:
  - session length 30 min (our cap is 10 min);
  - idle timeout 5 min;
  - 20 concurrent sessions per account;
  - 20 new connections per API key per minute (counts failed attempts too).
- **Billing**:
  - $0.22 per hour for `elevenlabs/scribe-v3-live` via ElevenLabs (model page, "no markup").
  - Scribe is "billed per session-hour from connect, including time with no audio" → close upstream promptly (SR-013).
  - "When a session priced by duration ends without the provider reporting its length … OpenRouter bills the elapsed
    time it measured."
- **Spend hold**:
  - "OpenRouter reserves $0.50 of your balance for each session before it opens the provider socket"; released at
    close. "Holds for all your open sessions … must fit within half your balance, up to $100, so each concurrent session
    needs about $1 of balance."
  - A connect "right after a busy session closes can therefore still return 402 until that session's spend settles".
  - Sessions can close with 1008 `budget_exhausted` or `reservation_expired`.
  - → Integrations explains that the OpenRouter balance must stay above ~$1 per member recording at once; 402 maps to
    the existing `quota_exceeded` text.
- **Data policy**:
  - "Budget limits, rate-limit guardrails, model and provider allowlists, Zero Data Retention (ZDR) and Safety Retention
    eligibility, and data-region guardrails (Global only) are enforced on realtime sessions."
  - Content-filtering guardrails, moderation plugins and required presets are refused with 403 on connect.
  - **Unverified**: whether the ElevenLabs Scribe realtime endpoint is ZDR-eligible, and whether it appears in
    `GET https://openrouter.ai/api/v1/endpoints/zdr` (used in 006 research for HTTP endpoints).
  - → T001 checks two things. First: the ZDR list, and a connect with an account set to "ZDR only". Second: whether
    ElevenLabs keeps a history item for sessions relayed by OpenRouter (the history belongs to OpenRouter's ElevenLabs
    account, not ours, so the AC-13 deletion cannot apply on path b).
  - If ZDR is not confirmed, path (b) ships behind the FR-018 gate (off by default, with a notice).
- **Mid-session authorization**: if a guardrail is added while a session runs, it closes with 1008 `access_revoked`.
  Handled like any other close (fallback).
- **Latency**: third-party measurement of socket opening: median 2.4–3.6 s across realtime models (sulat.com article
  above, not Scribe-specific). → Browser-side buffering until `ready` (FR-005, SC-008).

### Relay: `ws` vs a hand-written RFC 6455 server

- `ws` 8.23.3: MIT, no dependencies, published 2026-12-16 (`npm view ws`, 2026-12-18; older than the 24 h
  `minimumReleaseAge`). It is the de-facto Node WebSocket server and client (https://github.com/websockets/ws). It
  provides:
  - `maxPayload`;
  - `perMessageDeflate: false`;
  - `verifyClient`/`handleUpgrade` for the Origin check before the upgrade;
  - UTF-8 validation;
  - fragmentation and close-handshake handling;
  - ping/pong;
  - `bufferedAmount` for backpressure;
  - a client with custom headers (`Authorization`) and `unexpected-response` for upstream HTTP refusals.
- Node 24 ships a WebSocket **client** (undici) but no **server**. A hand-written server, like the e2e fake's minimal
  one, would have to get all of the above right on an internet-facing port. That is the security-critical part, and a
  bug there is an exploitable bug. The fake stays hand-written because it is test-only and never exposed.
- Run `pnpm audit` when it is added (T011) and in the security gate (T029); it is the only new runtime dependency of the feature.

### Production routing

- Coolify deploys the compose file. A compose service can get its own domain with a path (e.g.
  `https://crm.example.com/live`), which Coolify turns into Traefik labels routing that path prefix to the service
  port. **Unverified** for this instance (path routing plus WebSocket upgrade through Coolify's Traefik). T028 checks it
  with the owner's go-ahead. Fallback: explicit Traefik labels on the `relay` service (`Host(…) && Path(/live)`). Dev:
  `ws://localhost:3008/live` (3007 is the owner's demo).

## Alternatives considered (from the brief)

- **OpenRouter Realtime as the only path** (relay for everything): simpler client, but path (a) keeps EU residency and
  keyterms and needs no relay hop, so both are kept (owner decision 2).
- **Relay inside the Next.js server** (custom server or upgrade handling in a route): the standalone Next.js server has
  no supported WebSocket upgrade API for route handlers. A separate process also isolates failures (SR-016).
- **Browser → OpenRouter directly**: impossible without exposing the key ("browser client secrets are not available
  during the alpha").
- **Deepgram Nova-3** supports Polish (https://developers.deepgram.com/changelog, 2026-12-15); 30 s token TTL
  (https://developers.deepgram.com/guides/fundamentals/token-based-authentication). New provider and DPA; not now.
- **`motion` 15** (MIT, ~34 kB, ~6 kB with LazyMotion, https://motion.dev/docs/react-reduce-bundle-size): not needed;
  DESIGN.md §7 tokens (`animate-pop`, `flash`, `expand`, `--ease-glide`) plus one CSS variable cover it.
- **`@elevenlabs/client` / `@elevenlabs/react`**: thin wrappers over the same socket; not needed.
- **Playwright `page.routeWebSocket`** could fake the socket in the browser, but the fake provider in
  `e2e/fake-ai/server.mjs` also checks token minting, single use and the session cap, so the fake lives there.

## Accessibility notes

- Partial words are not in a live region; announce start, fallback, final summary, answer or navigation once (pattern
  of the polite region at `recorder.tsx:227`; toasts already carry `role=status`).
- Reduced motion: the global rule in DESIGN.md §7 cuts transitions; the orb is replaced by the existing level bar so
  the level information stays.

## T001 result, path (b) (2026-12-18, owner's key)

Live check from the server with the owner's OpenRouter key: `wss://openrouter.ai/api/alpha/realtime?model=elevenlabs/scribe-v3-live&audio_format=pcm_24000&language_code=pl&commit_strategy=manual`, `Authorization: Bearer` on the upgrade (Node 24 global `WebSocket` with `headers`), 16 s of Polish speech streamed in 100 ms `input_audio_chunk` frames (`audio_base_64`, `sample_rate`), then an empty chunk with `commit: true`.
- Access granted (no 403). Socket open after 3.9 s; first message `session_started` with the effective config (`timestamps_granularity: "word"`).
- `partial_transcript` about 1 s behind speech, each carrying the whole uncommitted text and `turn_probability`; Polish names, inflection and numbers in words were correct ("Łucją Kowalską z firmy Bałtyk Logistyka", "sześćdziesiąt palet").
- `committed_transcript` 0.1 s after the manual commit, word-perfect against the batch transcript of the same audio.
- Closing from the client gave close code 1000, reason `client_closed`.

Second check (2026-12-18, same key, during implementation), the relay's exact upstream parameters:
`…?model=elevenlabs/scribe-v3-live&audio_format=pcm_16000&language_code=pl&commit_strategy=vad`, 12 s of the same speech
resampled to 16 kHz (linear interpolation, as the worklet does), then 2 s of silence.
- Accepted as is: socket open after 3.9 s, `session_started` echoing `audio_format: "pcm_16000"`, `language_code: "pl"`,
  `vad_commit_strategy: true`, `vad_silence_threshold_secs: 1.5`, `vad_threshold: 0.4`.
- VAD committed on its own (one `committed_transcript`, 170 characters, about 1.5 s into the silence); 40 partials.
- `update_keyterms` is refused, but differently from the docs: an `{"message_type":"error","error":"keyterms is not
  supported on this realtime endpoint; the event was not applied and the session is still open."}` frame, and the
  session stayed open (closed by us 5 s later, 1000 `client_closed`). The relay never sends it either way; the fake
  provider keeps the documented behaviour (the session ends), which is the stricter test.
- ZDR (SR-015): `GET https://openrouter.ai/api/v1/endpoints/zdr` (200, 1 106 endpoints) lists
  `elevenlabs/scribe-v3-live` (and `elevenlabs/scribe-v2-realtime`). The relay and the mint check this list
  (`zdrAllowed`, cached 10 min per key) before every session. The "ZDR only" account setting was not toggled (the
  owner's account setting, not ours to change).
- Provider pinning (third check, 2026-12-18): the same upstream URL plus
  `provider={"only":["elevenlabs"],"allow_fallbacks":false}` (URL-encoded JSON, the documented query form) was accepted:
  `session_started` after 3.6 s, closed 1000. The relay always sends it, and the ZDR check now requires the list entry of
  `elevenlabs/scribe-v3-live` whose `provider_name` is ElevenLabs (the exact `provider_name` string of that entry was
  not printed during the check; matched case-insensitively).
- Not checked (would need a low balance or concurrent sessions on the owner's account): the 402 spend-hold refusal
  and the 1008 `budget_exhausted` close. Both are mapped from the documented codes and covered by the fake provider.

### Gate outcome (T001, 2026-12-18)

- Path (b): ZDR confirmed by the endpoint list → **60 minutes per member per day by default**
  (`LIVE_DEFAULT_MINUTES.relay`). If OpenRouter stops listing the model, the mint and the relay refuse until a member
  opts in (`allowNonZdr`), and Integrations names the failed check.
- Path (a): no ElevenLabs key is available, so whether realtime sessions appear in the speech-to-text history and can
  be deleted is **unverified** → the spec's gate default applies: **0 minutes (off) by default** with the FR-018 notice in
  Integrations (`HISTORY_UNVERIFIED`), until a member sets the minutes knowingly. The token's
  `max_session_duration_seconds`, its errors when expired or reused, `session_time_limit_exceeded` and the EU host are
  implemented from the API reference and exercised only against the fake provider. Recheck with a real ElevenLabs key
  before relying on path (a); if the history turns out to be deletable, add the best-effort deletion in the finish step
  and set the default to 60.

## T002 result: AudioWorklet under the production CSP (2026-12-18)

Compose stack (production build, real proxy CSP `script-src 'self' 'nonce-…' 'strict-dynamic'`), a page served with
that policy, `new AudioContext().audioWorklet.addModule("/audio-worklet.js")` then `new AudioWorkletNode(…,
"live-voice")`:

- Chromium 160 (Playwright): loaded, no CSP violation.
- Firefox 162 (Playwright): loaded, no CSP violation.
- Safari/iOS: not testable on this machine (no WebKit build); CSP3's rule (a worklet module fetch is not
  parser-inserted, so `'strict-dynamic'` lets it through) is the same in WebKit, but this stays unverified until T030 on
  the owner's iPhone. If it is blocked there, the `ScriptProcessorNode` fallback goes behind the same `openLive`
  interface (never `blob:`); until then a failed `addModule` already ends in the batch fallback with the "could not
  connect" notice.
- Found on the way: the proxy redirected the signed-out worklet request to `/sign-in` (a MIME type mismatch), so
  `/audio-worklet.js` now skips the proxy like `sw.js` (`src/proxy.ts` matcher).

## T026: measurements (2026-12-18, partly open)

Done locally (fake provider, compose stack): the pre-ready buffer keeps the first words with a 2 s upstream delay
(SC-008, e2e), no proposal key renders twice and the updated deal keeps its row (SC-003, e2e), no recording lost in the
fallback scenarios (SC-005: token refused, socket dropped, limit, used up, no access, ZDR gate), axe clean at 390 and
1440 px in both themes with the panel open and nothing running under reduced motion (SC-007).

Open, they need the owner's phone and real providers: SC-001 (first word ≤ 1 s over 4G), SC-002 (proposal ≤ 8 s after
a segment), SC-004 (five 1–3 min notes: `live_session.llm_cost` against one 006 extraction of the same transcript), SC-006
("Pokaż <company>" ≤ 2.5 s after Stop) and the relay's added latency. How: deploy (T028), set the speech function to
OpenRouter with live minutes, record the five notes, then read
`select llm_runs, llm_cost, measured_seconds from live_session order by started_at desc limit 5` and the worker's
`extract: proposed, cost …` lines for the batch comparison. If SC-004 fails, the owner decides the FR-010 interval.

## T028: production routing

Result of the first deploy (2026-12-18): option 1 does not work on Coolify 4.7: it escapes `${…}` in compose labels
(`traefik.enable=$${LIVE_TRAEFIK:-false}`), so the router never existed and `/live` reached the web app (307). The
labels were removed; production uses option 2 with "Strip Prefixes" turned off (`is_stripprefix_enabled: false`),
because the relay only upgrades on `/live`.

`compose.yaml` has the `relay` service (same image, `node relay.mjs`, port 3008 inside, `/health` healthcheck, after
web). Two ways to route `https://<domain>/live` to it on Coolify:

1. Explicit Traefik labels, already in `compose.yaml` and inert by default: set `LIVE_TRAEFIK=true` and
   `LIVE_HOST=<domain>` in the Coolify environment (router `hydrophone-live`, `Host(…) && Path(/live)`: the exact path,
   entrypoint `https`, `letsencrypt`, priority 100 so it wins over the web router's catch-all). Preferred.
2. Coolify's per-service domain `https://<domain>/live` writes a `PathPrefix` rule, which would also route every app path
   starting with `/live` to the relay. No app path starts with `/live` today (the worklet was renamed to
   `/audio-worklet.js` for this reason), but the exact `Path` of option 1 keeps it that way.

Check after the deploy (owner's go-ahead needed):

- `curl -i https://<domain>/live` → 404 from the relay (plain HTTP is not served), `curl https://<domain>/` still the
  app (web pages unaffected).
- WebSocket upgrade passes and the Origin check holds:
  `node -e "const W=require('ws');const s=new W('wss://<domain>/live',{origin:'https://<domain>'});s.on('open',()=>console.log('open'));s.on('close',(c)=>console.log('close',c))"`
  → `open`, then `close 1008` after 5 s (no ticket); with `origin:'https://evil.example'` → `Unexpected server
  response: 403`.
- A real recording with live minutes shows words; the relay log shows `live-relay <id> stop <n>s` lines only.
- Not done here: no deploy without the owner's go-ahead.
