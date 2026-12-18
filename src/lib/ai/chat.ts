import { z } from "zod";
import { AiError, type AiTarget, aiRequest, errorCode, readJson, ZDR } from "@/lib/ai/providers";

/**
 * One structured chat completion through OpenRouter (research.md in 006): the zod schema becomes the strict JSON
 * schema of `response_format`, the answer is parsed with the same schema. An answer that does not match is sent back
 * once with the validation issues; a second miss is `invalid_output`. Routed only to endpoints that support every
 * parameter sent and are zero-data-retention endpoints; Google endpoints may still keep prompts flagged by their safety
 * filters (research.md) unless the OpenRouter account is set to "ZDR only". Up to 60 s per request.
 */
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

const TIMEOUT_MS = 60_000;
// Under `require_parameters` each extra parameter narrows the endpoints: only those both suggested models' ZDR
// endpoints support (research.md). No `temperature`: they do not take it.
const LIMITS = { max_tokens: 8_000, reasoning: { effort: "low" } };
// Length limits are left to zod: some providers refuse or ignore them in a schema.
const UNSUPPORTED = ["maxLength", "minLength", "maxItems", "minItems"] as const;
const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string().nullish() })).nullish(),
  // OpenRouter reports some provider failures as a 200 with only an error.
  error: z.object({ code: z.union([z.number(), z.string()]).nullish(), message: z.string().nullish() }).nullish(),
  usage: z.object({ cost: z.number().nullish() }).nullish(),
});

/** The code of a 200 that carries only an error (or nothing usable). */
function replyError(error: { code?: number | string | null; message?: string | null } | null | undefined) {
  const status = Number(error?.code);
  return error ? errorCode(Number.isInteger(status) && status >= 400 ? status : 502, error.message ?? "") : "bad_response";
}

/** The model's text as JSON checked against `schema`; models sometimes wrap it in a Markdown fence. */
function parseAnswer<T>(content: string, schema: z.ZodType<T>) {
  let value: unknown;
  try {
    value = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return { success: false, issues: "The answer is not valid JSON." } as const;
  }
  const parsed = schema.safeParse(value);
  // Issue messages and paths only: they never repeat the values.
  return parsed.success ? ({ success: true, data: parsed.data } as const) : ({ success: false, issues: z.prettifyError(parsed.error).slice(0, 4_000) } as const);
}

/** The JSON schema sent: strict-mode shape, without the length limits. */
function requestSchema(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, {
    io: "input",
    override: ({ jsonSchema }) => {
      for (const key of UNSUPPORTED) delete jsonSchema[key];
    },
  });
  delete json.$schema;
  return json;
}

/** `cost`: what the request cost so far, also when it fails (AiError.cost). */
export async function chatJson<T>(target: AiTarget, model: string, schema: z.ZodType<T>, messages: ChatMessage[]): Promise<{ data: T; cost: number }> {
  const request = {
    model,
    ...LIMITS,
    response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: requestSchema(schema) } },
    provider: { ...ZDR.provider, require_parameters: true },
  };
  let cost = 0;
  const fail = (code: ConstructorParameters<typeof AiError>[0]) => new AiError(code, cost);
  let conversation = messages;
  for (let attempt = 1; ; attempt++) {
    let reply;
    try {
      reply = await readJson(await aiRequest(target, "/chat/completions", { json: { ...request, messages: conversation }, timeoutMs: TIMEOUT_MS }), completion);
    } catch (error) {
      throw error instanceof AiError ? fail(error.code) : error;
    }
    cost += reply.usage?.cost ?? 0;
    const choice = reply.choices?.[0];
    if (!choice) throw fail(replyError(reply.error));
    // Cut off at max_tokens: a correction round would be cut off too.
    if (choice.finish_reason === "length") throw fail("invalid_output");
    const content = choice.message.content ?? "";
    const parsed = parseAnswer(content, schema);
    if (parsed.success) return { data: parsed.data, cost };
    if (attempt === 2) throw fail("invalid_output");
    conversation = [
      ...messages,
      { role: "assistant", content: content.slice(0, 50_000) },
      { role: "user", content: `Your answer does not match the JSON schema:\n${parsed.issues}\nAnswer again with only the corrected JSON.` },
    ];
  }
}

const citation = z.object({ url: z.string(), title: z.string().nullish(), content: z.string().nullish() });
const searchCompletion = z.object({
  choices: z.array(z.object({ message: z.object({ annotations: z.array(z.object({ type: z.string(), url_citation: citation.nullish() })).nullish() }) })).nullish(),
  error: completion.shape.error,
  usage: completion.shape.usage,
});
export type Citation = z.infer<typeof citation>;

/**
 * 013: one chat completion with OpenRouter's `openrouter:web_search` server tool limited to `domain` (Exa, at most 5
 * results per search, 10 in all, 3 tool calls): the pages it found as `url_citation` annotations (research.md §4, T001).
 * The model's prose is discarded. The inference request is ZDR-routed, but the search itself goes to Exa, which is
 * outside zero data retention: only callers behind the web research switch (off by default) may use this. No schema:
 * the summary is a separate, tool-less `chatJson`.
 */
export async function chatSearch(target: AiTarget, model: string, messages: ChatMessage[], domain: string): Promise<{ citations: Citation[]; cost: number }> {
  const request = {
    model,
    messages,
    tools: [{ type: "openrouter:web_search", parameters: { engine: "exa", allowed_domains: [domain], max_results: 5, max_total_results: 10 } }],
    max_tool_calls: 3,
    max_tokens: 2_000,
    provider: { ...ZDR.provider, require_parameters: true },
  };
  const reply = await readJson(await aiRequest(target, "/chat/completions", { json: request, timeoutMs: TIMEOUT_MS }), searchCompletion);
  const cost = reply.usage?.cost ?? 0;
  const choice = reply.choices?.[0];
  if (!choice) throw new AiError(replyError(reply.error), cost);
  const citations = (choice.message.annotations ?? []).flatMap((a) => (a.type === "url_citation" && a.url_citation ? [a.url_citation] : []));
  return { citations, cost };
}
