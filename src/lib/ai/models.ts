import { z } from "zod";

/** Shared by server and browser: providers, functions, id rules, defaults and suggested model ids (research.md). */
export const AI_PROVIDERS = ["openrouter", "elevenlabs"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_FUNCTIONS = ["llm", "stt", "tts", "assistant"] as const;
export type AiFunction = (typeof AI_FUNCTIONS)[number];

// Model and voice ids are only ever sent as JSON values, form fields or one URL-encoded path segment (the voice).
const id = z.string().trim().regex(/^[\w.:/-]{1,120}$/);
// 014 (FR-030, US6.1): the voice goes into the ElevenLabs URL path (letters, digits, _ and - only); on OpenRouter it is
// a JSON value and MAI voices carry `:` and `.` (`pl-PL-Harper:MAI-Voice-2.1-Flash`). Never `/`.
const VOICE_RULES: Record<AiProvider, RegExp> = { elevenlabs: /^[\w-]{1,120}$/, openrouter: /^[\w.:-]{1,120}$/ };
export const voiceAllowed = (provider: AiProvider, voice: string) => voice === "" || VOICE_RULES[provider].test(voice);

// Provisional (spec A-5, T001 confirms on the owner's key): the cheapest and fastest ZDR tool-calling candidate.
const DEFAULT_ASSISTANT = { provider: "openrouter" as const, model: "anthropic/claude-haiku-5.5" };

export const functionsSchema = z.object({
  llm: z.object({ provider: z.literal("openrouter"), model: id }),
  stt: z.object({ provider: z.enum(AI_PROVIDERS), model: id }),
  tts: z
    .object({ provider: z.enum(AI_PROVIDERS), model: id, voice: z.string().trim() })
    .superRefine((value, ctx) => {
      if (!voiceAllowed(value.provider, value.voice)) ctx.addIssue({ code: "custom", path: ["voice"], message: "invalid voice" });
    }),
  // 014: the assistant's fast tool-calling model; stored values from before 014 have none and get the default.
  assistant: z.object({ provider: z.literal("openrouter"), model: id }).default(DEFAULT_ASSISTANT),
});
export type AiFunctions = z.infer<typeof functionsSchema>;
export type AiFunctionsInput = z.input<typeof functionsSchema>;
export type AiChoice = { provider: AiProvider; model: string; voice?: string };

/** Which providers can do each function and the ids offered for them; the first one is the default. */
export const SUGGESTED_MODELS: Record<AiFunction, Partial<Record<AiProvider, readonly string[]>>> = {
  llm: { openrouter: ["google/gemini-3.8-flash", "anthropic/claude-haiku-5.5"] },
  stt: { elevenlabs: ["scribe_v3", "scribe_v2"], openrouter: ["elevenlabs/scribe-v2"] },
  // 014 A-6 (provisional until T001): MAI first, measured against ElevenLabs Flash on the owner's key.
  tts: {
    elevenlabs: ["eleven_multilingual_v2", "eleven_v3", "eleven_flash_v2_5"],
    openrouter: ["microsoft/mai-voice-2.1-flash", "elevenlabs/eleven-flash-v2.5", "google/gemini-3.8-flash-tts", "elevenlabs/eleven-v4", "google/gemini-2.5-flash-tts", "mistralai/voxtral-mini-tts-3-0"],
  },
  assistant: { openrouter: ["anthropic/claude-haiku-5.5", "google/gemini-3.8-flash", "openai/gpt-5.4-mini"] },
};

/** 014 (FR-030): Polish voices offered per TTS model (a `<datalist>`; any valid id can be typed). */
export const SUGGESTED_VOICES: Record<string, readonly string[]> = {
  "microsoft/mai-voice-2.1-flash": ["pl-PL-Harper:MAI-Voice-2.1-Flash", "pl-PL-Grant:MAI-Voice-2.1-Flash"],
  "elevenlabs/eleven-flash-v2.5": ["sarah", "george"],
  "google/gemini-3.8-flash-tts": ["Kore", "Puck", "Charon"],
  "google/gemini-2.5-flash-tts": ["Kore", "Puck", "Charon"],
};

// Provisional (spec Assumptions): no voice is assumed, the owner picks one.
export const DEFAULT_FUNCTIONS: AiFunctions = {
  llm: { provider: "openrouter", model: "google/gemini-3.8-flash" },
  stt: { provider: "elevenlabs", model: "scribe_v3" },
  tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" },
  assistant: DEFAULT_ASSISTANT,
};
