import { z } from "zod";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { deleteHistoryItem, speak, ttsFormat } from "@/lib/ai/speech";
import { conversationFor, takeSentence } from "@/lib/assistant/conversations";
import { fail, guard, NO_STORE } from "@/lib/assistant/http";

const body = z.strictObject({ seq: z.number().int().min(0).max(200) });
const FIRST_BYTE_MS = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * 014 (FR-024–FR-026, SR-009, SR-011): streams the PCM of one sentence the server produced for this conversation, once
 * per sequence number. The provider's bytes go through as they arrive (2 MB, 30 s); a failure before the first byte is
 * JSON, after it the stream errors. ElevenLabs direct: the history item is deleted after the stream (best effort).
 */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/speech">) {
  const guarded = await guard(request, body, { limit: ["assistant-speech", 200], id: (await params).id });
  if ("response" in guarded) return guarded.response;
  const { member, body: input, id } = guarded;
  if (!conversationFor(id, member.id)) return fail("not_found", 404);
  const { tts } = await aiConfig();
  if (!tts.key || !tts.voice) return fail(tts.key ? "voice_required" : "not_configured", 409);
  const sentence = await takeSentence(id, member.id, input.seq);
  if (!sentence.ok) return fail(sentence.error, sentence.error === "not_found" ? 404 : 409);

  const target = { provider: tts.provider, key: tts.key, eu: tts.eu };
  const firstByte = new AbortController();
  const timer = setTimeout(() => firstByte.abort(), FIRST_BYTE_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  let first: Uint8Array;
  let historyId: string | null = null;
  // SR-011: the ElevenLabs history item goes however the stream ends (done, error, cancelled by the member); once.
  let cleaned = false;
  const cleanup = (end: string) => {
    if (cleaned) return;
    cleaned = true;
    void deleteHistoryItem(target, historyId).then((deleted) => console.info(`assistant ${id} speech ${input.seq} ${end} bytes=${bytes}${target.provider === "elevenlabs" ? ` history_deleted=${deleted}` : ""}`));
  };
  let bytes = 0;
  try {
    const response = await speak(target, tts, sentence.text, AbortSignal.any([firstByte.signal, request.signal]));
    historyId = response.headers.get("history-item-id");
    if (!response.body) throw new AiError("bad_response");
    reader = response.body.getReader();
    const read = await reader.read();
    if (read.done || !read.value.length) throw new AiError("bad_response");
    first = read.value;
  } catch (error) {
    const code = error instanceof AiError ? error.code : firstByte.signal.aborted ? "timeout" : "unreachable";
    console.info(`assistant ${id} speech error ${code}`);
    if (historyId) cleanup("failed");
    return fail(code === "unreachable" && firstByte.signal.aborted ? "timeout" : code, 502);
  } finally {
    clearTimeout(timer);
  }
  bytes = first.length;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          cleanup("done");
          return;
        }
        bytes += value.length;
        if (bytes > MAX_BYTES) throw new Error("too_large");
        controller.enqueue(value);
      } catch {
        controller.error(new Error("speech"));
        void reader.cancel().catch(() => undefined);
        cleanup("failed");
      }
    },
    cancel() {
      void reader.cancel().catch(() => undefined);
      cleanup("cancelled");
    },
  });
  return new Response(stream, { headers: { ...NO_STORE, "Content-Type": "application/octet-stream", "X-Sample-Rate": String(ttsFormat(tts).sampleRate) } });
}
