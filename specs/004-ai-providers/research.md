# Research: Speech and AI providers (2026-12-17)

Sources were read the same day; recheck before relying on exact field names.

## OpenRouter

- **Key check**: `GET https://openrouter.ai/api/v1/key` with `Authorization: Bearer <key>` returns `data` with the
  key's label, limit and usage, `budgets` (guardrail, workspace and key limits, `effective_budget`) and
  `allowed_data_regions`. A 401 means a bad key.
  Source: https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
- **Speech-to-text**: `POST /api/v1/audio/transcriptions`, JSON `{ model, input_audio: { data: <base64>, format: "webm"|"mp4"|"m4a"|"ogg"|"wav"|... }, language?, keyterms?, provider?: { zdr: true } }`
  or OpenAI-style multipart (`file`, `model`, `language`, `keyterms[]`); multipart cap 25 MB; upstream timeout 60 s,
  so long notes must be split. Response `{ text, usage: { seconds, cost } }`. `keyterms` (up to 1000) biases names:
  feed the team's contact and company names. ElevenLabs is available as `elevenlabs/scribe-v2` (diarize, keyterms).
  Source: https://openrouter.ai/docs/guides/overview/multimodal/stt
- **Text-to-speech**: `POST /api/v1/audio/speech` (OpenAI-compatible); models include `elevenlabs/eleven-v4`,
  `google/gemini-2.5-flash-tts`, `mistralai/voxtral-mini-tts-3-0` (list: `GET /api/v1/models?output_modalities=speech`).
  Source: https://openrouter.ai/announcements/announcing-audio-apis
- **Structured output**: chat completions with `response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }`
  on models whose `supported_parameters` include `structured_outputs`; generate the schema with zod 4's
  `z.toJSONSchema`, then parse the answer with the same zod schema.
- **Privacy**: `provider.zdr: true` routes only to zero-data-retention endpoints; `allowed_data_regions` on the key
  can pin Europe. Recommended default for Hydrophone: `zdr: true` on every request (constitution V).

## ElevenLabs (direct)

- **Base URLs**: `https://api.elevenlabs.io`, EU data residency `https://api.eu.residency.elevenlabs.io` (needs an EU
  residency workspace). Offer the EU host as an option on the provider card.
- **Key check**: `GET /v1/models` (header `xi-api-key`), read-only; 401 for a bad key. Keys can be scoped; transcription
  needs the speech-to-text permission, so the Test action is the real proof.
  Source: https://elevenlabs.io/docs/api-reference/models/list
- **Speech-to-text**: `POST /v1/speech-to-text` multipart (`model_id=scribe_v3`, `file`, `language_code=pol`,
  optional `keyterms`, `diarize`); realtime `scribe_v3_live` over WebSocket with single-use tokens (needed only for
  live dictation, not for 004/005). Source: elevenlabs/skills `speech-to-text/SKILL.md` (official, MIT).
- **Text-to-speech**: `POST /v1/text-to-speech/{voice_id}` (`model_id`, `text`), returns audio (mp3 by default).

## Defaults (provisional, owner to validate on real Polish notes)

| Function | Provider | Model | Why |
|---|---|---|---|
| LLM (understanding) | OpenRouter | `google/gemini-3.8-flash` | Recent fast tier from a major vendor with structured outputs, 1M context; alternative `anthropic/claude-haiku-5.5` (cheaper) |
| STT | ElevenLabs | `scribe_v3` | Best Polish WER found in research (Scribe v2 6.32% on Polish ASR Leaderboard v2; v3 reports 27% fewer errors); via OpenRouter only `scribe-v2` |
| TTS | ElevenLabs | multilingual model from `GET /v1/models` with Polish in `languages`; voice chosen by the owner | Polish quality; no default voice is assumed |

Prices change: show them as links to the provider pages, never hard-code them in the UI.
