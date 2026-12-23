import { randomBytes } from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountEvent, appSetting } from "@/db/schema";
import { DEFAULT_FUNCTIONS } from "@/lib/ai/models";
import { aiConfig, providerStatus, removeKey, saveFunctions, saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { testFunction } from "@/lib/ai/test";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";

// The local stack's e2e runs may have saved keys: put the shared rows back afterwards.
const NAMES = ["openrouter", "elevenlabs", "ai_functions"] as const;
let member: string;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];

beforeAll(async () => {
  const created = await createMember(`ai.${randomBytes(4).toString("hex")}@db-test.example`, "Speaker", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await db.$client.end();
});

const KEY = "sk-or-v1-0123456789abcdefWXYZ";
const events = () => db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member)).orderBy(desc(accountEvent.createdAt));

describe("AI provider settings", () => {
  it("stores a checked key encrypted with only its last four characters shown", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 401 }));
    expect(await saveKey("openrouter", KEY, await signedIn(member))).toEqual({ ok: false, error: "invalid_key" });
    expect((await providerStatus()).openrouter.state).toBe("missing");

    fetch.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await saveKey("openrouter", KEY, await signedIn(member))).toEqual({ ok: false, error: "unreachable" });

    fetch.mockResolvedValueOnce(Response.json({ data: { label: "sk-or-v1-012...XYZ", limit: 20, usage: 1.5 } }));
    expect(await saveKey("openrouter", KEY, await signedIn(member))).toEqual({ ok: true });
    expect(fetch.mock.calls.at(-1)?.[1]?.headers).toEqual({ Authorization: `Bearer ${KEY}` });

    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter"));
    expect(row.value).not.toContain(KEY);
    expect(row.value).not.toContain("0123456789");
    const status = await providerStatus();
    expect(status.openrouter).toMatchObject({ state: "connected", last4: "WXYZ", limit: 20, usage: 1.5, updatedBy: "Speaker" });
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect((await aiConfig()).llm).toMatchObject({ provider: "openrouter", model: DEFAULT_FUNCTIONS.llm.model, key: KEY, state: "connected" });

    const written = await events();
    expect(written[0]).toEqual({ type: "ai_key_saved", detail: "openrouter" });
    expect(JSON.stringify(written)).not.toContain("WXYZ");
  });

  it("says unreadable instead of failing when the encryption key is gone", async () => {
    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "openrouter"));
    const stored = JSON.parse(row.value) as { key: string };
    await db.update(appSetting).set({ value: JSON.stringify({ ...stored, key: stored.key.replace(/^v1\.[^.]+\./, "v1.gone.") }) }).where(eq(appSetting.name, "openrouter"));
    expect((await providerStatus()).openrouter.state).toBe("unreadable");
    expect((await aiConfig()).llm).toMatchObject({ key: null, state: "unreadable" });
    expect(await testFunction("llm", DEFAULT_FUNCTIONS.llm)).toEqual({ ok: false, error: "unreadable" });
  });

  it("keeps the EU host choice for ElevenLabs and removes keys with an event", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json([{ model_id: "scribe_v3" }]));
    expect(await saveKey("elevenlabs", "xi-0000000000-abcd", await signedIn(member), true)).toEqual({ ok: true });
    expect(String(fetch.mock.calls[0][0])).toBe("https://api.eu.residency.elevenlabs.io/v1/models");
    expect((await providerStatus()).elevenlabs).toMatchObject({ state: "connected", eu: true, last4: "abcd" });
    expect((await events())[0]).toEqual({ type: "ai_key_saved", detail: "elevenlabs (EU)" });

    expect(await removeKey("elevenlabs", member)).toEqual({ ok: true });
    expect(await removeKey("elevenlabs", member)).toEqual({ ok: false, error: "not_found" });
    expect((await aiConfig()).stt).toMatchObject({ provider: "elevenlabs", key: null, state: "missing" });
    expect(await testFunction("stt", DEFAULT_FUNCTIONS.stt)).toEqual({ ok: false, error: "not_configured" });
    expect((await events())[0]).toEqual({ type: "ai_key_removed", detail: "elevenlabs" });
  });

  it("saves functions and tests them through the provider with zero data retention", async () => {
    const choice = { llm: { provider: "openrouter" as const, model: "anthropic/claude-haiku-5.5" }, stt: { provider: "openrouter" as const, model: "elevenlabs/scribe-v2" }, tts: DEFAULT_FUNCTIONS.tts };
    await saveFunctions(choice, member);
    expect((await providerStatus()).functions).toEqual({ ...choice, assistant: DEFAULT_FUNCTIONS.assistant });
    expect((await events())[0]).toEqual({ type: "ai_settings_saved", detail: "llm openrouter/anthropic/claude-haiku-5.5 · stt openrouter/elevenlabs/scribe-v2 · tts elevenlabs/eleven_multilingual_v2 · assistant openrouter/anthropic/claude-haiku-5.5" });

    // 014: the assistant model and an OpenRouter MAI voice round-trip and are audited.
    const assistant = { ...choice, tts: { provider: "openrouter" as const, model: "microsoft/mai-voice-2.1-flash", voice: "pl-PL-Harper:MAI-Voice-2.1-Flash" }, assistant: { provider: "openrouter" as const, model: "openai/gpt-5.4-mini" } };
    await saveFunctions(assistant, member);
    expect((await providerStatus()).functions).toEqual(assistant);
    expect((await aiConfig()).assistant).toMatchObject({ provider: "openrouter", model: "openai/gpt-5.4-mini" });
    expect((await events())[0].detail).toBe("llm openrouter/anthropic/claude-haiku-5.5 · stt openrouter/elevenlabs/scribe-v2 · tts openrouter/microsoft/mai-voice-2.1-flash (pl-PL-Harper:MAI-Voice-2.1-Flash) · assistant openrouter/openai/gpt-5.4-mini");
    await saveFunctions(choice, member);

    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ data: { limit: null, usage: 0 } }));
    await saveKey("openrouter", KEY, await signedIn(member));
    fetch.mockResolvedValueOnce(Response.json({ text: "Dzień dobry." }));
    expect(await testFunction("stt", choice.stt)).toMatchObject({ ok: true, text: "Dzień dobry." });
    const body = JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body));
    expect(body).toMatchObject({ model: "elevenlabs/scribe-v2", language: "pl", provider: { zdr: true }, input_audio: { format: "ogg" } });

    fetch.mockResolvedValueOnce(Response.json({ error: { code: 400, message: "nope/x is not a valid model ID" } }, { status: 400 }));
    expect(await testFunction("llm", { provider: "openrouter", model: "nope/x" })).toEqual({ ok: false, error: "model_not_found" });

    // 014: the assistant Test sends one dummy tool with tool_choice required; the TTS Test asks for PCM and returns a WAV.
    fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [{ id: "t", type: "function", function: { name: "get_time", arguments: "{}" } }] } }] }));
    expect(await testFunction("assistant", { provider: "openrouter", model: "anthropic/claude-haiku-5.5" })).toMatchObject({ ok: true, text: "get_time" });
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ tool_choice: "required", tools: [{ function: { name: "get_time" } }], provider: { zdr: true, require_parameters: true } });
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 0, 2, 0])));
    const spoken = await testFunction("tts", { provider: "openrouter", model: "google/gemini-3.8-flash-tts", voice: "Kore" });
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ response_format: "pcm", voice: "Kore" });
    if (!spoken.ok || !spoken.audio) throw new Error("expected audio");
    expect(Buffer.from(spoken.audio, "base64").toString("ascii", 0, 4)).toBe("RIFF");
  });
});
