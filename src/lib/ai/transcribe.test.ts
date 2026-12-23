import { afterEach, describe, expect, it, vi } from "vitest";
import { AiError } from "@/lib/ai/providers";
import { DIARIZE_TIMEOUT_MS, forgetTranscript, keyterms, openRouterDiarizes, transcribe, turnsFrom } from "@/lib/ai/transcribe";

afterEach(() => vi.restoreAllMocks());

const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
const input = { audio, mime: "audio/webm" as const, language: "pl" as const, keyterms: ["Łucja Nowak", "Acme Sp. z o.o."] };
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const body = (init: RequestInit | undefined) => JSON.parse(String(init?.body));

describe("transcribe", () => {
  it("ElevenLabs: multipart with model, language, keyterms and the file", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: " Dzień dobry. ", language_code: "pol", audio_duration_secs: 3.2, transcription_id: "tr_1", words: [] }));
    expect(await transcribe({ provider: "elevenlabs", key: "xi-key" }, "scribe_v3", input)).toEqual({ text: "Dzień dobry.", durationMs: 3200, transcriptionId: "tr_1" });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect((init?.headers as Record<string, string>)["xi-api-key"]).toBe("xi-key");
    const form = init?.body as FormData;
    expect([form.get("model_id"), form.get("language_code"), form.getAll("keyterms")]).toEqual(["scribe_v3", "pl", input.keyterms]);
    const file = form.get("file") as File;
    expect([file.name, file.type, file.size]).toEqual(["note.webm", "audio/webm", audio.length]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("OpenRouter: base64 JSON with the format, language, keyterms and zero data retention", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: "Hello", usage: { seconds: 1.5, cost: 0.001 } }));
    expect(await transcribe({ provider: "openrouter", key: "sk-or" }, "elevenlabs/scribe-v2", { ...input, mime: "audio/mp4", language: "en" })).toEqual({ text: "Hello", durationMs: 1500, transcriptionId: null });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(body(init)).toEqual({
      model: "elevenlabs/scribe-v2",
      input_audio: { data: Buffer.from(audio).toString("base64"), format: "m4a" },
      language: "en",
      keyterms: input.keyterms,
      provider: { zdr: true },
    });
  });

  it("OpenRouter: a model that refuses keyterms is asked once more without them", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ error: { message: "keyterms not supported" } }, 400)).mockResolvedValueOnce(answer({ text: "Tak" }));
    expect((await transcribe({ provider: "openrouter", key: "sk-or" }, "openai/whisper-1", input)).text).toBe("Tak");
    expect(body(fetch.mock.calls[0][1]).keyterms).toEqual(input.keyterms);
    expect(body(fetch.mock.calls[1][1]).keyterms).toBeUndefined();
    // Without keyterms there is nothing to drop: the refusal stands.
    fetch.mockResolvedValueOnce(answer({ error: { message: "bad audio" } }, 422));
    await expect(transcribe({ provider: "openrouter", key: "sk-or" }, "m", { ...input, keyterms: [] })).rejects.toEqual(new AiError("http_422"));
  });

  it("maps refusals, timeouts and malformed answers to codes", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(answer({ error: { message: "No auth" } }, 401));
    await expect(transcribe({ provider: "openrouter", key: "bad" }, "m", input)).rejects.toEqual(new AiError("invalid_key"));
    fetch.mockResolvedValueOnce(answer({ transcript: "x" }));
    await expect(transcribe({ provider: "elevenlabs", key: "k" }, "m", input)).rejects.toEqual(new AiError("bad_response"));
    fetch.mockResolvedValueOnce(answer({ choices: [] }));
    await expect(transcribe({ provider: "openrouter", key: "k" }, "m", input)).rejects.toEqual(new AiError("bad_response"));
    fetch.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(transcribe({ provider: "elevenlabs", key: "k" }, "m", input)).rejects.toEqual(new AiError("timeout"));
  });
});

describe("diarized transcription (012)", () => {
  const words = [
    { text: "Dzień", start: 0, end: 0.4, type: "word", speaker_id: "speaker_0" },
    { text: " ", start: 0.4, end: 0.5, type: "spacing", speaker_id: "speaker_0" },
    { text: "dobry.", start: 0.5, end: 0.9, type: "word", speaker_id: "speaker_0" },
    { text: "(śmiech)", start: 1, end: 1.5, type: "audio_event", speaker_id: "speaker_1" },
    { text: "Witam", start: 1.6, end: 2, type: "word", speaker_id: "speaker_1" },
    { text: "Budżet", start: 2.2, end: 2.6, type: "word", speaker_id: "speaker_0" },
  ];

  it("ElevenLabs: asks for speakers with word timestamps, never for voice matching, names or roles, and waits 20 minutes", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: "Dzień dobry. Witam Budżet", audio_duration_secs: 3, transcription_id: "tr_9", words }));
    const blob = new Blob([audio], { type: "audio/webm" });
    const result = await transcribe({ provider: "elevenlabs", key: "xi" }, "scribe_v3", { ...input, audio: blob }, { diarize: true });
    expect(result.turns).toEqual([
      { speaker: "speaker_0", start: 0, end: 0.9, text: "Dzień dobry." },
      { speaker: "speaker_1", start: 1.6, end: 2, text: "Witam" },
      { speaker: "speaker_0", start: 2.2, end: 2.6, text: "Budżet" },
    ]);
    const form = fetch.mock.calls[0][1]?.body as FormData;
    expect([form.get("diarize"), form.get("timestamps_granularity"), form.get("tag_audio_events")]).toEqual(["true", "word", "false"]);
    for (const name of ["use_speaker_library", "infer_speaker_names", "detect_speaker_roles", "num_speakers"]) expect(form.has(name)).toBe(false);
    expect((form.get("file") as File).size).toBe(audio.length);
    expect(timeout).toHaveBeenCalledWith(DIARIZE_TIMEOUT_MS);
  });

  it("refuses an answer with more words than a recording can hold, before looking at each", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: "x", words: Array.from({ length: 200_001 }, () => 0) }));
    await expect(transcribe({ provider: "elevenlabs", key: "xi" }, "scribe_v3", input, { diarize: true })).rejects.toThrow("bad_response");
  });

  it("OpenRouter: diarize with the verbose answer; numbered speakers become speaker_<n>", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      answer({ text: "Tak. Nie.", words: [{ word: "Tak.", start: 0.1, end: 0.3, speaker: 0, speaker_label: "speaker_0" }, { word: "Nie.", start: 0.5, end: 0.7, speaker: 1 }] }),
    );
    const result = await transcribe({ provider: "openrouter", key: "sk-or" }, "elevenlabs/scribe-v2", input, { diarize: true });
    expect(result.turns).toEqual([
      { speaker: "speaker_0", start: 0.1, end: 0.3, text: "Tak." },
      { speaker: "speaker_1", start: 0.5, end: 0.7, text: "Nie." },
    ]);
    const sent = body(fetch.mock.calls[0][1]);
    expect([sent.diarize, sent.response_format, sent.provider]).toEqual([true, "verbose_json", { zdr: true, options: { elevenlabs: { tag_audio_events: false } } }]);
    for (const name of ["use_speaker_library", "infer_speaker_names", "detect_speaker_roles"]) expect(sent).not.toHaveProperty(name);
  });

  it("a short note asks for no speakers", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: "x", words }));
    expect((await transcribe({ provider: "elevenlabs", key: "xi" }, "scribe_v3", input)).turns).toBeUndefined();
    const form = fetch.mock.calls[0][1]?.body as FormData;
    expect([form.has("diarize"), form.get("timestamps_granularity")]).toEqual([false, "none"]);
  });

  it("turnsFrom merges one speaker's words and skips spacing and events", () => {
    expect(turnsFrom([])).toEqual([]);
    expect(turnsFrom([{ text: "  ", speaker: "speaker_0" }, { text: "a", speaker: "speaker_0" }, { text: "b", speaker: "speaker_0", start: 3, end: 4 }])).toEqual([{ speaker: "speaker_0", start: 0, end: 4, text: "a b" }]);
  });

  it("tells whether an OpenRouter model separates speakers", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(answer({ id: "elevenlabs/scribe-v2", output_modalities: [{ type: "transcription", supported_parameters: { diarize: { type: "boolean" } } }] }))
      .mockResolvedValueOnce(answer({ id: "openai/whisper-1", output_modalities: [{ type: "transcription", supported_parameters: { keyterms: {} } }] }));
    expect(await openRouterDiarizes({ provider: "openrouter", key: "k" }, "elevenlabs/scribe-v2")).toBe(true);
    expect(fetch.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/audio/transcriptions/models/elevenlabs/scribe-v2");
    expect(await openRouterDiarizes({ provider: "openrouter", key: "k" }, "openai/whisper-1")).toBe(false);
  });
});

describe("forgetTranscript", () => {
  it("deletes the transcript from the ElevenLabs history; a failure logs only its code", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({})).mockResolvedValueOnce(answer({ detail: "forbidden" }, 403));
    await forgetTranscript({ provider: "elevenlabs", key: "k", eu: true }, "tr/1");
    expect(fetch.mock.calls[0][0]).toBe("https://api.eu.residency.elevenlabs.io/v1/speech-to-text/transcripts/tr%2F1");
    expect(fetch.mock.calls[0][1]?.method).toBe("DELETE");
    expect(warn).not.toHaveBeenCalled();
    await forgetTranscript({ provider: "elevenlabs", key: "k" }, "tr_2");
    expect(warn).toHaveBeenCalledWith("history_delete_invalid_key");
  });
});

describe("keyterms", () => {
  it("keeps unique names within the provider limits, at most 100", () => {
    expect(keyterms([" Anna  Nowak ", "Anna Nowak", "", "A [bracket]", "x".repeat(51), "one two three four five six", "Firma"])).toEqual(["Anna Nowak", "Firma"]);
    expect(keyterms(Array.from({ length: 300 }, (_, i) => `Name ${i}`))).toHaveLength(100);
  });
});
