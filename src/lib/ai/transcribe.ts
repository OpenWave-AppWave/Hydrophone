import { z } from "zod";
import { AiError, type AiTarget, aiRequest, readJson, ZDR } from "@/lib/ai/providers";
import { AUDIO_TYPES, type AudioMime } from "@/lib/audio";
import type { Turn } from "@/lib/insights/schema";

/**
 * Speech-to-text for one voice note with the configured provider and model (research.md): ElevenLabs Scribe directly
 * (multipart) or through OpenRouter (base64 JSON, zero-data-retention endpoints only). Up to 120 s per request.
 * 012: `diarize` (a recording of a whole conversation) asks for speakers with word timestamps and waits up to 20 minutes;
 * the audio may then be a file-backed Blob (`fs.openAsBlob`), so 100 MB is never held in memory for ElevenLabs.
 */
export type TranscribeInput = { audio: Uint8Array<ArrayBuffer> | Blob; mime: AudioMime; language: "pl" | "en"; keyterms: string[] };
export type Transcript = { text: string; durationMs: number | null; transcriptionId: string | null; turns?: Turn[] };

const TIMEOUT_MS = 120_000;
export const DIARIZE_TIMEOUT_MS = 20 * 60_000;
// A diarized 2-hour answer (a word entry per word and per space) is far over the usual 2 MB answer cap.
const DIARIZED_ANSWER = 32 * 1024 * 1024;
// OpenRouter takes base64 audio inline up to its multipart cap for providers other than OpenAI and Groq (research.md §1).
export const OPENROUTER_MAX_AUDIO = 25 * 1024 * 1024;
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

// Two hours of speech are about 25,000 words, and as many spaces between them.
const MAX_ENTRIES = 200_000;
/** Counted before the schema looks at each one: 32 MB can hold millions. */
const counted = <T extends z.ZodType>(schema: T) => z.preprocess((value) => (((value as { words?: unknown[] } | null)?.words?.length ?? 0) > MAX_ENTRIES ? null : value), schema);

const elevenWord = z.object({ text: z.string(), start: z.number().nullish(), end: z.number().nullish(), type: z.string().nullish(), speaker_id: z.string().max(40).nullish() });
const elevenAnswer = counted(z.object({ text: z.string(), audio_duration_secs: z.number().nullish(), transcription_id: z.string().max(200).nullish(), words: z.array(elevenWord).nullish() }));
const openrouterWord = z.object({ word: z.string(), start: z.number().nullish(), end: z.number().nullish(), speaker: z.number().int().nullish(), speaker_label: z.string().max(40).nullish() });
const openrouterAnswer = counted(z.object({ text: z.string(), usage: z.object({ seconds: z.number().nullish() }).nullish(), words: z.array(openrouterWord).nullish() }));

const ms = (seconds: number | null | undefined) => (seconds == null ? null : Math.round(seconds * 1000));

type Word = { text: string; start?: number | null; end?: number | null; speaker: string; type?: string | null };

/**
 * Consecutive words of one speaker as one turn (start and end in seconds). Spacing entries and audio events
 * ("(laughter)": emotional context, SR-004) are left out; words are joined with single spaces.
 */
export function turnsFrom(words: Word[]): Turn[] {
  const turns: Turn[] = [];
  for (const w of words) {
    if ((w.type && w.type !== "word") || !w.text.trim()) continue;
    const last = turns.at(-1);
    const start = w.start ?? last?.end ?? 0;
    const end = w.end ?? start;
    if (last && last.speaker === w.speaker) {
      last.text = `${last.text} ${w.text.trim()}`;
      last.end = end;
    } else turns.push({ speaker: w.speaker, start, end, text: w.text.trim() });
  }
  return turns;
}

// OpenRouter numbers speakers; ElevenLabs names them `speaker_<n>`: one form for both.
const speakerOf = (label: string | null | undefined, index: number | null | undefined) => label ?? `speaker_${index ?? 0}`;

async function viaOpenRouter(target: AiTarget, model: string, { audio, mime, language, keyterms: terms }: TranscribeInput, diarize: boolean): Promise<Transcript> {
  const bytes = audio instanceof Blob ? Buffer.from(await audio.arrayBuffer()) : Buffer.from(audio);
  const json = {
    model,
    input_audio: { data: bytes.toString("base64"), format: AUDIO_TYPES[mime].ext },
    language,
    ...(terms.length && { keyterms: terms }),
    ...(diarize && { diarize: true, response_format: "verbose_json" }),
    // SR-004: no "(laughter)"-style audio events from ElevenLabs' endpoint (its own default tags them).
    provider: { ...ZDR.provider, ...(diarize && { options: { elevenlabs: { tag_audio_events: false } } }) },
  };
  const response = await aiRequest(target, "/audio/transcriptions", { json, timeoutMs: diarize ? DIARIZE_TIMEOUT_MS : TIMEOUT_MS });
  const answer = await readJson(response, openrouterAnswer, diarize ? DIARIZED_ANSWER : undefined);
  const turns = diarize ? turnsFrom((answer.words ?? []).map((w) => ({ text: w.word, start: w.start, end: w.end, speaker: speakerOf(w.speaker_label, w.speaker) }))) : undefined;
  return { text: answer.text.trim(), durationMs: ms(answer.usage?.seconds), transcriptionId: null, ...(turns && { turns }) };
}

export async function transcribe(target: AiTarget, model: string, input: TranscribeInput, { diarize = false } = {}): Promise<Transcript> {
  if (target.provider === "openrouter") {
    try {
      return await viaOpenRouter(target, model, input, diarize);
    } catch (error) {
      // Models without keyterm support refuse the request (400/422): once more without them.
      if (!(error instanceof AiError && (error.code === "http_400" || error.code === "http_422") && input.keyterms.length)) throw error;
      return viaOpenRouter(target, model, { ...input, keyterms: [] }, diarize);
    }
  }
  const form = new FormData();
  form.set("model_id", model);
  form.set("language_code", input.language);
  // Never `use_speaker_library`, `infer_speaker_names` or `detect_speaker_roles`: speakers are told apart within this
  // file only, and named only by a member (SR-004).
  if (diarize) form.set("diarize", "true");
  form.set("timestamps_granularity", diarize ? "word" : "none");
  form.set("tag_audio_events", "false");
  for (const term of input.keyterms) form.append("keyterms", term);
  form.set("file", input.audio instanceof Blob ? input.audio : new Blob([input.audio], { type: input.mime }), `note.${AUDIO_TYPES[input.mime].ext}`);
  const response = await aiRequest(target, "/v1/speech-to-text", { form, timeoutMs: diarize ? DIARIZE_TIMEOUT_MS : TIMEOUT_MS });
  const answer = await readJson(response, elevenAnswer, diarize ? DIARIZED_ANSWER : undefined);
  const turns = diarize ? turnsFrom((answer.words ?? []).map((w) => ({ ...w, speaker: speakerOf(w.speaker_id, 0) }))) : undefined;
  return { text: answer.text.trim(), durationMs: ms(answer.audio_duration_secs), transcriptionId: answer.transcription_id ?? null, ...(turns && { turns }) };
}

const modelInfo = z.object({ output_modalities: z.array(z.object({ supported_parameters: z.record(z.string(), z.unknown()).nullish() })).nullish() });

/** 012: whether an OpenRouter speech-to-text model separates speakers (`diarize` among its supported parameters). */
export async function openRouterDiarizes(target: AiTarget, model: string) {
  const path = `/audio/transcriptions/models/${model.split("/").map(encodeURIComponent).join("/")}`;
  const info = await readJson(await aiRequest(target, path), modelInfo);
  return (info.output_modalities ?? []).some((m) => m.supported_parameters && "diarize" in m.supported_parameters);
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
