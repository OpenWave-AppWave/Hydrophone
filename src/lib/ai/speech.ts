import type { AiChoice } from "@/lib/ai/models";
import { type AiTarget, aiRequest, ZDR } from "@/lib/ai/providers";

/**
 * 014 (FR-024, FR-025): speech out. Every TTS request asks for raw PCM (16-bit mono little-endian) at the model's rate:
 * the assistant streams it into the playback worklet, the Integrations Test wraps it in a WAV header. Gemini TTS refuses
 * `mp3`, so no model gets it. The rate table is provisional until T001 measures each default model.
 */
export type TtsFormat = { sampleRate: number; openrouter?: { response_format: "pcm" }; elevenlabs?: { outputFormat: "pcm_24000" } };

export function ttsFormat(choice: Pick<AiChoice, "provider" | "model">): TtsFormat {
  if (choice.provider === "elevenlabs") return { sampleRate: 24_000, elevenlabs: { outputFormat: "pcm_24000" } };
  return { sampleRate: choice.model.startsWith("heygen/") ? 44_100 : 24_000, openrouter: { response_format: "pcm" } };
}

/** Up to 30 s for the whole answer (SR-009); the caller enforces the first byte and the byte cap. */
export const SPEECH_TIMEOUT_MS = 30_000;

/** The provider's streaming answer (body not read). ElevenLabs direct: its `history-item-id` header names the item to delete. */
export function speak(target: AiTarget, choice: AiChoice, text: string, signal?: AbortSignal) {
  if (target.provider === "openrouter") {
    const json = { model: choice.model, input: text, ...(choice.voice && { voice: choice.voice }), ...ttsFormat(choice).openrouter, ...ZDR };
    return aiRequest(target, "/audio/speech", { json, signal, timeoutMs: SPEECH_TIMEOUT_MS });
  }
  const path = `/v1/text-to-speech/${encodeURIComponent(choice.voice ?? "")}/stream?output_format=pcm_24000`;
  return aiRequest(target, path, { json: { text, model_id: choice.model }, signal, timeoutMs: SPEECH_TIMEOUT_MS });
}

/** SR-011: best effort, never throws; true when the item was deleted. */
export async function deleteHistoryItem(target: AiTarget, id: string | null) {
  if (target.provider !== "elevenlabs" || !id || !/^[\w-]{1,100}$/.test(id)) return false;
  return aiRequest(target, `/v1/history/${id}`, { method: "DELETE", timeoutMs: 5_000 }).then(
    () => true,
    () => false,
  );
}

/** PCM16 mono with the 44-byte RIFF/WAVE header. */
export function wav(pcm: Uint8Array, rate: number) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
