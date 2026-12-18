# Feature Specification: Voice notes

**Feature Branch**: `feature/005-voice-notes` (stacked on `feature/004-ai-providers`)
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: AQUA queue item 005: "Voice notes: record (MediaRecorder), offline queue (IndexedDB), upload, transcription in the worker, retention setting"

## User Scenarios & Testing

### User Story 1 - Speak instead of typing (Priority: P1)

After a call, a member taps the microphone (always reachable: floating button on phones, top bar on desktop), speaks
for up to 10 minutes and taps stop. When recorded on a person, company or deal page the note belongs to that record;
otherwise it lands in the Voice inbox. Within seconds the note shows "Transcribing…", then the transcript.

**Acceptance Scenarios**:

1. **Given** a person page, **When** the member records 20 s and stops, **Then** a voice note appears on the person's timeline with a player, its length and "Transcribing…", and later the transcript.
2. **Given** the home page, **When** the member records, **Then** the note appears in the Voice inbox, unassigned.
3. **Given** the microphone permission is denied, **Then** the button explains how to allow it; nothing is recorded.
4. **Given** 9 minutes recorded, **Then** the recorder warns; at 10 minutes it stops and keeps what was recorded.

### User Story 2 - Record without a connection (Priority: P1)

In a car park with no signal the member records; the note waits on the phone (a badge shows "1 waiting") and uploads
by itself when the connection returns, even after the app was closed and opened again.

**Acceptance Scenarios**:

1. **Given** offline, **When** a note is recorded, **Then** it is kept on the device and the badge counts it.
2. **Given** a waiting note, **When** the app is online again (event or next start), **Then** it uploads once; a retry after a lost response never creates a second note.
3. **Given** a waiting note older than 7 days or a full device, **Then** the member sees it and can play, retry or discard it.

### User Story 3 - Transcription that can fail visibly (Priority: P1)

Transcription runs in the background with the configured speech-to-text provider, in Polish by default, biased
towards the team's contact and company names. A failure shows on the note with the reason and a Retry button.

### User Story 4 - Recordings do not live forever (Priority: P2)

On Integrations a member sets how long recordings are kept (default 30 days, or forever). A daily job deletes older
audio files; transcripts stay. Deleting a voice note deletes its file at once.

### Edge Cases

- Browsers record different formats (webm/opus on Chrome and Android, mp4/aac on Safari and iOS); both are accepted.
- Upload limits: 25 MB and 10 minutes; anything else is refused with a clear message and stays on the device.
- No speech-to-text provider configured: notes are saved and marked "Waiting for a transcription provider"; they are transcribed once one is set.
- A record deleted while its note waits on the device: the note uploads into the Voice inbox instead.
- Two tabs: uploads are de-duplicated by the note's client-generated id.

## Requirements

- **FR-001**: Members MUST be able to record a voice note from any signed-in page; context (person, company, deal) comes from the page.
- **FR-002**: Recordings MUST be stored on the device until the server confirms them (IndexedDB), and upload automatically when online, idempotently by client id.
- **FR-003**: The server MUST store the audio file on a volume, create the note at once, and queue a transcription job.
- **FR-004**: The worker MUST transcribe with the configured STT provider and model (`aiConfig()` from 004), language Polish unless the member's locale is English, with up to 200 keyterms from recent people and company names, and save text, language and duration; failures record a code and allow retry; at most 3 automatic attempts.
- **FR-005**: Voice notes show on timelines with a player (authorised stream), duration, status and transcript; the Voice inbox lists unassigned and failed notes; a member can assign an unassigned note to a person, company or deal.
- **FR-006**: Retention setting (days or forever) with a daily cleanup job; deleting a note deletes its file.
- **FR-007**: Strings pl/en; recorder UI meets 44 px targets, shows elapsed time, a live level indicator, and announces state changes to screen readers.

### Security Requirements

- **SR-001**: Upload and playback are route handlers guarded by `memberForRequest` / `memberForRead`; files are served only to members, with `Content-Type` from the stored MIME allow-list, `Content-Disposition: inline`, `Cache-Control: private, no-store`, and the API sandbox CSP.
- **SR-002**: Uploads: MIME allow-list (`audio/webm`, `audio/mp4`, `audio/ogg`, `audio/mpeg`, `audio/wav`) checked against magic bytes; size ≤ 25 MB; file names are generated (`<uuid>.<ext>`), never taken from the client; path traversal impossible.
- **SR-003**: Rate limit uploads per member (60 per hour) and transcriptions per instance (concurrency 2).
- **SR-004**: Transcripts are untrusted text: rendered as text, never interpreted; provider errors are reduced to codes.
- **SR-005**: The service worker never caches audio or API responses; IndexedDB data is cleared on sign-out.

## Assumptions (provisional, owner asleep; confirm or change)

- No live (streaming) transcription in this feature; batch after stop is enough for notes.
- Waveform display is not needed; a simple level meter while recording and a native `<audio>` player after.
- Audio stays on the Docker volume of the web container's host (decided in deploy); no object storage.
