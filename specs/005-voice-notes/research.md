# Research: Voice notes (2026-12-17)

Sources read the same day; recheck before relying on exact field names.

## ElevenLabs speech-to-text

- **Request** (https://elevenlabs.io/docs/api-reference/speech-to-text/convert): `POST /v1/speech-to-text`, multipart:
  `model_id` (required), `file`, `language_code` (ISO-639-1 or -3; `pl`/`en` are accepted), `keyterms` (list, repeated
  form field; at most 1000 terms, each ≤ 50 characters and ≤ 5 words, none of `< > { } [ ] \`; +20 % cost, and over 100
  terms a 20 s minimum billable duration), `timestamps_granularity` (`none` keeps the answer small),
  `tag_audio_events`. Hosts: `api.elevenlabs.io`, EU residency `api.eu.residency.elevenlabs.io` (same path).
  Hydrophone sends at most 100 keyterms (the most recently changed people and companies), so the 20 s minimum never
  applies.
- **Answer**: `{ language_code, language_probability, text, words[], transcription_id?, audio_duration_secs? }`.
- **What ElevenLabs keeps** (https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode): by default it retains
  request and response data (audio in, transcript out) under its privacy policy, and keeps backups of deleted items for
  up to 30 days. **Zero Retention Mode** (`enable_logging=false` query parameter on `/v1/speech-to-text`) deletes inputs
  and outputs once the request completes, but only **Enterprise** customers may use it; other accounts are refused
  (documented for the realtime API, "may only be used by enterprise customers" for this endpoint).
- **Decision**: Hydrophone does not send `enable_logging=false` (a non-Enterprise team would get every transcription
  refused). Instead, once the transcript is saved on the note it calls `DELETE /v1/speech-to-text/transcripts/{transcription_id}`
  (https://elevenlabs.io/docs/api-reference/speech-to-text/delete), which removes audio and text from the account's
  history at once (debugging/moderation logs and 30-day backups may still hold it). Best effort: a failed delete does not
  fail the note. Integrations says this on the ElevenLabs card. If the team moves to Enterprise, add
  `?enable_logging=false` to the request in `src/lib/ai/transcribe.ts`.

## OpenRouter speech-to-text

- https://openrouter.ai/docs/guides/overview/multimodal/stt: `POST /api/v1/audio/transcriptions` JSON
  `{ model, input_audio: { data: <base64>, format: webm|m4a|ogg|mp3|wav }, language, keyterms[], provider: { zdr: true } }`;
  answer `{ text, usage: { seconds, cost } }`. `provider.zdr: true` routes only to zero-data-retention endpoints (sent on
  every request). Upstream timeout 60 s: fine for notes up to 10 minutes at 64 kbit/s (about 5 MB). Models without
  keyterm support refuse the request (400): Hydrophone asks once more without keyterms. The Integrations Test sends a
  keyterm too, so such a model shows there.
- Upload limit: 12 MB (10 minutes at 160 kbit/s), below the 25 MB the spec allows, to bound transcription cost.

## Browser recording

- `MediaRecorder` types: `audio/webm;codecs=opus` in Chrome, Android, Firefox and Safari 18.4+ (WebM recording
  arrived in Safari 18.4); `audio/mp4` (AAC) on older Safari and iOS; `audio/ogg;codecs=opus` as a last resort. The
  recorder takes the first one `MediaRecorder.isTypeSupported` accepts, at 64 kbit/s.
- Magic bytes for the server's allow-list: WebM/Matroska `1A 45 DF A3`, MP4 `ftyp` at offset 4, Ogg `OggS`, MP3 `ID3` or
  an 11-bit frame sync, WAV `RIFF`…`WAVE`.
- Offline queue: raw IndexedDB (one store, four operations), no `idb` dependency. Web Locks serialise uploads across
  tabs where available; the server's unique `client_id` de-duplicates the rest.
- iOS Safari (not verified on a device here): records WebM on 18.4+, `audio/mp4` before; the playback route answers
  `Range` requests (206), which Safari needs for `<audio>`. A recording stops and is saved when the app goes to the
  background or the system takes the microphone (a call).
