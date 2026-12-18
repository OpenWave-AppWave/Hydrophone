# Research: OpenRouter structured outputs for extraction (2026-12-18)

Sources were read the same day; recheck before relying on exact field names.

## Request

`POST https://openrouter.ai/api/v1/chat/completions`, `Authorization: Bearer <key>`:

```json
{
  "model": "google/gemini-3.8-flash",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "response_format": { "type": "json_schema", "json_schema": { "name": "proposals", "strict": true, "schema": { … } } },
  "provider": { "zdr": true, "require_parameters": true },
  "max_tokens": 8000,
  "reasoning": { "effort": "low" }
}
```

- `response_format.json_schema` takes `name`, `strict` and `schema` (JSON Schema). With `strict: true` providers with a
  native strict mode enforce the schema; others translate it or treat it as a hint, so the answer is always parsed and
  validated on our side (constitution II).
  Source: https://openrouter.ai/docs/guides/features/structured-outputs
- Support is per endpoint, not per model: `provider.require_parameters: true` routes only to endpoints that support
  every parameter sent (here `response_format`). Together with `provider.zdr: true` (004) a model without such an
  endpoint is refused with "No endpoints found …", which 004's error mapping already reports as `no_zdr_endpoint`.
  Source: same page, "Model Support"; https://openrouter.ai/docs/guides/routing/provider-selection
- **Every extra parameter narrows routing under `require_parameters`.** The ZDR endpoints of both suggested models
  (`GET https://openrouter.ai/api/v1/endpoints/zdr`, 2026-12-18) list `max_tokens`, `reasoning`, `response_format` and
  (except Claude on Bedrock) `structured_outputs`, but not `temperature`: sending `temperature: 0` left no endpoint
  and every extraction failed with `no_zdr_endpoint`. Only `max_tokens` (8000, room for 30 proposals) and
  `reasoning: { effort: "low" }` are sent besides the schema.
- Strict-mode schemas: no `const` (one-value `enum` instead) and no length or count limits (`maxLength`, `maxItems`):
  some providers refuse them; `requestSchema` in `src/lib/ai/chat.ts` strips them and zod enforces them after parsing.
- Strict-mode schemas: every property listed in `required`, `additionalProperties: false`, optional values as
  `nullable` (`anyOf` with `null`). zod 4's `z.toJSONSchema(schema, { target: "draft-7", io: "input" })` produces this
  from a `z.strictObject` whose optional fields are `.nullable()`.
- Gemini (the default model's vendor) supports `anyOf`, `enum`, nested objects and arrays, ignores `minLength` /
  `maxLength` / `maxItems`-style counting constraints and ignores `anyOf` next to a sibling `type`; limits are therefore
  enforced by zod after parsing, not by the schema. Source: https://ai.google.dev/gemini-api/docs/structured-output

## Response

OpenAI-compatible: `{ id, choices: [{ message: { role: "assistant", content: "<JSON text>" }, finish_reason }], usage }`.
`content` is the JSON document as a string (may be `null` when the model refuses); `finish_reason: "length"` means the
JSON was cut off. `usage` is always included (the old `usage: { include: true }` parameter is deprecated):
`prompt_tokens`, `completion_tokens`, `total_tokens`, `cost` (credits, a number). Only `cost` is logged, for failed
extractions too (carried on `AiError.cost`).
Source: https://openrouter.ai/docs/cookbook/administration/usage-accounting

## Privacy: Google "Safety Retention"

Since 2026-10-18 Google Vertex endpoints may keep prompts their safety filters flag for up to 90 days, also when the
request asks for zero data retention; the ZDR endpoint list marks them with `safety_retention: true`. Only an OpenRouter
account set to "ZDR only" excludes them. On 2026-12-18 every ZDR endpoint of `google/gemini-3.8-flash` (the default)
had `safety_retention: true`; those of `anthropic/claude-haiku-5.5` (Google and Amazon Bedrock) had `false`.
The default stays (owner decides); the Integrations page tells the owner to set the account to "ZDR only" or pick
another model.

Models with a ZDR endpoint without safety retention that supports `structured_outputs`, `max_tokens` and `reasoning`
(same query): `anthropic/claude-haiku-4.5`, `anthropic/claude-haiku-5.5`, `anthropic/claude-sonnet-4.5` … `-5.5`,
`anthropic/claude-opus-4.5` … `-5.5`, `deepseek/deepseek-v4-flash`, `deepseek/deepseek-v4-pro`,
`deepseek/deepseek-v4.1-flash`, `google/gemma-4-31b-it`, `mistralai/mistral-5-flash`, `mistralai/mistral-large-4-0`,
`mistralai/mistral-medium-3-5`, `openai/gpt-oss-120b`, `qwen/qwen3-32b`. Recheck the list before switching: endpoints
change. Source: https://openrouter.ai/api/v1/endpoints/zdr

## Errors

- HTTP errors as in 004 (`errorCode` in `src/lib/ai/providers.ts`): 401/403 bad key, 402 no credits (`http_402`), 429
  rate limit, 404 or "not a valid model ID" for an unknown model, "No endpoints found" when zdr/require_parameters leave
  no endpoint.
- OpenRouter may answer 200 with only `{ error: { code, message } }` (an upstream failure after routing): mapped with
  the same `errorCode(code, message)`, so a 5xx or 429 there is retried by the queue like an HTTP one.
  Source: https://openrouter.ai/docs/api/reference/errors-and-debugging
- A 200 whose `content` is not JSON or does not match the schema is retried once with the validation issues appended
  to the conversation, then the note's extraction fails with `invalid_output`. `finish_reason: "length"` (cut off at
  `max_tokens`) fails with `invalid_output` at once: a correction round would be cut off too.
- Timeout: extraction of a 10-minute transcript with up to 50 candidate records is a few thousand tokens in and out;
  60 s per request (plan).

## Decisions

- One chat completion per attempt (no tools, no streaming), no sampling parameters (see above).
- Records are sent as short aliases (`P1`, `C1`, `D1`); the server maps them back and rejects unknown ones (SR-001).
- Only names, company names and open deal titles, stages and amounts leave the server (SR-002).
