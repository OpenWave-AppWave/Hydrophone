# Research: Sales conversation insights (2026-12-18)

Re-checked before coding (T001, 2026-12-18): the ElevenLabs fields in §1 are unchanged (`diarize`, `timestamps_granularity`
with `word`, `words[].speaker_id`, `words[].type` in `word`/`spacing`/`audio_event`, and the three speaker options never
sent); pg-boss 12.42.1 has the `stately` policy and `schedule(name, cron, data, options)`; Node 24.20 has
`fs.openAsBlob` and `fs.promises.statfs`. The one change is OpenRouter's diarization, below §1.

Starts from the ResearchSalesAI brief (section A, "Conversation analysis"). The owner changed two of its defaults:
whole calls and meetings are recorded in v1, and analysis also runs automatically (debounced, per deal). Sources were
read on 2026-12-18; check exact field names again before implementing.

## 1. ElevenLabs Scribe: diarization and long files

Request: `POST https://api.elevenlabs.io/v1/speech-to-text` (multipart). This is the path `transcribe.ts:50-58` already
uses.

| Field | Use here | Fact |
|---|---|---|
| `diarize=true` | yes | Labels which speaker is talking. |
| `timestamps_granularity=word` | yes | Each word in `words[]` gets `start`, `end` and `speaker_id` (`"speaker_0"`, …). Today the code sends `none` (`transcribe.ts:53`). |
| `num_speakers` | no (null) | Maximum number of speakers, up to 32; null lets the model decide. |
| `diarization_threshold` | no | Only allowed when `num_speakers` is null; the default is about 0.22. |
| `tag_audio_events=false` | yes (already) | Otherwise sounds such as "(laughter)" are tagged. That is emotional context, so it stays off (see §3). |
| `detect_speaker_roles` | no (spec Assumptions) | Labels speakers `agent`/`customer`; costs 10% more; cannot be combined with multichannel. |
| `infer_speaker_names` | no | Names speakers from what is said. Not available in data-residency environments (the `eu` key option). |
| `use_speaker_library` | **never** | Matches voices against speakers registered in the workspace, i.e. voiceprints across recordings (see §3). |
| `enable_logging=false` | as today | Zero retention, Enterprise only. Otherwise `forgetTranscript` deletes the history entry (`transcribe.ts:65`). |
| `webhook=true` | no | Asynchronous result. Needs a public webhook endpoint and secret, so v1 stays synchronous. |

Limits:

- Files must be under 5 GB, and up to 15 hours long in standard mode.
- Files longer than 8 minutes are split into 8-minute chunks, transcribed up to 3 at a time. A 120-minute file uses
  concurrency 3. **[INFERENCE]** A 2-hour file (the cap) therefore finishes in minutes, not seconds, and the 120 s timeout
  (`transcribe.ts:12`) and the 300 s job expiry (`queue.ts:8`) are too short.
- Polish is in the "Excellent (≤ 5% WER)" group.

Sources:

- https://elevenlabs.io/docs/api-reference/speech-to-text/convert
- https://elevenlabs.io/docs/overview/capabilities/speech-to-text (FAQ "file size and duration limits", "Concurrency
  and priority", "Supported languages")

**OpenRouter speech-to-text** (`/audio/transcriptions`), re-checked on 2026-12-18 (T001), **does** diarize now:

- A top-level `diarize: true` with `response_format: "verbose_json"` labels each word in `words[]` with `speaker`
  (a number) and, where the provider returns one, `speaker_label` (`"speaker_0"`). Models that cannot diarize answer
  400. Source: https://openrouter.ai/docs/guides/overview/multimodal/stt.md ("Verbose Transcripts", request table).
- Whether a model can is published per endpoint: `GET /api/v1/audio/transcriptions/models/<author>/<slug>` lists
  `supported_parameters.diarize` (`{ "type": "boolean" }`). `elevenlabs/scribe-v2` (the owner's current STT model) has
  it on its only endpoint (ElevenLabs).
- One live check with the owner's key (2026-12-18, `elevenlabs/scribe-v2`, the 2-second Polish sample, `provider.zdr:
  true`): 200, `words[]` with `word`, `start`, `end`, `speaker: 0`, `speaker_label: "speaker_0"`; no `spacing` entries
  (unlike ElevenLabs' own `words[]`). Cost about $0.0001.
- Limits: base64 JSON to non-OpenAI/Groq providers is capped at the 25 MB multipart limit, and upstream providers time
  out after about 60 s of processing. **[INFERENCE]** That covers recordings up to roughly 50 minutes at the recorder's
  64 kbit/s, but a long file may time out upstream; ElevenLabs directly has neither limit.

Decision (owner's brief for 012): recordings are transcribed when the transcription function is ElevenLabs (any size up
to the 100 MB cap), **or** OpenRouter with a model whose endpoint lists `diarize` and a file of at most 25 MB. Otherwise
the recording waits (`needs_elevenlabs`) with a message naming the setting. ZDR routing stays on for the OpenRouter path.
The diarized OpenRouter request also sends `provider.options.elevenlabs.tag_audio_events: false` (provider-specific
options, same docs page) so ElevenLabs' endpoint does not tag "(laughter)" (§3). **[INFERENCE]** that OpenRouter forwards
this field: documented for provider options in general, not checked live (the one allowed live call came first).

## 2. Recording in a browser

- `getUserMedia` records this device's microphone. **[INFERENCE, platform behaviour]** A PWA cannot capture the audio
  of a cellular call on the same phone. "Record in the app" therefore covers:
  - in-person meetings;
  - calls on speakerphone next to the device.

  Online meetings are uploaded from the meeting tool's own audio export. Capturing tab audio with `getDisplayMedia`
  works in Chromium on desktop only, so it is out of scope (spec Assumptions).
- Screen Wake Lock (`navigator.wakeLock.request("screen")`) keeps the screen from locking during a long recording.
  - Baseline since March 2025.
  - The lock is released when the page is hidden, so it must be requested again on `visibilitychange`.
  - Sources: https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API and
    https://dev.to/grixhub/keeping-a-long-phone-recording-alive-in-a-pwa-screen-wake-lock-plus-chunked-uploads-1aj5
    (published 2026-12-09; it also recommends `MediaRecorder.start(10_000)` timeslices saved as they arrive, so a
    crash loses seconds, not the meeting).
- Size of in-app recordings: the recorder asks for 64 kbit/s (`recorder.tsx:156`). Two hours (the owner's cap) of
  that is about 58 MB, inside the 100 MB cap. A WAV export is not: mono 16-bit 44.1 kHz is about 318 MB per hour, so
  100 MB holds about 18 minutes, and the upload dialog suggests M4A or MP3.
- Free space: `fs.promises.statfs(path)` returns `bavail` and `bsize` (Node ≥ 18.15,
  https://nodejs.org/api/fs.html#fspromisesstatfspath-options). The route refuses uploads below 2 × the cap.
- Upload path:
  - The current upload reads the whole multipart body into memory (`request.formData()`,
    `api/voice-notes/route.ts:43`) with a 12 MB cap (`audio.ts:26`).
  - Recordings need a streamed upload instead: the raw body is written to disk with a byte counter
    (`Readable.fromWeb` + `stream/promises.pipeline`, Node stdlib, https://nodejs.org/api/stream.html#streamreadablefromwebreadablestream-options).
  - The worker hands the stored file to `FormData` without loading it whole, using `fs.openAsBlob(path, { type })`
    (Node ≥ 19.8, https://nodejs.org/api/fs.html#fsopenasblobpath-options).
- The proxy matcher already exempts the voice upload path from the proxy, so the proxy does not buffer its body
  (`src/proxy.ts:68`). The recordings path needs the same entry.

## 3. Law and policy

**Recording a conversation you take part in (Poland).**

- Art. 267 of the Criminal Code covers eavesdropping by third parties, not recording by a participant (brief; Sailes:
  https://sailes.tech/blog/nagrywanie-rozmow-rodo).
- Recording, transcribing and analysing are still GDPR processing. They need an art. 6 basis, and the other party
  must be informed at the start of the call (brief; Telbit24:
  https://www.telbit24.pl/blog/nagrywanie-rozmow-telefonicznych-rodo).
- GDPR provisions that apply:
  - art. 6(1)(f): legitimate interest (documenting B2B talks);
  - art. 13: information when the data is collected from the person themselves;
  - art. 14: people only mentioned in notes;
  - art. 21: the right to object;
  - art. 22: no solely automated decisions (the analysis is advice only).
  - Text: https://eur-lex.europa.eu/eli/reg/2016/679/oj

**Voice as biometric data.** EDPB Guidelines 02/2021 (virtual voice assistants) treat voice data as special-category
biometric data (art. 9) when it is processed to identify a person uniquely, for example with voice templates.
Diarization only separates speakers within one file. It builds no template and identifies nobody. A speaker library
or matching voices across recordings would. Hence `use_speaker_library` is never sent, and labels are set by a member.
Source: https://edpb.europa.eu/system/files/2021-07/edpb_guidelines_202102_on_vva_v2.0_adopted_en.pdf (§3.8)

**EU AI Act art. 5(1)(f)** prohibits AI systems that infer the emotions of a natural person in the workplace (with
medical and safety exceptions). Members are at work during these conversations. The system therefore:

- sends no audio to an LLM;
- does not tag audio events;
- has no sentiment, emotion or personality field in the output schema;
- has a prompt that forbids inferring them.

Sources: https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-5 and the Service Desk FAQ
https://ai-act-service-desk.ec.europa.eu/en/ai-act/faq/emotion-recognition-prohibited-workplaceeducation-settings-or-these-purposes-eg-employee

**Monitoring of employees (Poland).** Art. 22³ § 4 of the Labour Code applies the e-mail monitoring rules (purpose
limits, notice to staff, inclusion in work rules) to "other forms of monitoring". Scoring members from their recorded
conversations would move the feature into that regime. That is one more reason why the analysis never assesses
members.
Source: https://serwis-uslugirozwojowe.parp.gov.pl/component/content/article/83370:monitoring-pracodawcy-kontrola-poczty-sluzbowej-pracownika-i-inne-formy-monitoringu

## 4. Model output and grounding

The brief recommends:

- A strict zod schema through `chatJson` (`src/lib/ai/chat.ts:52`): summary, qualification signals (budget, authority,
  need, timeline, decision process, champion, competition; BANT/MEDDICC-style names only), each `known`, `unknown` or
  `risk`, plus risks and next steps.
- Numbered sources (N1…Nn) and a citation required for every claim. Citations not in the list are rejected, like the
  alias rule in `extraction/prompt.ts:14`. When there is no evidence the answer is "unknown", never a guess.
- Keeping the data/instruction split and the `plain()` escaping (`extraction/prompt.ts:8,30`) against text in a note
  that tries to steer the model.

Strict-mode constraints carry over from 006 research (`specs/006-voice-to-crm/research.md`):

- every property required, with optional values as `nullable`;
- no `const`;
- no length limits in the schema; zod enforces them after parsing.

## 5. Jobs (pg-boss 12.42.1, installed)

- `stately` queues allow one queued and one active job per `singletonKey` (`node_modules/pg-boss/dist/types.d.ts:869`).
  A deal's analysis therefore never runs twice at once. A send while one job is waiting is dropped, and nothing is
  lost, because the job reads the notes when it runs.
- `sendDebounced` is a fixed-slot throttle: the first send runs at once, later ones go into the next slot
  (`manager.js:1752`, `getDebounceStartAfter` `:2149`). It does not wait for quiet.
- `upsert(name, data, { singletonKey, startAfter })` edits a queued job in place (`types.d.ts:823-845`).
- Chosen: a schedule every minute finds open deals whose newest eligible note is at least 3 minutes old and not yet
  covered by their analysis, and sends one stately job per deal. That is a real quiet-period debounce in one SQL
  query. It also picks up work lost while the worker was down (the same idea as `resumeExtractions`,
  `voice-notes.ts:147`) and needs no hooks in the five places that add notes.

## 6. Reuse in this repository (checked 2026-12-18)

- Proposals and confirm:
  - `voice_proposal.note_id` is NOT NULL (`schema.ts:261-282`).
  - `confirmProposals` and `dismissProposals` lock only `kind = 'voice'` notes (`apply.ts:57`, `apply.ts:355`).
  - `create_task` is applied through `taskInput` and `createTask` with `link` = `deal:<id>` / `person:<id>`
    (`apply.ts:109-115`, `:234-242`).
  - Undo (`apply.ts:280`) depends only on the note's status and version.
  - An analysis kept as a note of kind `analysis` with `extraction_status` and `extraction_version` therefore reuses
    Confirm, Undo and Dismiss unchanged, apart from the kind check.
- Status vocabulary: `extraction_status` already means "LLM running / proposals ready / applied / failed / nothing to
  propose" (`schema.ts:171`, `run.ts:49-61`), which is exactly the life cycle of an analysis.
- Retention: `cleanupRecordings` (`voice-notes.ts:260`) deletes the audio of every `kind = 'voice'` note older than
  the setting and keeps the transcript. Conversation recordings are voice notes, so they follow the same setting with
  no new code.
- Timelines read notes through `listNotes` (`notes.ts:28`), also on deals (`deals.ts:110`). Analysis notes have to be
  excluded there.
- Calendar for relative dates: `extractionMessages` builds a 14-day Warsaw calendar (`extraction/prompt.ts:32-41`).
  It is reused for due dates of next steps.
