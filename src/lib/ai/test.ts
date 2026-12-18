import { z } from "zod";
import type { AiChoice, AiFunction } from "@/lib/ai/models";
import { AiError, type AiErrorCode, type AiTarget, aiRequest, readBytes, readJson, ZDR } from "@/lib/ai/providers";
import { SAMPLE_PL_OGG } from "@/lib/ai/sample-pl";
import { providerKey } from "@/lib/ai/settings";

/**
 * The Test buttons: one tiny real request per function with the saved key and the model (and voice) on the form.
 * Every OpenRouter request asks for zero-data-retention endpoints only.
 */
export type TestResult = { ok: true; ms: number; text?: string; audio?: string } | { ok: false; error: AiErrorCode | "not_configured" | "unreadable" | "voice_required" };

const textAnswer = z.object({ text: z.string() });
const chatAnswer = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1) });

async function testLlm(target: AiTarget, { model }: AiChoice) {
  const messages = [{ role: "user", content: "Odpowiedz jednym słowem: jak nazywa się stolica Polski?" }];
  const answer = await readJson(await aiRequest(target, "/chat/completions", { json: { model, messages, max_tokens: 200, ...ZDR } }), chatAnswer);
  return { text: answer.choices[0].message.content?.trim().slice(0, 200) ?? "" };
}

// Real transcriptions send the team's names as keyterms: the Test does too, so a model that refuses them shows here.
const SAMPLE_TERMS = ["Hydrophone"];

async function testStt(target: AiTarget, { model }: AiChoice) {
  if (target.provider === "openrouter") {
    const json = { model, input_audio: { data: SAMPLE_PL_OGG, format: "ogg" }, language: "pl", keyterms: SAMPLE_TERMS, ...ZDR };
    return { text: (await readJson(await aiRequest(target, "/audio/transcriptions", { json }), textAnswer)).text.slice(0, 500) };
  }
  const form = new FormData();
  form.set("model_id", model);
  form.set("language_code", "pol");
  for (const term of SAMPLE_TERMS) form.append("keyterms", term);
  form.set("file", new Blob([Buffer.from(SAMPLE_PL_OGG, "base64")], { type: "audio/ogg" }), "sample-pl.ogg");
  return { text: (await readJson(await aiRequest(target, "/v1/speech-to-text", { form }), textAnswer)).text.slice(0, 500) };
}

async function testTts(target: AiTarget, { model, voice }: AiChoice) {
  const input = "Dzień dobry!";
  const response =
    target.provider === "openrouter"
      ? await aiRequest(target, "/audio/speech", { json: { model, input, response_format: "mp3", ...(voice && { voice }), ...ZDR } })
      : await aiRequest(target, `/v1/text-to-speech/${encodeURIComponent(voice ?? "")}?output_format=mp3_44100_64`, { json: { text: input, model_id: model } });
  // Sent back to the browser as base64 for an <audio> element; never stored.
  return { audio: (await readBytes(response)).toString("base64") };
}

const TESTS = { llm: testLlm, stt: testStt, tts: testTts };

export async function testFunction(fn: AiFunction, choice: AiChoice): Promise<TestResult> {
  const { state, key, eu } = await providerKey(choice.provider);
  if (!key) return { ok: false, error: state === "unreadable" ? "unreadable" : "not_configured" };
  if (fn === "tts" && !choice.voice) return { ok: false, error: "voice_required" };
  const started = performance.now();
  try {
    const result = await TESTS[fn]({ provider: choice.provider, key, eu }, choice);
    return { ok: true, ms: Math.round(performance.now() - started), ...result };
  } catch (error) {
    if (error instanceof AiError) return { ok: false, error: error.code };
    throw error;
  }
}
