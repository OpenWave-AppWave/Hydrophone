import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { chatJson } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";

afterEach(() => vi.restoreAllMocks());

const schema = z.strictObject({ city: z.string().max(20), people: z.number().int().nullable() });
const target = { provider: "openrouter" as const, key: "sk-or" };
const messages = [{ role: "user" as const, content: "Stolica?" }];
const reply = (content: string | null, cost = 0.001, finish = "stop") =>
  new Response(JSON.stringify({ id: "gen", choices: [{ message: { role: "assistant", content }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, cost } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const body = (init: RequestInit | undefined) => JSON.parse(String(init?.body));

describe("chatJson", () => {
  it("sends a strict JSON schema, zero data retention and structured-output endpoints only; returns the parsed answer and cost", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply('```json\n{"city":"Warszawa","people":null}\n```', 0.0021));
    expect(await chatJson(target, "google/gemini-3.8-flash", schema, messages)).toEqual({ data: { city: "Warszawa", people: null }, cost: 0.0021 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const sent = body(init);
    expect(sent).toMatchObject({ model: "google/gemini-3.8-flash", messages, max_tokens: 8000, reasoning: { effort: "low" }, provider: { zdr: true, require_parameters: true } });
    // Under require_parameters a parameter the ZDR endpoints lack would leave no endpoint at all.
    expect(sent).not.toHaveProperty("temperature");
    expect(sent.response_format).toMatchObject({ type: "json_schema", json_schema: { name: "answer", strict: true } });
    const sentSchema = sent.response_format.json_schema.schema;
    expect(sentSchema).toMatchObject({ type: "object", required: ["city", "people"], additionalProperties: false });
    expect(sentSchema.$schema).toBeUndefined();
    // Limits stay with zod.
    expect(sentSchema.properties.city).toEqual({ type: "string" });
  });

  it("retries once with the validation issues, then fails with invalid_output", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply('{"city":"Warszawa"}')).mockResolvedValueOnce(reply('{"city":"Kraków","people":3}', 0.002));
    expect(await chatJson(target, "m", schema, messages)).toEqual({ data: { city: "Kraków", people: 3 }, cost: 0.003 });
    const retry = body(fetch.mock.calls[1][1]).messages;
    expect(retry.slice(0, 2)).toEqual([messages[0], { role: "assistant", content: '{"city":"Warszawa"}' }]);
    expect(retry[2].content).toContain("people");

    fetch.mockResolvedValueOnce(reply("not json")).mockResolvedValueOnce(reply(null));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("invalid_output", 0.002));
    expect(body(fetch.mock.calls[2][1]).messages).toEqual(messages);
    expect(body(fetch.mock.calls[3][1]).messages[2].content).toContain("not valid JSON");
    expect(fetch).toHaveBeenCalledTimes(4);

    // Cut off at max_tokens: no correction round, the cost so far travels with the error.
    fetch.mockResolvedValueOnce(reply('{"city":"War', 0.005, "length"));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("invalid_output", 0.005));
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("maps provider refusals and malformed answers to codes", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "No endpoints found that can handle the requested parameters." } }), { status: 404 }));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("no_zdr_endpoint"));
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("bad_response"));
    // A 200 that carries only an error, as OpenRouter sends for some upstream failures.
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 502, message: "Provider returned error" } }), { status: 200 }));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("http_502"));
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 429, message: "Rate limit exceeded" }, usage: { cost: 0.0001 } }), { status: 200 }));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("rate_limited", 0.0001));
    fetch.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(chatJson(target, "m", schema, messages)).rejects.toEqual(new AiError("timeout"));
  });
});
