# Implementation Plan: Speech and AI provider settings

**Branch**: `feature/004-ai-providers` (on top of 003) | **Spec**: `specs/004-ai-providers/spec.md`

## Data

- `SETTING_NAMES` gains `openrouter`, `elevenlabs` (value: JSON `{ key: <encrypted>, last4 }`) and `ai_functions`
  (JSON `{ llm: {provider, model}, stt: {provider, model}, tts: {provider, model, voice} }`); migration updates the
  `app_setting_name_check` constraint. `ACCOUNT_EVENT_TYPES` gains `ai_key_saved`, `ai_key_removed`,
  `ai_settings_saved` (migration drops and re-adds the CHECK, as MailOcean does).

## Modules

- `src/lib/ai/providers.ts`: base URLs with the test-host guard; `openrouterCheck(key)` (GET `/api/v1/key` → label,
  limit, usage), `elevenlabsCheck(key)` (read-only endpoint chosen from current docs); error mapping to codes
  (`invalid_key`, `unreachable`, `timeout`, `model_not_found`, `rate_limited`, `http_<status>`).
- `src/lib/ai/settings.ts`: `saveKey(provider, key, memberId)`, `removeKey`, `saveFunctions`, `aiConfig()` (decrypts;
  `unreadable` state on decrypt failure), `providerStatus()` for the page (never returns keys).
- `src/lib/ai/test.ts`: `testLlm`, `testStt` (bundled `src/lib/ai/sample-pl.ogg` (~2 s, recorded by TTS once and
  committed; or generated with a fake in tests), `testTts`; each with a 20 s `AbortSignal.timeout` and zod-validated
  responses.
- Long actions go into `LONG_ACTIONS` (`src/app/api/run/registry.ts`) and are called with `runLong`.

## UI

- `(app)/integrations/page.tsx`: new section "Speech and AI": two provider cards (status Badge, last4, OpenRouter
  limit/usage, key form, remove with AlertDialog) and a functions form (three rows: provider select, model input
  with datalist of suggested ids, Test button with result line; TTS row also voice id and an `<audio>` player for the
  test sample).

## Test doubles

- `e2e/fake-ai/server.mjs` (node:http, recorded answers for `/openrouter/api/v1/key`, `/openrouter/api/v1/chat/completions`,
  `/openrouter/api/v1/audio/transcriptions`, `/openrouter/api/v1/audio/speech`, ElevenLabs equivalents; keys starting
  with `bad` are refused; a request log at `/__log`), added to `compose.dev.yaml` with `AI_TEST_HOST=fake-ai`.
- DB tests call `saveKey` with `fetch` mocked via `vi.spyOn(globalThis, "fetch")`.

## Tests

- Unit: `providers.test.ts` (test-host guard, error mapping), model id validation.
- DB: `ai-settings.db.test.ts` (key encrypted, last4 only, unreadable state, events written without key).
- E2E: `ai-providers.spec.ts` (save valid/invalid key against the fake, functions, Test for each, key never in HTML).
