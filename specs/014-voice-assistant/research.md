# Research: voice assistant, cascaded engine (2026-12-19)

Sources: the external brief (agent `VoiceAgentExternal`, 2026-12-19) and the codebase map (agent `VoiceAgentCodebase`,
2026-12-19), OpenRouter's TTS guide (https://openrouter.ai/docs/guides/overview/multimodal/tts.md, read 2026-12-19),
the public speech model list (`GET https://openrouter.ai/api/v1/audio/speech/models`, fetched 2026-12-19), and 011's
`research.md` (T001/T002 measurements). No live probe was possible: the key available on 2026-12-19 was rotated (401).
Every number is marked **documented** (with a source), **measured-public** (unauthenticated GET), **repo-measured** (011
T001), **third-party**, or **[INFERENCE]**. T001 re-checks every unmeasured claim on the owner's new key.

## Decision summary

| Question | Decision | Why |
|---|---|---|
| Pipeline | Scribe v3 Live (011 paths) → assistant model with tools (chat completions) → TTS per sentence (PCM) | Owner decision 1; every component is ZDR-listed; reuses 011's live paths |
| LLM requests | Non-streaming, ≤ 4 per turn, ≤ 3 tool calls | Short answers make streaming worth ~0.4 s [INFERENCE]; no SSE parser in the repo; fallback if SC-001 fails |
| Default assistant model | `anthropic/claude-haiku-5.5` | ZDR (Bedrock, Vertex), $0.10/M in, $0.50/M out (measured-public), TTFT 1.17 s vs 2.23 s for Gemini 3.8 Flash (third-party); Polish tool use unmeasured → T001 |
| TTS default (provisional) | `microsoft/mai-voice-2.1-flash`, `pl-PL-Harper:MAI-Voice-2.1-Flash` | ZDR, $15/M characters, native Polish voices (measured-public); vs ElevenLabs Flash v2.5 $40/M with multilingual preset voices; owner decision 6 → T001 measures |
| TTS format | `pcm` (16-bit mono, 24 kHz for MAI/Gemini, 44.1 kHz HeyGen; ElevenLabs via OpenRouter unmeasured) | Documented low-latency stream; Gemini and HeyGen refuse `mp3` |
| Playback | AudioWorklet ring buffer in the existing `/audio-worklet.js`, one `AudioContext` created in the tap | iOS audio session rules; worklet already passes the production CSP (011 T002) |
| End of turn | Scribe `turn_probability` ≥ 0.8 + 600 ms quiet → manual commit; else VAD (1.5 s) | Repo-measured: partials carry `turn_probability`, VAD commits ~1.5 s into silence, manual commit answers in 0.1 s |
| Echo | Half-duplex by sending zero frames while speaking | Scribe transcribes the page's own voice if it reaches the mic; AEC modes differ per browser |
| Writes | Propose → pending change → read-back from template → "tak"/tap → lib write | OWASP LLM06 (excessive agency), constitution IV |

## 1. Latency budget (cascaded)

| Step | Time | Source |
|---|---|---|
| End of speech → commit | 0.6 s (turn probability rule) to 1.5 s (VAD) | repo-measured VAD 1.5 s; 0.6 s is our constant |
| Commit → committed text | 0.1 s | repo-measured |
| Browser → web → OpenRouter | ~0.1 s | [INFERENCE] |
| Model request 1 (tool call) | TTFT 1.2 s + ~40 tokens | third-party TTFT, Haiku 5.5 |
| Tool run | 10–80 ms (one or two indexed queries) | [INFERENCE] from 011 queries |
| Model request 2 (answer, ~60 tokens) | 1.2 s + 0.4 s | third-party (156 tok/s) |
| TTS first byte, first sentence | unmeasured (MAI Flash, ElevenLabs Flash ~0.3–0.6 s claimed by vendors) | T001 |
| First audio after first PCM chunk | ~50 ms (worklet buffer 2 × 128 frames + 20 ms pre-roll) | [INFERENCE] |

Total for one tool call: about 3.5–4.5 s from the end of speech; a navigation (one tool, no answer prose needed: the
`navigate` event applies at once and the bubble is a template) about 2 s. SC-001 sets 3.5 s / 2.5 s as targets; if the
measurement misses them, the order of fixes is: (1) stream the final answer request (SSE, `stream: true`) and start TTS
on the first sentence; (2) lower the turn-probability quiet time to 400 ms; (3) a faster model. None is built
speculatively.

## 2. Chat completions with tools on OpenRouter

- OpenAI-compatible `tools: [{ type: "function", function: { name, description, parameters } }]`, `tool_choice`
  (`auto`, `none`, `required`, or a named function), `parallel_tool_calls`; the answer's `choices[0].message.tool_calls[]`
  carries `{ id, type: "function", function: { name, arguments } }` with `arguments` as a JSON string; results go back as
  `{ role: "tool", tool_call_id, content }` (documented, OpenRouter API reference; the same shape 013's `chatSearch`
  already relies on for server tools).
- `provider: { zdr: true, require_parameters: true }`: every parameter we send must be supported by the endpoint. With
  `tools`, `tool_choice` and `parallel_tool_calls` this narrows the endpoints; whether a ZDR endpoint of each candidate
  takes all three is **unmeasured** → T001; the Integrations Test (one dummy tool, `tool_choice: "required"`) shows the
  same in production (`no_zdr_endpoint` maps from "no endpoints" in `errorCode`).
- No `reasoning` parameter is sent for the assistant: it would narrow the endpoints and add latency; no `temperature`
  (as 006).
- Candidates (measured-public ZDR list, 2026-12-19):

  | Model | ZDR endpoints | $/M in | $/M out | TTFT (third-party) |
  |---|---|---|---|---|
  | `anthropic/claude-haiku-5.5` | Bedrock, Vertex | 0.10 | 0.50 | 1.17 s, 156 tok/s |
  | `google/gemini-3.8-flash` | Vertex | 0.75 | 3.75 | 2.23 s, 84 tok/s |
  | `openai/gpt-5.4-mini` | Azure | 0.75 | 4.50 | unmeasured |
  | `mistralai/mistral-small-2603` | listed | 0.15 | 0.60 | unmeasured |

- Prompt size per request: system prompt ~1 200 tokens + 19 tool schemas ~2 000 tokens + 12 messages ~1 000 + tool
  data ≤ 3 000 → ≤ 7 000 input tokens; Haiku cost per request ≈ $0.0007, a 20-turn conversation with 28 requests ≈
  $0.02 [INFERENCE]. Prompt caching: the system prompt and tool list are a stable prefix (Anthropic caching via
  OpenRouter applies automatically only with `cache_control`; not used in v1, revisit if cost matters).
- `chatJson` (`src/lib/ai/chat.ts:63`) has no tool support; a sibling `chatTools(target, model, messages, tools,
  options)` returns the raw message (content and tool calls) parsed with zod, reusing `aiRequest`, `readJson`,
  `replyError` and the cost accounting. The loop itself lives in `src/lib/assistant/loop.ts`.

## 3. Text-to-speech

- `POST /api/v1/audio/speech { model, input, voice, response_format, provider }` returns a raw byte stream by default;
  `response_format` defaults to `pcm`; `wav` only for Gemini; HeyGen and Gemini return 400 for `mp3`; MiniMax returns
  `pcm` only after the whole clip is synthesized; `output_delivery: "url"` falls back to the stream under ZDR
  (documented, TTS guide). → The current Test (`src/lib/ai/test.ts:39`, `response_format: "mp3"`) fails for the
  suggested `google/gemini-2.5-flash-tts`; 014 switches every TTS request to PCM and wraps it in a 44-byte WAV header for
  the Test preview.
- PCM sample rates (documented): Azure MAI "`pcm` (24 kHz mono)", Gemini "24 kHz mono" (wav), HeyGen "`pcm` only (44.1 kHz
  mono)". ElevenLabs models through OpenRouter: rate **not documented** → T001 measures (expected 24 kHz [INFERENCE]).
  `ttsFormat()` holds a table by model prefix with 24 kHz as default; the worklet resamples, so a wrong guess only
  changes pitch until fixed, never breaks playback.
- Voices (measured-public, `/audio/speech/models`):
  - `microsoft/mai-voice-2.1-flash`: 97 voices with ids like `pl-PL-Harper:MAI-Voice-2.1-Flash`,
    `pl-PL-Grant:MAI-Voice-2.1-Flash`; the voice's locale sets the language; formats `mp3`, `pcm`; stream format
    `audio` only.
  - `elevenlabs/eleven-flash-v2.5`: 21 preset names (`sarah`, `george`, …), multilingual; formats `mp3`, `pcm`; `speed`
    0.7–1.2; `stream_format` `audio`/`sse`; 40 000-character request limit.
  - `google/gemini-3.8-flash-tts`: 30 voice names (`Zephyr`, `Puck`, `Kore`, …), language from the text; formats `pcm`,
    `wav`.
- **Validator bug**: `src/lib/ai/models.ts:15` validates the TTS voice with `^[\w-]{1,120}$` for both providers, which
  refuses MAI ids (`:` and `.`). The ElevenLabs direct voice is a URL path segment (`/v1/text-to-speech/{voice}`), so it
  keeps the strict rule; OpenRouter voices are JSON values and get `^[\w.:-]{1,120}$`.
- Prices per character (measured-public): MAI 2.1 Flash $15/M, ElevenLabs Flash v2.5 / v4-turbo / v3-conversational
  $40/M, ElevenLabs v3 / v4 / multilingual-v2 $80/M, Gemini 3.8 Flash TTS $9/M audio tokens.
- Not ZDR (requests fail with `no_zdr_endpoint` because every OpenRouter request carries `zdr: true`): Fish, MiniMax,
  Grok TTS, Qwen TTS. Voxtral has no Polish preset voice.
- ElevenLabs direct: `POST /v1/text-to-speech/{voice_id}/stream?output_format=pcm_24000` with `{ text, model_id }`
  streams raw PCM (documented API reference); generated audio is kept in the account's history unless deleted
  (`DELETE /v1/history/{history_item_id}`); the id is returned in the `history-item-id` response header
  [INFERENCE from the API reference, unverified: no ElevenLabs key] → SR-011 deletes best effort; T001 verifies when a
  key exists. `pcm_44100` needs a paid tier; `pcm_24000` does not (documented pricing page) [to re-check].
- First-byte latency and Polish naturalness of both candidates: **unmeasured** → T001 (owner listens to the same five
  sentences from both and picks).

## 4. End of turn and continuous listening

- Repo-measured (011 T001, path b): `partial_transcript` events ~1 s behind speech carry the whole uncommitted text and
  `turn_probability`; VAD committed ~1.5 s into silence (`vad_silence_threshold_secs: 1.5`, not settable through
  OpenRouter as far as known); a manual commit (`commit: true` on an empty chunk) answered in 0.1 s.
- The relay forwards only `text` today (`src/relay/session.ts`); 014 adds the optional `turn` number to `partial`
  frames (protocol v1, additive and optional; both ends parse frames with zod `strictObject`, so the client and relay
  schemas change together in `src/relay/protocol.ts`, which both import).
- Relay limits that conflict with a conversation: `MAX_COMMITS = 5` per socket (`session.ts:84`) → 100 for purpose
  `assistant`; idle 15 s without frames → not hit because the browser streams frames (zeros while speaking)
  continuously; cap = reserved seconds ≤ 600 → the conversation's listening cap.
- Path (a), ElevenLabs direct: the same Scribe events; whether `turn_probability` is present there is unverified (no key)
  → the client treats it as optional.
- Scribe bills per session time including silence ($0.22/h on OpenRouter, 011 research) → streaming zeros while the
  assistant speaks costs nothing extra; a 10-minute conversation's STT costs ≈ $0.037.

## 5. Browser audio

- **iOS audio session**: Safari infers the session from use; `getUserMedia` switches it to play-and-record, which can
  route playback to the earpiece or lower it. Setting `navigator.audioSession.type = "play-and-record"` (Safari 17+)
  before capture and playing through Web Audio keeps the speaker route; `<audio>` and `speechSynthesis` are not used
  (third-party, https://samueleddy.com/writing/ios-safari-audio-sessions; MDN `BaseAudioContext.state`).
- **Unlock**: the `AudioContext` must be created or resumed inside the user gesture; it may be suspended again after an
  interruption, so `resume()` is called before each playback (documented, MDN).
- **AudioContext sample rate**: one context created in the tap at the device rate; the PCM from TTS (24 kHz) is
  resampled linearly in the worklet. A second context for capture is not needed: 011's capture worklet already runs on
  a context; the assistant uses the same context for capture (worklet `live-voice`) and playback (worklet
  `assistant-playback`), both registered in `/audio-worklet.js`.
- **Echo cancellation**: Chrome 141 added `echoCancellation: "all" | "remote-only"` and only `"all"` cancels the page's
  own playback (third-party, chrome-platform-showcase). iOS produces phantom barge-ins. → Half-duplex with zero frames;
  barge-in by voice is a later feature after AEC is verified per device.
- **Wake lock**: `navigator.wakeLock.request("screen")` works in home-screen web apps from iOS 18.4 (documented, WebKit
  blog 18.4); it is released when the page is hidden, and the microphone is muted in the background on iOS (WebKit bug
  226620) → the conversation ends on `visibilitychange` to hidden.
- **MediaSource**: on iPhone only as `ManagedMediaSource` (Safari 17.1); not used.
- **Playback worklet**: a ring buffer of 30 s at the context rate (~5.8 MB of Float32 at 48 kHz [INFERENCE], allocated
  once per conversation); the main thread posts `Int16Array` chunks (transferred), an `end` marker per turn, and
  receives `level` (every 50 ms) and `drained` messages. 128-frame render quanta; underrun outputs silence and reports
  `starved` so the orb shows "thinking".

## 6. Security patterns (OWASP Top 10 for LLM applications 2025)

- **LLM01 prompt injection** (https://genai.owasp.org/llmrisk/llm01-prompt-injection): notes, 012 analyses, 013
  descriptions, record names and e-mail text are untrusted. Delimit and sanitize tool data; but assume the model can be
  steered, so make the blast radius small: no outbound tools, propose-only writes, member confirmation.
- **LLM02 sensitive information disclosure / LLM05 improper output handling**: answers are spoken aloud → short; output
  rendered as text; links only from server data.
- **LLM06 excessive agency** (https://genai.owasp.org/llm062025-excessive-agency): small allow-list of typed tools; no
  generic query; the agent never runs a write; server-side permission checks per call.
- **LLM10 unbounded consumption** (https://genai.owasp.org/llmrisk/llm10:2025-unbounded-consumption): per-turn tool
  and request caps, `max_tokens`, conversation and daily caps, idle and silence ends.
- **Voice confirmation**: read-back from the structured proposal, deterministic phrase match on a committed transcript
  after playback ends within ~10 s, on-screen button always available, tap for deletes/bulk/outbound, log the
  confirmation (we log `confirmed_via`, not the phrase; A-2).

## 7. Cost model (documented prices, [INFERENCE] arithmetic)

10-minute conversation: member speaks 3 min, assistant speaks ~1 700 Polish characters, 20 turns, 8 tool calls, 28
model requests.

| Part | Default (Haiku 5.5 + MAI Flash) | Alternative (Gemini 3.8 Flash + ElevenLabs Flash) |
|---|---|---|
| STT (Scribe v3 Live, 10 min) | $0.037 | $0.037 |
| LLM (28 × ~6 000 in, ~80 out) | $0.018 | $0.13 |
| TTS (1 700 chars) | $0.026 | $0.068 |
| **Total** | **≈ $0.08** | **≈ $0.24** |

Worst-case member day at defaults (150 turns ≈ 210 requests, 150 × 600 spoken characters, 60 min listening): LLM $0.13,
TTS $1.35, STT $0.22 → ≈ $1.70 (SC-004 bound $2.50 leaves room for the alternative LLM).

## 8. Reuse in this repository (checked 2026-12-19)

| Need | Existing code |
|---|---|
| Live STT, both paths, mint, minutes, ZDR gate | `src/lib/live/mint.ts:29` (`mintLive`), `settings.ts` (`secondsUsedToday`, `relayAllowed`), `src/components/recorder/live.ts` (`openLive`, transports, pre-ready buffer), `src/relay/*` |
| Orb and partial text | `.voice-orb`, `.voice-level`, `text-partial` (`src/app/motion.css:119-165`, DESIGN.md §7) |
| Provider calls | `aiRequest`, `readJson`, `errorCode`, `ZDR` (`src/lib/ai/providers.ts`); `aiConfig()` (`settings.ts:70`) |
| Fixed read queries, route maps | `src/lib/live/queries.ts` (open deals, closing, tasks, last contact, won/lost, `dayWindow`, `periodWindow`), `intent.ts` (`ROUTES`, `PAGE_HREF`, `hrefOf`) |
| Record search with Polish stems | `stems()`, `score()` (`src/lib/extraction/context.ts:57,78`) |
| Lists, views, pipelines | `listViews` (`src/lib/views/store.ts:28`), `listHref`, `encodeFilters`, `LIST_PATH` (`views/config.ts`), `?pipeline=` (`deals/page.tsx:33`) |
| Writes | `createTask` (`tasks.ts:119`, has `conn`), `completeTask` (:152), `updateTask` (:134), `moveDeal` (`deals.ts:248`, own transaction + `MoveUndo`), `updateDeal` (:215, has `conn`), `addNote` (`notes.ts:46`), `currentValues` (`extraction/context.ts:171`), input schemas (`crm-input.ts`) |
| History and Undo | `voice_change` (`schema.ts:441`, `note_id` nullable), `voiceChangesFor` (`extraction/read.ts:40`), `undoConfirm` stamps (`extraction/apply.ts:326`), sealed tokens (`encryptSecret` with AAD, `proposals-actions.ts:14-48`) |
| 012 / 013 data | `insightFor(subject)` (`insights/read.ts:77`), `latestResearch(companyId)` (`research/apply.ts:61`) |
| Sanitising | `plain()` (`extraction/schema.ts:40`) |
| Limits | `allow()` (`rate-limit.ts:10`), Warsaw days (`warsaw.ts`) |
| Fakes | `e2e/fake-ai/server.mjs`: chat, `/audio/speech` (fixed MP3), ElevenLabs TTS, realtime sockets with `/__live` scripts |

Gaps found: `moveDeal`, `completeTask` and `updateTask` open their own transactions or take no `conn`, so confirm's
single transaction needs an optional `conn` on each (drizzle nests `conn.transaction` as a savepoint); `voice_change` has
no source column, so the timeline cannot tell an assistant change from a note's.

## 9. Alternatives considered

- **Speech-to-speech (OpenRouter Realtime)**: 0.6 s to first audio but alpha, no caller transcript on GPT-Realtime, and
  Polish unmeasured → 015, on the same tool layer.
- **ElevenLabs Agents**: $0.08/min + LLM, retention unlimited by default, client tools in the browser, a second vendor
  holding CRM tool results, and the owner has no ElevenLabs key → no.
- **Browser `speechSynthesis`**: free, but Polish voices vary per device, it shares the audio-session problems on iOS,
  and it cannot be paced with the microphone gate reliably → no.
- **Streaming LLM text (SSE)**: saves ~0.4 s on a 60-token answer [INFERENCE]; deferred to the SC-001 fallback (§1).
- **Spoken filler clip ("Sprawdzam…")**: one TTS call per voice/model, cached; an earcon gives the same "heard you"
  signal at no cost (A-4).
- **One pending change per tool call (several at once)**: harder to read back and confirm by voice; one at a time.
- **Re-using 006 proposals (a note per voice command)**: 006 needs a stored note and version; the assistant has no note
  and needs direct ops (complete, move) that 006 has no kind for → separate pending change with the same lib writes.

## 10. T001 probe plan (owner's key in `.env.probe`, budget cap $2)

Run from the server (never the browser), results with dates appended here. Nothing committed but this file.

1. `GET /api/v1/key` (works, limit and usage).
2. Tool calling under `zdr` + `require_parameters`: the 19 tool schemas, `tool_choice: "auto"`, `parallel_tool_calls:
   true`, for `anthropic/claude-haiku-5.5`, `google/gemini-3.8-flash`, `openai/gpt-5.4-mini`: accepted or
   `no_zdr_endpoint`; 20 scripted Polish questions (list below), check the tool and arguments chosen, latency (TTFT,
   total), cost. Pick A-5.
3. TTS, `response_format: "pcm"`, the same five Polish sentences on `microsoft/mai-voice-2.1-flash`
   (`pl-PL-Harper`, `pl-PL-Grant`) and `elevenlabs/eleven-flash-v2.5` (`sarah`, `george`): time to first byte, bytes per
   second (→ sample rate), total time, cost header or generation record; save WAVs locally for the owner to listen.
   Pick A-6 with the owner.
4. Gemini TTS with `mp3` → expect 400; with `pcm` → 24 kHz.
5. Scribe through the relay URL with `commit_strategy=vad`: `turn_probability` distribution at sentence ends vs mid-
   sentence pauses on 10 recorded utterances (tune FR-005's 0.8 / 0.3).
6. If an ElevenLabs key is available: `/stream?output_format=pcm_24000`, the `history-item-id` header and the delete.

Scripted questions (Polish): "Co mam dziś do zrobienia?", "A jutro?", "Ile mam otwartych szans?", "Ile szans zamyka się
w tym tygodniu?", "Kiedy ostatnio rozmawialiśmy z Nowakiem?", "Pokaż Acme", "Pokaż moje szanse w negocjacjach",
"Przełącz na widok Gorące leady", "Pokaż lejek Partnerzy", "Przygotuj mnie do spotkania z Kowalską", "Co dziś?",
"Przesuń Acme do negocjacji", "Odhacz zadanie oddzwonić do Nowaka", "Przełóż to zadanie na piątek", "Dodaj notatkę do
Acme: klient prosi o rabat", "Zmień kwotę szansy Acme na 30 tysięcy", "Ile wygraliśmy w tym kwartale?", "Co Nowak
ostatnio mówił?", "Jakie są następne kroki w szansie Acme?", "Czym zajmuje się firma Bałtyk Logistyka?".

## T003 result (2026-12-19, compose stack, production build, Chromium)

One `AudioContext` created in the tap runs both processors of `/audio-worklet.js` (`live-voice` capture and
`assistant-playback`); 24 kHz PCM plays on the 48 kHz context (worklet unit test at 48 000 and 44 100 Hz; e2e
`voice-assistant.spec.ts` plays fake PCM end to end). `Permissions-Policy` now carries `screen-wake-lock=(self)`. Firefox
and iOS were not checked on this machine (left to T033).
