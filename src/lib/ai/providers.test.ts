import { afterEach, describe, expect, it, vi } from "vitest";
import { functionsSchema } from "@/lib/ai/models";
import { AiError, aiRequest, errorCode, realtimeUrl, relayUrl, resolveBases } from "@/lib/ai/providers";

afterEach(() => vi.restoreAllMocks());

describe("resolveBases", () => {
  it("uses the real hosts without overrides", () => {
    expect(resolveBases({})).toEqual({
      openrouter: "https://openrouter.ai/api/v1",
      elevenlabs: "https://api.elevenlabs.io",
      elevenlabsEu: "https://api.eu.residency.elevenlabs.io",
      elevenlabsRealtime: "wss://api.elevenlabs.io",
      elevenlabsRealtimeEu: "wss://api.eu.residency.elevenlabs.io",
    });
  });

  it("accepts ELEVENLABS_REALTIME_URL only with AI_TEST_HOST and a loopback host", () => {
    const env = { AI_TEST_HOST: "fake-ai", OPENROUTER_API_URL: "http://fake-ai:3006/openrouter/api/v1", ELEVENLABS_API_URL: "http://fake-ai:3006/elevenlabs" };
    expect(resolveBases({ ...env, ELEVENLABS_REALTIME_URL: "ws://localhost:3006/elevenlabs" })).toMatchObject({ elevenlabsRealtime: "ws://localhost:3006/elevenlabs", elevenlabsRealtimeEu: "ws://localhost:3006/elevenlabs" });
    expect(resolveBases({ ...env, ELEVENLABS_REALTIME_URL: "ws://127.0.0.1:3006/elevenlabs/" }).elevenlabsRealtime).toBe("ws://127.0.0.1:3006/elevenlabs");
    expect(() => resolveBases({ ELEVENLABS_REALTIME_URL: "ws://localhost:3006/elevenlabs" })).toThrow();
    expect(() => resolveBases({ ...env, ELEVENLABS_REALTIME_URL: "wss://evil.example/elevenlabs" })).toThrow();
    expect(() => resolveBases({ ...env, ELEVENLABS_REALTIME_URL: "ws://fake-ai:3006/elevenlabs" })).toThrow();
  });

  it("accepts overrides only on AI_TEST_HOST", () => {
    const env = { AI_TEST_HOST: "fake-ai", OPENROUTER_API_URL: "http://fake-ai:3006/openrouter/api/v1/", ELEVENLABS_API_URL: "http://fake-ai:3006/elevenlabs" };
    expect(resolveBases(env)).toEqual({
      openrouter: "http://fake-ai:3006/openrouter/api/v1",
      elevenlabs: "http://fake-ai:3006/elevenlabs",
      elevenlabsEu: "http://fake-ai:3006/elevenlabs",
      elevenlabsRealtime: "ws://fake-ai:3006/elevenlabs",
      elevenlabsRealtimeEu: "ws://fake-ai:3006/elevenlabs",
    });
    expect(() => resolveBases({ ...env, AI_TEST_HOST: undefined })).toThrow();
    expect(() => resolveBases({ OPENROUTER_API_URL: env.OPENROUTER_API_URL })).toThrow();
    expect(() => resolveBases({ ...env, OPENROUTER_API_URL: "https://evil.example/api/v1" })).toThrow();
    expect(() => resolveBases({ ...env, ELEVENLABS_API_URL: "http://fake-ai.evil.example/x" })).toThrow();
    // Only a compose service name: a public host in AI_TEST_HOST alone must not redirect keys.
    expect(() => resolveBases({ AI_TEST_HOST: "evil.example", OPENROUTER_API_URL: "https://evil.example/v1", ELEVENLABS_API_URL: "https://evil.example" })).toThrow();
    expect(() => resolveBases({ AI_TEST_HOST: "1.2.3.4", OPENROUTER_API_URL: "http://1.2.3.4/v1", ELEVENLABS_API_URL: "http://1.2.3.4" })).toThrow();
  });
});

describe("realtime endpoints", () => {
  it("uses the fixed realtime hosts per provider and region", () => {
    expect(realtimeUrl("elevenlabs")).toBe("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
    expect(realtimeUrl("elevenlabs", true)).toBe("wss://api.eu.residency.elevenlabs.io/v1/speech-to-text/realtime");
    expect(realtimeUrl("openrouter")).toBe("wss://openrouter.ai/api/alpha/realtime");
  });

  it("puts the relay on the app's own host unless LIVE_RELAY_URL says otherwise", () => {
    expect(relayUrl({ BETTER_AUTH_URL: "https://crm.example.com" })).toBe("wss://crm.example.com/live");
    expect(relayUrl({ BETTER_AUTH_URL: "http://localhost:3003" })).toBe("ws://localhost:3003/live");
    expect(relayUrl({ BETTER_AUTH_URL: "http://localhost:3003", LIVE_RELAY_URL: "ws://localhost:3008/live" })).toBe("ws://localhost:3008/live");
  });
});

describe("errorCode", () => {
  it("maps provider refusals to codes", () => {
    expect(errorCode(401, '{"error":{"message":"No auth credentials found"}}')).toBe("invalid_key");
    expect(errorCode(403, "")).toBe("invalid_key");
    expect(errorCode(429, "")).toBe("rate_limited");
    expect(errorCode(401, '{"detail":{"status":"quota_exceeded","message":"This request exceeds your quota"}}')).toBe("quota_exceeded");
    expect(errorCode(404, '{"error":{"code":404,"message":"No endpoints found matching your data policy (Zero data retention)"}}')).toBe("no_zdr_endpoint");
    expect(errorCode(400, '{"error":{"code":400,"message":"foo/bar is not a valid model ID"}}')).toBe("model_not_found");
    expect(errorCode(400, '{"detail":{"status":"model_not_found","message":"nope"}}')).toBe("model_not_found");
    expect(errorCode(404, '{"detail":{"status":"voice_not_found","message":"A voice with the voice_id x was not found."}}')).toBe("voice_not_found");
    expect(errorCode(404, "")).toBe("model_not_found");
    expect(errorCode(402, '{"error":{"message":"Insufficient credits"}}')).toBe("http_402");
    expect(errorCode(500, "upstream exploded")).toBe("http_500");
  });
});

describe("aiRequest", () => {
  const target = { provider: "openrouter" as const, key: "sk-or-secret-key-1234" };

  it("sends the key in a header and never puts provider text into the error", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"error":{"message":"bad key sk-or-secret-key-1234"}}', { status: 401 }));
    const error = await aiRequest(target, "/key").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).message).toBe("invalid_key");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/key");
    expect(init?.headers).toEqual({ Authorization: "Bearer sk-or-secret-key-1234" });
  });

  it("tells a timeout from an unreachable host", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new DOMException("timed out", "TimeoutError")).mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(aiRequest(target, "/key")).rejects.toMatchObject({ code: "timeout" });
    await expect(aiRequest(target, "/key")).rejects.toMatchObject({ code: "unreachable" });
  });

  it("uses the EU host for ElevenLabs when asked", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("[]"));
    await aiRequest({ provider: "elevenlabs", key: "xi-key-0000000", eu: true }, "/v1/models");
    expect(fetch.mock.calls[0][0]).toBe("https://api.eu.residency.elevenlabs.io/v1/models");
    expect(fetch.mock.calls[0][1]?.headers).toEqual({ "xi-api-key": "xi-key-0000000" });
  });
});

describe("model and voice ids", () => {
  const valid = { llm: { provider: "openrouter", model: "google/gemini-3.8-flash" }, stt: { provider: "elevenlabs", model: "scribe_v3" }, tts: { provider: "elevenlabs", model: "eleven_v3", voice: "" } };

  it("accepts provider ids and refuses anything that could leave a JSON value or path", () => {
    expect(functionsSchema.safeParse(valid).success).toBe(true);
    expect(functionsSchema.safeParse({ ...valid, tts: { ...valid.tts, voice: "21m00Tcm4TlvDq8ikWAM" } }).success).toBe(true);
    for (const bad of ["", "a b", "x?y=1", "a".repeat(121), "mo\tdel"]) {
      expect(functionsSchema.safeParse({ ...valid, stt: { ...valid.stt, model: bad } }).success, bad).toBe(false);
    }
    expect(functionsSchema.safeParse({ ...valid, tts: { ...valid.tts, voice: ".." } }).success).toBe(false);
    expect(functionsSchema.safeParse({ ...valid, tts: { ...valid.tts, voice: "a/b" } }).success).toBe(false);
    expect(functionsSchema.safeParse({ ...valid, llm: { provider: "elevenlabs", model: "x" } }).success).toBe(false);
  });
});
