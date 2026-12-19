import { describe, expect, it } from "vitest";
import { DEFAULT_FUNCTIONS, functionsSchema, voiceAllowed } from "@/lib/ai/models";

const base = { llm: DEFAULT_FUNCTIONS.llm, stt: DEFAULT_FUNCTIONS.stt };
const tts = (provider: "openrouter" | "elevenlabs", voice: string) => functionsSchema.safeParse({ ...base, tts: { provider, model: "m", voice } }).success;

describe("TTS voice rules per provider (014 US6.1)", () => {
  it("accepts MAI voice ids on OpenRouter and refuses them for ElevenLabs direct (a URL path segment)", () => {
    expect(tts("openrouter", "pl-PL-Harper:MAI-Voice-2.1-Flash")).toBe(true);
    expect(tts("elevenlabs", "pl-PL-Harper:MAI-Voice-2.1-Flash")).toBe(false);
    expect(tts("elevenlabs", "21m00Tcm4TlvDq8ikWAM")).toBe(true);
    expect(tts("openrouter", "")).toBe(true);
  });

  it("refuses / and ../ for both providers, and over 120 characters", () => {
    for (const provider of ["openrouter", "elevenlabs"] as const) {
      for (const bad of ["../x", "a/b", "/", "a b", "x".repeat(121)]) expect(voiceAllowed(provider, bad), `${provider} ${bad}`).toBe(false);
    }
  });
});

describe("the assistant function", () => {
  it("defaults when a stored value from before 014 has none, and takes only OpenRouter", () => {
    const parsed = functionsSchema.parse({ ...base, tts: DEFAULT_FUNCTIONS.tts });
    expect(parsed.assistant).toEqual({ provider: "openrouter", model: "anthropic/claude-haiku-5.5" });
    expect(functionsSchema.safeParse({ ...base, tts: DEFAULT_FUNCTIONS.tts, assistant: { provider: "elevenlabs", model: "x" } }).success).toBe(false);
    expect(functionsSchema.safeParse({ ...base, tts: DEFAULT_FUNCTIONS.tts, assistant: { provider: "openrouter", model: "a b" } }).success).toBe(false);
  });
});
