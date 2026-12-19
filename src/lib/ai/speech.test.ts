import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteHistoryItem, speak, ttsFormat, wav } from "@/lib/ai/speech";

afterEach(() => vi.restoreAllMocks());
const body = (init: RequestInit | undefined) => JSON.parse(String(init?.body));

describe("ttsFormat (FR-025)", () => {
  it("asks every OpenRouter model for PCM, 44.1 kHz for HeyGen and 24 kHz otherwise; ElevenLabs direct pcm_24000", () => {
    expect(ttsFormat({ provider: "openrouter", model: "microsoft/mai-voice-2.1-flash" })).toEqual({ sampleRate: 24_000, openrouter: { response_format: "pcm" } });
    expect(ttsFormat({ provider: "openrouter", model: "google/gemini-3.8-flash-tts" }).sampleRate).toBe(24_000);
    expect(ttsFormat({ provider: "openrouter", model: "heygen/starfish" }).sampleRate).toBe(44_100);
    expect(ttsFormat({ provider: "elevenlabs", model: "eleven_flash_v2_5" })).toEqual({ sampleRate: 24_000, elevenlabs: { outputFormat: "pcm_24000" } });
  });
});

describe("wav", () => {
  it("writes the 44-byte RIFF header for 16-bit mono at the rate", () => {
    const file = wav(new Uint8Array([1, 0, 2, 0]), 24_000);
    expect(file.length).toBe(48);
    expect(file.toString("ascii", 0, 4)).toBe("RIFF");
    expect(file.readUInt32LE(4)).toBe(40);
    expect(file.toString("ascii", 8, 16)).toBe("WAVEfmt ");
    expect([file.readUInt16LE(20), file.readUInt16LE(22), file.readUInt32LE(24), file.readUInt32LE(28), file.readUInt16LE(32), file.readUInt16LE(34)]).toEqual([1, 1, 24_000, 48_000, 2, 16]);
    expect(file.toString("ascii", 36, 40)).toBe("data");
    expect(file.readUInt32LE(40)).toBe(4);
    expect([...file.subarray(44)]).toEqual([1, 0, 2, 0]);
  });
});

describe("speak", () => {
  it("OpenRouter: PCM with ZDR and the voice", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(new Uint8Array([0, 0])));
    await speak({ provider: "openrouter", key: "k" }, { provider: "openrouter", model: "microsoft/mai-voice-2.1-flash", voice: "pl-PL-Harper:MAI-Voice-2.1-Flash" }, "Cześć.");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(body(init)).toEqual({ model: "microsoft/mai-voice-2.1-flash", input: "Cześć.", voice: "pl-PL-Harper:MAI-Voice-2.1-Flash", response_format: "pcm", provider: { zdr: true } });
  });

  it("ElevenLabs direct: the stream path with the voice URL-encoded and pcm_24000", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(new Uint8Array([0, 0])));
    await speak({ provider: "elevenlabs", key: "k" }, { provider: "elevenlabs", model: "eleven_flash_v2_5", voice: "a b" }, "Cześć.");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/a%20b/stream?output_format=pcm_24000");
    expect(body(init)).toEqual({ text: "Cześć.", model_id: "eleven_flash_v2_5" });
  });

  it("deletes the ElevenLabs history item named by the header, best effort", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}")).mockRejectedValueOnce(new Error("down"));
    expect(await deleteHistoryItem({ provider: "elevenlabs", key: "k" }, "item_1")).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe("https://api.elevenlabs.io/v1/history/item_1");
    expect(fetch.mock.calls[0][1]?.method).toBe("DELETE");
    expect(await deleteHistoryItem({ provider: "elevenlabs", key: "k" }, "item_2")).toBe(false);
    expect(await deleteHistoryItem({ provider: "elevenlabs", key: "k" }, "../x")).toBe(false);
    expect(await deleteHistoryItem({ provider: "openrouter", key: "k" }, "item_3")).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
