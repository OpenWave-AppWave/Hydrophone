# Feature Specification: Speech and AI provider settings

**Feature Branch**: `feature/004-ai-providers` (stacked on `feature/003-tasks-reminders`)
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: AQUA queue item 004: "Speech and AI provider settings: OpenRouter and ElevenLabs keys encrypted, provider and model per function, test connection"

## User Scenarios & Testing

### User Story 1 - Connect the providers (Priority: P1)

On Integrations a member pastes an OpenRouter API key and an ElevenLabs API key. Each is checked with a read-only call
before it is saved; the page then shows "Connected" with the key's last four characters and, for OpenRouter, the key's
credit limit and usage. A key can be replaced or removed.

**Acceptance Scenarios**:

1. **Given** a valid key, **When** saved, **Then** a success toast, status Connected, `…abcd`, and the key never appears in the page, the HTML or any response again.
2. **Given** an invalid key, **When** saved, **Then** nothing is stored and the form says the provider refused the key.
3. **Given** the provider is unreachable, **Then** nothing is stored and the form says the provider could not be reached, with the code.
4. **Given** a saved key, **When** removed (confirm dialog), **Then** functions using it show "Not configured".

### User Story 2 - Choose who does what (Priority: P1)

For each function (Understanding: LLM; Transcription: speech-to-text; Voice: text-to-speech) a member picks the
provider and the model. Sensible defaults are prefilled. A "Test" button runs a tiny real request (LLM: a one-word
answer; transcription: a bundled 2-second Polish sample; voice: a one-word sample, played in the page).

**Acceptance Scenarios**:

1. **Given** only OpenRouter connected, **Then** every function can use OpenRouter; ElevenLabs options are disabled with a hint.
2. **Given** transcription set to ElevenLabs `scribe_v3`, **When** Test runs, **Then** the sample's text appears with the time it took.
3. **Given** a model id the provider does not know, **When** tested, **Then** the error says the model was not found.

### Edge Cases

- Keys: 10–300 characters, trimmed; never logged, never returned; stored with AES-256-GCM and an AAD naming the setting.
- Losing `ENCRYPTION_KEYS` makes keys unreadable: the page says "Key unreadable, paste it again" instead of failing.
- Two members save different keys at once: last save wins; the audit log records both.
- A test request is limited to 1 per 5 s per member and has a 20 s timeout.

## Requirements

- **FR-001**: Members MUST be able to save, replace and remove an OpenRouter key and an ElevenLabs key, each verified first by a read-only provider call.
- **FR-002**: Members MUST be able to set provider and model for LLM, speech-to-text and text-to-speech (plus voice id for ElevenLabs TTS); defaults are filled in.
- **FR-003**: Each function MUST have a Test action that makes one small real request and shows the result or a clear error with its code.
- **FR-004**: Saving, replacing and removing keys and changing functions MUST write `account_event` rows (`ai_key_saved`, `ai_key_removed`, `ai_settings_saved`) without key material.
- **FR-005**: Server code MUST read the active configuration through one function (`aiConfig()`) that returns provider, model and decrypted key per function, for the features that follow.
- **FR-006**: Strings pl/en; Ocean design (sections on Dense, CopyField-like masked display, Badge for status).

### Security Requirements

- **SR-001**: Keys are encrypted at rest (`encryptSecret`, AAD `app_setting:<name>:key`), decrypted only in server code that calls the provider, never sent to the client, never in logs or errors (provider error bodies are reduced to status + code).
- **SR-002**: Provider base URLs are constants; test overrides (`OPENROUTER_API_URL`, `ELEVENLABS_API_URL`) are honoured only with `AI_TEST_HOST` set to their host (same pattern as ADTsunami's `ADS_TEST_HOST`), so production cannot be pointed elsewhere by env alone.
- **SR-003**: Model ids and voice ids are validated (`^[\w.:/-]{1,120}$`) and sent only as JSON values or form fields.
- **SR-004**: Test actions are rate-limited per member and time out; TTS test audio is returned as a short-lived blob, not stored.

## Assumptions (provisional, owner asleep; confirm or change)

- Defaults (to be checked against current provider docs during implementation): LLM `openrouter` with a fast,
  inexpensive model that handles Polish well and supports structured output; STT `elevenlabs` `scribe_v3`
  (best Polish WER in research); TTS `elevenlabs` multilingual model with a Polish-capable voice.
- No per-member keys; one configuration per instance.
- Spend limits are set at the provider (OpenRouter key limit); Hydrophone shows the OpenRouter limit and usage.
