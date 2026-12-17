import { z } from "zod";

/** Shared by server and browser: providers, functions, id rules, defaults and suggested model ids (research.md). */
export const AI_PROVIDERS = ["openrouter", "elevenlabs"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_FUNCTIONS = ["llm", "stt", "tts"] as const;
export type AiFunction = (typeof AI_FUNCTIONS)[number];

// Model and voice ids are only ever sent as JSON values, form fields or one URL-encoded path segment (the voice).
const id = z.string().trim().regex(/^[\w.:/-]{1,120}$/);
export const functionsSchema = z.object({
  llm: z.object({ provider: z.literal("openrouter"), model: id }),
  stt: z.object({ provider: z.enum(AI_PROVIDERS), model: id }),
  // The voice goes into the ElevenLabs path: letters, digits, _ and - only.
  tts: z.object({ provider: z.enum(AI_PROVIDERS), model: id, voice: z.string().trim().regex(/^[\w-]{1,120}$/).or(z.literal("")) }),
});
export type AiFunctions = z.infer<typeof functionsSchema>;
export type AiChoice = { provider: AiProvider; model: string; voice?: string };

/** Which providers can do each function and the ids offered for them; the first one is the default. */
export const SUGGESTED_MODELS: Record<AiFunction, Partial<Record<AiProvider, readonly string[]>>> = {
  llm: { openrouter: ["google/gemini-3.8-flash", "anthropic/claude-haiku-5.5"] },
  stt: { elevenlabs: ["scribe_v3", "scribe_v2"], openrouter: ["elevenlabs/scribe-v2"] },
  tts: { elevenlabs: ["eleven_multilingual_v2", "eleven_v3"], openrouter: ["elevenlabs/eleven-v4", "google/gemini-2.5-flash-tts", "mistralai/voxtral-mini-tts-3-0"] },
};

// Provisional (spec Assumptions): no voice is assumed, the owner picks one.
export const DEFAULT_FUNCTIONS: AiFunctions = {
  llm: { provider: "openrouter", model: "google/gemini-3.8-flash" },
  stt: { provider: "elevenlabs", model: "scribe_v3" },
  tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" },
};
