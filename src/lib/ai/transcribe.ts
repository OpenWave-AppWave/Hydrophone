import { z } from "zod";
import { AiError, type AiTarget, aiRequest, readJson, ZDR } from "@/lib/ai/providers";
import { AUDIO_TYPES, type AudioMime } from "@/lib/audio";

/**
 * Speech-to-text for one voice note with the configured provider and model (research.md): ElevenLabs Scribe directly
 * (multipart) or through OpenRouter (base64 JSON, zero-data-retention endpoints only). Up to 120 s per request.
 */
export type TranscribeInput = { audio: Uint8Array<ArrayBuffer>; mime: AudioMime; language: "pl" | "en"; keyterms: string[] };
export type Transcript = { text: string; durationMs: number | null; transcriptionId: string | null };

const TIMEOUT_MS = 120_000;
// ElevenLabs refuses terms over 50 characters, over 5 words or with these characters; OpenRouter passes them on.
const BAD_TERM = /[<>{}[\]\\]/;
// Over 100 keyterms ElevenLabs bills at least 20 s per request.
export const MAX_TERMS = 100;

/** Names usable as keyterms: trimmed, unique, within the providers' limits, at most MAX_TERMS. */
export function keyterms(names: string[]) {
  const terms = new Set<string>();
  for (const name of names) {
    const term = name.trim().replace(/\s+/g, " ");
    if (term && term.length <= 50 && term.split(" ").length <= 5 && !BAD_TERM.test(term)) terms.add(term);
    if (terms.size === MAX_TERMS) break;
  }
  return [...terms];
}

const elevenAnswer = z.object({ text: z.string(), audio_duration_secs: z.number().nullish(), transcription_id: z.string().max(200).nullish() });
const openrouterAnswer = z.object({ text: z.string(), usage: z.object({ seconds: z.number().nullish() }).nullish() });

const ms = (seconds: number | null | undefined) => (seconds == null ? null : Math.round(seconds * 1000));

async function viaOpenRouter(target: AiTarget, model: string, { audio, mime, language, keyterms: terms }: TranscribeInput): Promise<Transcript> {
  const json = { model, input_audio: { data: Buffer.from(audio).toString("base64"), format: AUDIO_TYPES[mime].ext }, language, ...(terms.length && { keyterms: terms }), ...ZDR };
  const answer = await readJson(await aiRequest(target, "/audio/transcriptions", { json, timeoutMs: TIMEOUT_MS }), openrouterAnswer);
  return { text: answer.text.trim(), durationMs: ms(answer.usage?.seconds), transcriptionId: null };
}

export async function transcribe(target: AiTarget, model: string, input: TranscribeInput): Promise<Transcript> {
  if (target.provider === "openrouter") {
    try {
      return await viaOpenRouter(target, model, input);
    } catch (error) {
      // Models without keyterm support refuse the request (400/422): once more without them.
      if (!(error instanceof AiError && (error.code === "http_400" || error.code === "http_422") && input.keyterms.length)) throw error;
      return viaOpenRouter(target, model, { ...input, keyterms: [] });
    }
  }
  const form = new FormData();
  form.set("model_id", model);
  form.set("language_code", input.language);
  form.set("timestamps_granularity", "none");
  form.set("tag_audio_events", "false");
  for (const term of input.keyterms) form.append("keyterms", term);
  form.set("file", new Blob([input.audio], { type: input.mime }), `note.${AUDIO_TYPES[input.mime].ext}`);
  const answer = await readJson(await aiRequest(target, "/v1/speech-to-text", { form, timeoutMs: TIMEOUT_MS }), elevenAnswer);
  return { text: answer.text.trim(), durationMs: ms(answer.audio_duration_secs), transcriptionId: answer.transcription_id ?? null };
}

/**
 * Without an Enterprise plan (zero retention) ElevenLabs keeps each transcript in the account's history: deleted there
 * once the note is saved. Best effort; a failure only leaves it in that history (research.md) and logs its code.
 */
export async function forgetTranscript(target: AiTarget, transcriptionId: string) {
  try {
    await aiRequest(target, `/v1/speech-to-text/transcripts/${encodeURIComponent(transcriptionId)}`, { method: "DELETE" });
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    console.warn(`history_delete_${error.code}`);
  }
}
