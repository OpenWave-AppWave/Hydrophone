# Research: speech-to-speech assistant mode (2026-12-19)

Sources:
- the research briefs `VoiceAgentExternal` and `VoiceAgentCodebase` (same day);
- the OpenRouter Realtime guide (https://openrouter.ai/docs/guides/overview/multimodal/realtime, markdown variant, read
  2026-12-19 for this spec);
- the unauthenticated endpoint data saved on 2026-12-19 (`GET /api/v1/endpoints/zdr`);
- 011's research and T001 results (`specs/011-live-voice/research.md`).

No live probe was run for this spec: the old key is revoked. Labels used below:
- **[doc]**: documented by the provider.
- **[measured-public]**: unauthenticated GET, 2026-12-19.
- **[repo]**: measured in 011.
- **[third-party]**: a third party measured it.
- **[unverified]**: nobody has checked it yet. T001 checks these on the owner's new key before T008.

## Decision summary

| Question | Decision | Why |
|---|---|---|
| Model and endpoint | `openai/gpt-realtime-2.1`, `provider={"only":["azure"],"allow_fallbacks":false}` | The only ZDR-listed realtime model with function calling, a published per-token price and a third-party latency figure (0.59 s median to first audio). Only its Azure endpoint is on the ZDR list [measured-public]. |
| How the relay reaches 014's tool layer | Internal HTTP from the relay to the web process. One signed route, `POST /api/assistant/[id]/relay`. | 014's conversation state (turns, pending change, voice window, per-turn tool cap) lives only in web memory. Tap confirm, Undo and the fallback to cascaded therefore all see one state. See "Tool layer access". |
| Caller transcript | ElevenLabs Scribe v3 Live runs in parallel in the same relay session, on the same 24 kHz audio | GPT-Realtime refuses `audio.input.transcription` [doc]. Scribe supplies the on-screen words, the deterministic "tak" matcher, the goodbye matcher and the audit turns. It is ZDR-listed, its Polish is word-perfect [repo], and it is the same STT that 014 uses. |
| Turn taking | Realtime `server_vad` with `create_response: false` and `interrupt_response: false`. Each realtime commit triggers a manual Scribe commit. The relay asks web what to do with the turn, then sends `response.create` itself. | The model never answers a "tak" by itself, so a write can never be acknowledged before it happens. Both transcripts cover the same turn. The extra cost is about 0.1–0.3 s per turn: the manual Scribe commit answers in 0.1 s [repo], and the internal call takes milliseconds. |
| Barge-in | Half-duplex, exactly as in 014. The relay drops mic audio while the assistant speaks. A tap interrupts: `response.cancel`, then `conversation.item.truncate`. | iOS and Safari echo cancellation is unreliable, and with server VAD on the realtime socket, echo would cancel replies. Keeping the same behaviour as 014 means the member never needs to know which engine is running. |
| Spoken read-back of a change | The model speaks 014's server sentence verbatim, prompted by per-response `instructions`. Voice "tak" counts only if the response's output transcript matches that sentence. Otherwise the change needs a tap. | The card is the authority (constitution IV). The match check stops a paraphrased read-back from being confirmed by voice. Playing 014's TTS for the read-back instead would change voice in mid-sentence (alternatives below). |
| Audio format | PCM16 mono at 24 kHz in both directions. The worklet takes a target rate. Scribe gets `audio_format=pcm_24000`. | GPT-Realtime's `audio/pcm` runs at 24 kHz. Scribe accepted `pcm_24000` on OpenRouter [repo, T001 of 011]. Neither process resamples, and 48 kB/s fits the relay's 64 KiB/s inbound limit. |
| Fallback | Automatic switch to 014's cascaded engine inside the same relay socket and conversation. Scribe keeps running, and an unanswered turn is replayed through 014's `/turn`. An in-process circuit breaker is added. | The API is alpha: "endpoint path, events, models, pricing, and limits can change without notice" [doc]. The member should never lose a turn. |
| Costs | The relay prices each `response.done` usage with a pinned price table. Web caps a conversation at $0.75 of realtime cost and then switches it to cascaded. `max_output_tokens: 1600`. | Re-billed history grows with every response. The cap bounds the worst case without ending the conversation. |
| Typed assistant (⌘K) | Always cascaded | Realtime exists for speed of speech. A text turn costs less over chat completions. |
| New packages | None | `ws` (011) covers both upstreams. PCM playback, signing (`node:crypto` HMAC/HKDF) and zod are already there. |

## OpenRouter Realtime facts used by this feature (guide read 2026-12-19)

- **Connect**: `wss://openrouter.ai/api/alpha/realtime?model=openai/gpt-realtime-2.1` with `Authorization: Bearer <key>`
  on the upgrade [doc]. Connections are server-side only ("browser client secrets are not available during the alpha"),
  so the relay is required.
  - An optional JSON `provider` query parameter accepts only `order`, `only`, `ignore`, `allow_fallbacks` and `sort`.
    Any other key returns 400. There is no per-request `zdr` flag. The account's ZDR setting and the provider
    allowlists apply [doc].
  - 011's relay already sends `provider={"only":["elevenlabs"],"allow_fallbacks":false}` for Scribe, and OpenRouter
    accepted it [repo].
- **Refusals before the upgrade** [doc]: 400 for a missing model or bad `provider`; 402 for balance (spend hold); 403 for
  no access, region, content guardrails, moderation plugins or required presets; 429 for connect rate or concurrent
  slots, which may show only as a failed handshake or a 1006.
- **Protocol for GPT-Realtime 2.1** [doc]:
  - OpenAI Realtime GA, relayed unchanged.
  - `session.type: "realtime"` is required. Beta field names (`modalities`, `voice`, `input_audio_format`,
    `input_audio_transcription`, `turn_detection` at the top level, `max_response_output_tokens`) are rejected with
    `unknown_parameter`. Even `input_audio_transcription: null` is rejected, so the key must never be sent.
  - Per-response `instructions`, `tools` and `output_modalities` apply on `response.create`.
  - Any non-null `audio.input.transcription` is refused with `unsupported_option`, but the session stays open.
- **Session fields** (OpenRouter's flat schema, based on the GA `session.update`) [doc]: `instructions`,
  `output_modalities`, `audio.input.format {type:"audio/pcm", rate}`, `audio.input.turn_detection` (`server_vad` with
  `threshold`, `prefix_padding_ms`, `silence_duration_ms`, `create_response`, `interrupt_response`),
  `audio.input.noise_reduction`, `audio.output.voice`, `audio.output.format`, `audio.output.speed`, `tools`,
  `tool_choice`, `temperature`, `max_output_tokens`.
  - "There are no provider-specific passthrough options." So OpenAI's `truncation` setting is not available, and the
    relay manages cost instead (below).
- **Client events used** [doc]: `session.update`, `input_audio_buffer.append`, `conversation.item.create` (system
  message, `function_call_output`), `conversation.item.truncate`, `response.create`, `response.cancel`.
  - `output_audio_buffer.clear` is not used: the relay does not let audio queue on the server, because it forwards
    deltas as they arrive.
- **Server events used**. Names are OpenAI Realtime GA. OpenRouter relays them unchanged; T001 records a real sequence:
  - session: `session.created`, `session.updated`;
  - input buffer: `input_audio_buffer.speech_started`, `input_audio_buffer.committed` (`item_id`);
  - response lifecycle: `response.created` (`response.id`), `response.done` (`response.id`, `response.status` one of
    `completed`/`cancelled`/`failed`/`incomplete`, `response.usage`);
  - audio out: `response.output_audio.delta` (`response_id`, `item_id`, base64 `delta`), `response.output_audio.done`;
  - transcript of the reply: `response.output_audio_transcript.delta` / `.done` (`transcript`);
  - function calls: `response.function_call_arguments.done` (`response_id`, `item_id`, `call_id`, `name`,
    `arguments`);
  - other: `error` (`error.code`, `error.param`, `error.event_id`), and `openrouter.keepalive` every 30 s on quiet
    sessions.
  - Unknown types are ignored [doc: "Ignore events whose type you do not recognize"].
- **Function calls** [doc]:
  - Wait for `response.function_call_arguments.done`. Match it to `response.done` by `response_id`, and run it only if
    that response's `status` is `completed`. Calls from a `cancelled` response must be dropped.
  - Return each result as a `function_call_output` item, then send one `response.create`. If the caller started a
    newer turn meanwhile, skip `response.create`.
  - Only `function` tools are allowed. Hosted tools (MCP, web search) end the session with `client_frame_rejected`
    (1008), as does a list of more than 128 tools.
  - → The relay never sends anything but 014's function definitions. 014's list is far below 128.
- **Non-fatal errors** [doc]: `session_option_ignored`, `unsupported_option`, `unpriced_option`, after which "nothing in
  the event was applied". → If this happens to the relay's own `session.update`, the alpha schema changed under it, and
  the relay falls back (`schema_rejected`). It never runs a half-configured session.
- **Session-ending errors** [doc]: `client_frame_rejected`, `provider_unavailable`, `relay_error`,
  `authorization_unavailable`, `server_restart`, `idle_timeout`, `max_session_duration`, `reservation_expired`,
  `session_limit_reached`.
  - Close codes: 1000 (`client_closed`, `provider_closed`, `idle_timeout`, `max_session_duration`); 1008
    (`client_frame_rejected`, `budget_exhausted`, `access_revoked`, `rate_limited`, `reservation_expired`); 1011
    (`relay_error`, `buffer_overflow`, `authorization_unavailable`); 1012 (`server_restart`).
- **Limits** (alpha defaults) [doc]: 30 min per session, 5 min idle, 20 concurrent sessions per account, 20 new
  connections per key per minute (failed attempts count too).
  - Our conversation is capped by 014's live-session reservation: ≤ 600 s, and ≤ the member's minutes left. That is
    well inside the 30 min.
  - 014 ends a conversation after 20 s of silence, well inside the 5 min idle.
- **Spend hold** [doc]: $0.50 per session before the provider socket opens. All holds together must fit within half the
  balance, so each concurrent session needs about $1 of balance.
  - A realtime conversation opens two sessions (GPT-Realtime and Scribe): $1.00 held, so about $2 of balance per
    conversation open at once.
- **Data policy** [doc]: "Budget limits, rate-limit guardrails, model and provider allowlists, Zero Data Retention (ZDR)
  … and data-region guardrails (Global only) are enforced on realtime sessions."
  - The ZDR endpoint list contains `{"model_id":"openai/gpt-realtime-2.1","provider_name":"Azure","tag":"azure"}`
    [measured-public, 2026-12-19]. The OpenAI endpoint is not on the list, hence the provider pin.
- **Region**: Global only. Audio leaves the EU through OpenRouter, as on 011's path (b).
- **Access**: alpha access can be gated. A third party got 403 on `elevenlabs/realtime-v1-mini` and both Microsoft
  models [third-party]. Access for GPT-Realtime on the owner's key is [unverified] → T001.
  `GET /api/alpha/realtime/models` lists the models available to a key [doc], and the availability gate uses it.

## Caller transcript: Scribe in parallel (decision) vs alternatives

GPT-Realtime gives no transcript of what the member said. Hydrophone needs one for four things:
- the on-screen words, as in 014;
- the deterministic "tak" / "nie" matcher (owner decision 3), which must not trust the model;
- the goodbye matcher;
- the turn history that 014's store keeps, which also makes the fallback seamless.

| Option | Verdict |
|---|---|
| **Scribe v3 Live in parallel on the same audio** (chosen) | ZDR-listed, already integrated, word-perfect Polish [repo]. Cost: $0.22/h, about $0.037 per 10 min. Capacity: one more upstream session, one more $0.50 hold and one more connect per conversation. Aligning segmentation needs no new mechanism: the relay commits Scribe manually when the realtime VAD commits (a manual commit with `commit_strategy=vad` already works [repo]). |
| Grok Voice or Realtime v1 Mini with caller transcription | Grok is not ZDR-listed. Realtime v1 Mini is ZDR-listed, but costs $0.08/min including silence, was access-gated for a third party, and has unknown Polish quality. Its transcript would also come from the same model that decides, so the matcher would not be independent. Kept as a possible later model, not v1. |
| Ask the model to echo the user's words in a tool argument | Model-written, so not deterministic. It cannot carry the voice confirmation (owner decision 3). |
| Batch-transcribe only the confirmation utterance | Needs audio clipping in the relay and a batch call with a 1–3 s delay. Does not give on-screen words or history. |
| No caller transcript | Breaks the "tak" matcher, the goodbye matcher, the audit and the fallback history. Rejected. |

**Alignment detail**:
- Scribe's own VAD commits about 1.5 s into silence [repo]. The realtime `server_vad` commits after `silence_duration_ms`
  (500 ms by default, tuned at T001).
- On `input_audio_buffer.committed` the relay sends Scribe an empty `input_audio_chunk` with `commit: true`. The turn
  text is every Scribe commit since the previous turn.
- It waits for that commit for at most `SCRIBE_WAIT_MS = 1500`. If nothing arrives, the turn text is empty: no voice
  confirmation can happen on that turn, and the model still answers.
- **[unverified]**: whether frequent manual commits trigger Scribe's `commit_throttled`. T001 sends 20 manual commits
  2 s apart. If they are throttled, the relay waits for Scribe's own VAD commit instead, and research records the added
  latency.

## Tool layer access: relay import vs internal HTTP (decision: internal HTTP)

The relay already imports some server modules (`@/lib/ai/settings`, `@/lib/live/settings`, the database). Importing
014's `tools.ts` there would technically work. It was rejected because:

1. **One conversation state.** The state of a conversation lives in 014's in-memory store in the web process:
   turns, turns per day, the per-turn tool counter, the single pending change, the 10 s voice window that `/heard`
   starts, and Undo tokens.
   - Tap confirm, cancel and Undo arrive at web routes.
   - With the tools in the relay, a realtime conversation would have its pending change in another process. Tap
     confirm would then need a second path, which means duplicated logic, which the contract forbids.
2. **Fallback keeps the conversation.** Because history and pending state are already in web, switching to cascaded is
   just "the browser posts the next turn to `/turn`". Nothing has to migrate between processes.
3. **Bundle and blast radius.** The relay is the internet-facing WebSocket process. It stays small: it does not gain
   every CRM read and write function, the LLM prompt builder or Next-only helpers (`src/lib/session.ts` imports
   `next/headers`).
4. **Latency is negligible.** It is one HTTP call per tool call and per turn on the compose network, a few ms
   [unverified; T010 logs it, T019 records it]. A spoken turn takes hundreds of ms.

**Cost of the decision**: an internal endpoint on the public Next.js app. It is protected by:
- an HMAC-SHA256 signature over timestamp, conversation id, sequence number and body hash, with a key derived by HKDF
  from the first `ENCRYPTION_KEYS` entry (both processes already have it, so there is no new secret to configure);
- a ±60 s timestamp window and a strictly increasing per-conversation `seq` (no replay);
- refusal of any request that carries `X-Forwarded-For` or `Forwarded` (it came through the proxy, not from the
  relay);
- binding to a live realtime conversation in web memory owned by the member in the signed body.

The relay calls `ASSISTANT_INTERNAL_URL` (default `http://web:3000`), never the public host.

**Rejected as well: tools run in the browser.** The relay would forward function calls to the browser, which would call
web and send the outputs back. That adds two internet round trips per call, and the relay would have to accept
model-facing outputs from the client. ElevenLabs gives the same warning for its client tools ("trust nothing they
return").

## Turn handling and voice confirmation

Sequence for one member turn (no pending change):
1. Mic PCM goes to both upstreams: realtime `input_audio_buffer.append` and Scribe `input_audio_chunk`.
2. Realtime sends `speech_started`, then `input_audio_buffer.committed`. The relay sends the manual Scribe commit.
3. Scribe's `committed_transcript` arrives (≤ 1.5 s wait). The relay sends the internal `turn` op with that text.
4. Web runs the matchers first, then (if none applied) `beginTurn(id, memberId, text, "realtime")`, the same order as
   014. It answers `respond`. Its notes say what
   happened on screen since the last turn, such as a tap confirm or an Undo.
5. The relay inserts the notes as `system` items and sends `response.create`. The model speaks; it may call tools first.

With a pending change whose read-back was heard (014's `markHeard`, called by the relay's `heard` op once the
browser reports the read-back played to the end and its transcript matched), step 4 runs
`matchConfirmation(text, locale)`:
- **"yes"** → `confirmPending(id, memberId, "voice", text, pendingId)`, then answer `confirmed` with the 014 events and
  a server note ("Saved: …").
- **"no"** → `cancelPending(...)`, answer `cancelled`.
- **"undo"** (within 30 s of the last confirmation, 014's rule) → `undoAssistantChange`, answer `undone`.
- **null** → `respond`.

The model never decides whether a write happens. It only phrases the acknowledgement after the fact.

**Read-back match** (`readBackMatches(spoken, expected)`, pure):
- Both strings are lower-cased, stripped of punctuation and normalised: Unicode NFC, digits kept, whitespace collapsed.
- They match when the word sequences are equal, or differ by ≤ 1 word per 10 (Levenshtein on words), because numbers
  may come out as digits or as words.
- A failed match keeps the card and requires a tap. 014's card already says "confirm by tapping".

T001 measures the match rate on 20 Polish read-backs. Below 90 %, voice confirmation in realtime mode is off: the
realtime engine ships with tap-only confirmation and Integrations says so.

## Barge-in

- Half-duplex is kept: `interrupt_response: false`. While a response is playing, the relay discards mic frames and
  sends them to neither upstream. "Playing" lasts from `response.created` until the browser's `played` or `interrupt`
  frame for it. Without either frame, it ends at audio duration + 2 s.
  - So echo cannot reach either model, and transcripts are ignored while the assistant speaks, as in 014.
- A tap interrupts:
  - the browser stops and clears playback and sends `interrupt {responseId, playedMs}`;
  - the relay sends `response.cancel` if the response is still generating, then
    `conversation.item.truncate {item_id, content_index: 0, audio_end_ms: playedMs}`, so the model's history matches
    what the member heard [doc "Interruptions"];
  - it drops queued downstream audio.
  - Calls from the cancelled response are dropped by the rule above.
- Full duplex (`interrupt_response: true` with echo cancellation) is an open question for later, after the owner's
  phones show that `echoCancellation: "all"` (Chrome 141+) and iOS behave. It is not in v1.

## Audio formats, bandwidth and buffering

- **Mic**:
  - The worklet gains a `targetRate` processor option: 16 000 by default (011, 014) or 24 000 (realtime). The frame
    stays 100 ms: 2 400 samples, 4 800 bytes.
  - The existing relay limits hold: 6 400 bytes per frame and 64 KiB/s inbound. 48 000 B/s is about 73 % of the bucket.
- **Speaker**:
  - The model streams 24 kHz PCM16 faster than real time. The relay decodes the base64 deltas and forwards them as
    binary frames of ≤ 6 400 bytes, after a `speak` frame that names the response.
  - The browser plays them through 014's `assistant-playback` worklet at 24 kHz.
  - One response is capped by `max_output_tokens: 1600`. At 1 200 audio tokens per minute [third-party, citing OpenAI]
    that is about 80 s of speech, about 3.8 MB.
  - The relay keeps a per-session downstream queue of up to 4 MiB and drains it while the browser socket's
    `bufferedAmount` < 256 KiB. Overflow cancels and truncates the response; it does not close the conversation.
  - Worst case is 8 realtime sessions × 4 MiB = 32 MiB of relay memory.
- **Format choice**:
  - No compression (Opus would need a codec dependency in the relay and a decoder in the browser).
  - G.711 (`audio/pcmu`, 8 kHz) would cut bandwidth six times, but at telephone quality.
  - PCM at 48 kB/s is about 0.4 Mbit/s, fine on 4G.

## Costs (all [INFERENCE] from documented prices; T001 and T019 measure)

- **Prices** of `openai/gpt-realtime-2.1` on Azure (endpoint data, 2026-12-19), per million tokens: audio $32 in and $64
  out; text $4 in and $24 out; cached input $0.40.
- **Audio token rates**: about 600 tokens per minute of input audio and about 1 200 per minute of output audio
  [third-party, citing https://developers.openai.com/api/docs/guides/voice-latency-cost?api=realtime].
- **Scenario**: a 10-minute conversation (the cap). The member speaks 3 min, the assistant 2 min, 20 responses, 8 tool
  calls of about 400 text tokens each, and 3 000 tokens of instructions and tool definitions.
- **Fresh tokens**:
  - user audio: 1 800 × $32/M = $0.058;
  - assistant audio: 2 400 × $64/M = $0.154;
  - tool call arguments and text output: about $0.01.
- **Re-billed history**: every response re-sends the conversation so far as input. Summed over the 20 responses that is
  about 42 000 audio tokens and 92 000 text tokens.
  - Fully uncached: $1.34 + $0.37 = $1.71.
  - Fully cached at $0.40/M: $0.05.
  - The history is append-only, so most of each prefix should be cached. Whether cached audio is billed at $0.40 is
    [unverified] → T001 reads `usage.input_token_details.cached_tokens`.
- **Expected**: $0.25–0.55 for this conversation, plus Scribe $0.037. The worst case is about $1.9 uncached. Cascaded
  (014) costs about $0.08–0.23 for the same conversation.
- **Bounds**:
  - `max_output_tokens: 1600` per response;
  - **$0.75 realtime cost per conversation**, after which it continues in cascaded mode;
  - 014's 600 s conversation cap and the shared daily minutes (011's 60 min per member by default);
  - at most 8 realtime conversations at once per relay.
  - Worst case per member per day: 60 min = 6 conversations × $0.75 = $4.50. The owner lowers the minutes to spend less.
- **How the relay prices usage**: for each `response.done`, it prices `usage` from a pinned table (`REALTIME_PRICES`,
  dated, with the model id). Cached tokens are priced at the cached rate. If the realtime usage object breaks down
  cached tokens per modality, each modality's share is priced separately. Otherwise cached tokens are taken from text
  first (text is the cheaper fresh input), which overestimates the cost and so errs on the safe side (corrected at
  implementation, 2026-12-19: taking them from audio first would underestimate).
- **Rejected: rewriting history to cut cost** (replacing old audio items with Scribe text via
  `conversation.item.delete` and `create`). It breaks the cached prefix, and cached input is 10–80 times cheaper than
  fresh input. The cap is simpler and safer.

## Capacity

- OpenRouter allows 20 concurrent sessions per account and 20 connects per key per minute. They are shared by:
  - 011 live notes: one session each;
  - 014 cascaded conversations: one Scribe session each;
  - 015 realtime conversations: two sessions each.
- The relay adds a realtime limit of **8 conversations** (16 sessions, leaving 4 for notes and cascaded ones).
- It counts connect attempts over a sliding 60 s. At ≥ 16, it starts the next conversation in cascaded mode
  (`capacity`) instead of risking a 429.

## Fallback and circuit breaker

Every failure ends in cascaded mode with the same conversation id:

| Trigger | Reason code |
|---|---|
| The gate fails at start: no OpenRouter key, model not available to the key, ZDR entry missing, or Scribe live gate off | `unavailable` (no realtime attempt) |
| The relay is at its realtime cap or connect budget | `capacity` |
| The breaker is open | `breaker` |
| Upgrade refused: 402 | `quota_exceeded` |
| Upgrade refused: 403 | `access_denied` |
| Upgrade refused: 429 or 1006 during the handshake | `rate_limited` |
| Upgrade refused: other status | `connect_failed` |
| No `session.updated` within 5 s of connecting, or the whole connect takes > 8 s | `connect_failed` |
| `session.update` answered by `unsupported_option`, `unknown_parameter`, `unpriced_option` or `client_frame_rejected` | `schema_rejected` |
| Upstream close mid-conversation: 1011, 1012, `budget_exhausted`, `reservation_expired`, `access_revoked`, `idle_timeout` | `upstream_closed` |
| No `response.created` within 5 s of `response.create`, no `response.done` within 60 s, or two `failed` responses in a row | `stalled` |
| The conversation reached $0.75 | `cost_cap` |
| The internal call to web fails or times out (5 s) | `internal_error` |

- **Breaker**: 3 failures of the kinds `connect_failed`, `schema_rejected`, `upstream_closed` or `stalled` within
  15 min open it for 30 min in the relay process. `server_restart` and member-caused closes do not count.
- **Turn in flight**: if a member turn was committed but no audio had been sent for its response, the `engine` frame
  carries its Scribe text, and the browser posts it to 014's `/turn`. If the response was already speaking, the turn is
  treated as answered.

## Browser notes (beyond 014)

- Same audio session rules as 014: one `AudioContext` created in the tap, `navigator.audioSession.type =
  "play-and-record"` where supported, playback through the worklet (not `<audio>`), and a wake lock during the
  conversation.
- The mic context runs at the device rate. The worklet downsamples to 24 kHz for realtime, the same code path as 16 kHz.
- CSP is unchanged: the browser talks only to `'self'` and the relay origin, which is already in `connect-src` (011
  SR-007). There are no new hosts and no `blob:` playback.

## Alternatives considered

- **ElevenLabs Agents**:
  - no key;
  - unlimited retention by default; Zero Retention Mode only per agent, and for Realtime v1 Mini only in the US and
    India;
  - EU residency is Enterprise;
  - webhook tools need a public endpoint.
  Rejected for v1 (brief).
- **Gemini 3.8 Live / Live Duplex**: not ZDR-listed. Also Live rejects `response.cancel` and truncation; Duplex has no
  half-duplex mode.
- **Grok Voice, GPT-Live, Qwen, Muse**: not ZDR-listed, and GPT-Live and Muse have no tools.
- **Microsoft `realtime-flash-1` / `azure-realtime`**: ZDR-listed, with tools. The third party saw access-gated 403s,
  and there is no published Polish voice list for Voice Live via OpenRouter. They are the first candidates if the owner
  later wants a cheaper model ($4/M in, $25/M out audio for Flash). The relay keeps the model id a constant, not a
  setting.
- **WebRTC**: not offered by OpenRouter.
- **A model or voice picker in Integrations**: not in v1. It would multiply the alpha-API surface to probe. The model
  and voice are constants that T001 chooses (voice `marin` unless the owner prefers another one in Polish).

## T001 probe plan (owner's key in `.env.probe`, budget-capped at $3)

1. `GET /api/alpha/realtime/models`: is `openai/gpt-realtime-2.1` listed for the key? Record `endpoints[]`
   (`provider_slug`, `event_schema`).
2. Connect with `provider={"only":["azure"],"allow_fallbacks":false}`. Record the time to open and the first event.
3. Send the exact `session.update` from plan.md, with the 014 tool definitions. Record `session.updated`, and any
   `session_option_ignored` or `unsupported_option`.
4. Play 10 recorded Polish questions (24 kHz) with half-duplex gating. Record:
   - the time from the last speech sample to the first `response.output_audio.delta`;
   - `usage` per response, including `cached_tokens`;
   - the event order around function calls.
5. Cancel a response that has a pending function call. Record `response.done.status` and whether
   `function_call_arguments.done` came before it.
6. Run 20 read-backs with per-response instructions. Measure the `readBackMatches` rate (gate: 90 %).
7. Run Scribe `pcm_24000` with 20 manual commits 2 s apart while in `vad` mode. Record any `commit_throttled`.
8. Have the owner listen to `marin`, `cedar` and one more voice in Polish, and record the choice.
9. Record which 402/403/429 refusals could be observed (without draining the balance).

Each result is recorded here with a date. A schema difference updates plan.md before T009.
