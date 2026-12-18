# Implementation Plan: Voice notes

**Branch**: `feature/005-voice-notes` (on top of 004) | **Spec**: `specs/005-voice-notes/spec.md`

## Data (migration `0006_voice_notes`, numbering after 004's)

```
note  + kind gains 'voice'
      + client_id uuid unique (idempotent upload), audio_path text, audio_mime text, audio_bytes int,
        duration_ms int, audio_deleted_at timestamp,
        transcript_status text check in ('pending','waiting_provider','done','failed'), transcript_error text,
        transcript_language text, transcribed_at timestamp, attempts int not null default 0
      body becomes nullable for kind 'voice' (check: kind <> 'note' or body is not null)
      parent check: kind = 'voice' allows zero parents (inbox), every other kind exactly one
app_setting + 'recording_retention' (JSON { days: number | null }), default 30 when absent
```

## Modules

- `src/lib/audio.ts`: MIME allow-list with magic-byte sniffing (`webm` 1A45DFA3, `mp4`/`m4a` `ftyp` at 4, `ogg`
  `OggS`, `mp3` ID3/FFFB, `wav` RIFF…WAVE) and extension map; unit-tested with real headers.
- `src/lib/recordings.ts`: `RECORDINGS_DIR` (`/app/data/recordings`, env `RECORDINGS_DIR` for host runs), `saveAudio(id,
  bytes, ext)` (write to temp + rename), `openAudio(note)`, `deleteAudio(note)`; paths built only from UUIDs.
- `src/lib/voice-notes.ts`: `createVoiceNote({ clientId, parent, authorId, file })` (insert on conflict (client_id) do
  nothing → return existing), `assignVoiceNote`, `voiceInbox()`, `retryTranscription`, `deleteVoiceNote` (row + file).
- `src/lib/ai/transcribe.ts`: `transcribe({ audio, mime, language, keyterms })` dispatching on `aiConfig().stt`:
  ElevenLabs `POST /v1/speech-to-text` multipart (`model_id`, `file`, `language_code`, `keyterms`), OpenRouter
  `POST /api/v1/audio/transcriptions` JSON base64 with `provider: { zdr: true }`; zod-validated responses; 120 s timeout;
  errors mapped to the codes from 004.
- Privacy before real recordings leave the server (constitution V, voice-ai item 5): confirm what ElevenLabs keeps
  for speech-to-text (history, logging; its `enable_logging=false` zero-retention option and which plans allow it) and
  record it in `research.md`; send it when the plan allows, and say on Integrations what each provider keeps.
- Worker: queue `transcribe` (retryLimit 3, retryBackoff, singletonKey note id, teamConcurrency 2); job loads the note,
  sets `waiting_provider` when STT is not configured; a hook in `saveFunctions` (004) re-queues waiting notes.
  Queue `recordings-cleanup` daily 03:30 Europe/Warsaw: delete files older than the retention, set `audio_deleted_at`.
- Upload route `src/app/api/voice-notes/route.ts` (POST, `memberForRequest`, `request.formData()` with size guard via
  `Content-Length` and a byte counter, rate limit 60/h/member) → `createVoiceNote` → `boss.send("transcribe")`
  (pg-boss client in the web process: `src/lib/queue.ts`, `send` only). Playback route
  `src/app/api/voice-notes/[id]/audio/route.ts` (GET, `memberForRead`, streams the file with `Content-Type` from the
  allow-list, `Cache-Control: private, no-store`, supports `Range` for Safari).
- `next.config.ts`: `experimental.proxyClientMaxBodySize` raised to 26 MB for `/api/voice-notes` (the proxy buffers
  bodies; ADTsunami sets the same option).

## Client

- `src/components/recorder/recorder.tsx` (client): MediaRecorder with the first supported of
  `audio/webm;codecs=opus`, `audio/mp4`, `audio/ogg;codecs=opus`; 10-minute cap; level meter from an `AnalyserNode`;
  `aria-live` status; 44 px button; floating on phones (bottom right above the safe area), in the top bar from `md`.
  Context from the current pathname (`/people/<id>`, `/companies/<id>`, `/deals/<id>`).
- `src/components/recorder/queue.ts`: IndexedDB store `pending` (`{ clientId, blob, mime, durationMs, parent, createdAt,
  tries }`) with raw IndexedDB (or `idb` if the code gets long: decide at implementation, record the reason); `flush()`
  on `online`, on load and after each recording; badge with the count; cleared on sign-out (`account-menu` sign-out
  handler calls `clearQueue()`).
- Timeline renders voice notes: `<audio controls preload="none" src="/api/voice-notes/<id>/audio">`, duration, status
  chip, transcript, Retry; Voice inbox page `(app)/voice/page.tsx` with assign form (record type + search select).
- Integrations: retention field (days, or "Keep forever").

## Test doubles

- The fake provider server from 004 gains STT endpoints that return a fixed transcript for any audio and errors for a
  magic header; e2e records with Chromium's fake media device (`--use-fake-device-for-media-stream`,
  `--use-fake-ui-for-media-stream`, optional `--use-file-for-fake-audio-capture` with a committed 3 s WAV).
- `compose.yaml`: named volume `recordings` mounted at `/app/data/recordings` for web and worker.

## Tests

- Unit: `audio.test.ts` (sniffing, mismatch refused), queue logic with `fake-indexeddb`? No: keep queue logic thin and
  cover it in e2e (offline via `context.setOffline`).
- DB: `voice-notes.db.test.ts` (idempotent create, parent rules, inbox, assign, retention cleanup deletes files and keeps
  text, delete removes file), transcribe job with `fetch` mocked (success, provider error → failed, no provider →
  waiting_provider then re-queued).
- E2E: `voice-notes.spec.ts` (record on a person page → transcript appears from the fake; offline record → badge →
  online → uploaded once; permission denied message; playback 200 for members, 401 signed out; retention setting).
