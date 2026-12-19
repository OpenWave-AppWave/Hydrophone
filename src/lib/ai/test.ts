import { z } from "zod";
import type { AiChoice, AiFunction } from "@/lib/ai/models";
import { chatTools } from "@/lib/ai/chat";
import { AiError, type AiErrorCode, type AiTarget, aiRequest, readBytes, readJson, ZDR } from "@/lib/ai/providers";
import { SAMPLE_PL_OGG } from "@/lib/ai/sample-pl";
import { providerKey } from "@/lib/ai/settings";
import { deleteHistoryItem, speak, ttsFormat, wav } from "@/lib/ai/speech";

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

async function testTts(target: AiTarget, choice: AiChoice) {
  // 014 (FR-025): the same PCM request the assistant streams, wrapped in a WAV header for the preview.
  const response = await speak(target, choice, "Dzień dobry!");
  const pcm = await readBytes(response);
  await deleteHistoryItem(target, response.headers.get("history-item-id"));
  // Sent back to the browser as base64 for an <audio> element; never stored.
  return { audio: wav(pcm, ttsFormat(choice).sampleRate).toString("base64") };
}

const GET_TIME = { type: "function" as const, function: { name: "get_time", description: "Returns the current time.", parameters: { type: "object", properties: {}, additionalProperties: false } } };

/** 014 (US6.3): one tool-calling request under ZDR with a dummy tool the model must call. */
async function testAssistant(target: AiTarget, { model }: AiChoice) {
  const { toolCalls } = await chatTools(target, model, [{ role: "user", content: "Która godzina?" }], [GET_TIME], { toolChoice: "required" });
  if (!toolCalls.some((c) => c.function.name === "get_time")) throw new AiError("bad_response");
  return { text: "get_time" };
}

const TESTS = { llm: testLlm, stt: testStt, tts: testTts, assistant: testAssistant };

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
