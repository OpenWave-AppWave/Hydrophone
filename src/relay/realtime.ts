import { z } from "zod";
import { realtimeUrl } from "@/lib/ai/providers";
import { MAX_OUTPUT_TOKENS, REALTIME_MODEL, REALTIME_PROVIDER, REALTIME_SAMPLE_RATE, REALTIME_VOICE, type RealtimeTool } from "@/lib/assistant/realtime";
import { LIMITS } from "@/relay/protocol";

/**
 * 015 (FR-005, FR-011, FR-012, FR-023, SR-005, SR-006): the pure parts of the realtime upstream: the fixed URL and
 * `session.update`, the server events the relay acts on (zod, with bounds), the cancelled-call rule and pricing.
 * Event names are OpenAI Realtime GA as relayed by OpenRouter (research.md; T001 records the real sequence).
 */
export const REALTIME_PROVIDER_PIN = JSON.stringify({ only: [REALTIME_PROVIDER], allow_fallbacks: false });
export const realtimeUpstreamUrl = () => `${realtimeUrl("openrouter")}?${new URLSearchParams({ model: REALTIME_MODEL, provider: REALTIME_PROVIDER_PIN })}`;

/** The one `session.update` (plan "Realtime session"): GA field names only, no transcription, no beta keys. */
export function sessionUpdate({ instructions, tools }: { instructions: string; tools: RealtimeTool[] }) {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions,
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE },
          noise_reduction: { type: "near_field" },
          turn_detection: { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: false, interrupt_response: false },
        },
        output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE }, voice: REALTIME_VOICE },
      },
      tools,
      tool_choice: "auto",
      max_output_tokens: MAX_OUTPUT_TOKENS,
    },
  };
}

const id = z.string().max(64);
const count = z.number().int().min(0).max(10_000_000).optional();
export const usage = z
  .object({
    input_tokens: count,
    output_tokens: count,
    input_token_details: z.object({ text_tokens: count, audio_tokens: count, cached_tokens: count, cached_tokens_details: z.object({ text_tokens: count, audio_tokens: count }).partial().nullish() }).partial().nullish(),
    output_token_details: z.object({ text_tokens: count, audio_tokens: count }).partial().nullish(),
  })
  .partial();
export type Usage = z.infer<typeof usage>;

const KNOWN = {
  "session.created": z.object({}),
  "session.updated": z.object({}),
  "input_audio_buffer.speech_started": z.object({}),
  "input_audio_buffer.committed": z.object({ item_id: id.optional() }),
  "response.created": z.object({ response: z.object({ id }) }),
  "response.output_audio.delta": z.object({ response_id: id, item_id: id, delta: z.string().max(65_536) }),
  "response.output_audio_transcript.done": z.object({ response_id: id, transcript: z.string().max(8_192) }),
  "response.function_call_arguments.done": z.object({ response_id: id, call_id: id, name: z.string().max(64), arguments: z.string().max(8_192) }),
  "response.done": z.object({ response: z.object({ id, status: z.enum(["completed", "cancelled", "failed", "incomplete", "in_progress"]), usage: usage.nullish() }) }),
  error: z.object({ error: z.object({ type: z.string().max(100).optional(), code: z.string().max(100).nullish(), message: z.string().max(2_000).nullish(), param: z.string().max(200).nullish(), event_id: z.string().max(100).nullish() }) }),
} as const;
type Known = typeof KNOWN;
export type UpstreamEvent = { [K in keyof Known]: { type: K } & z.infer<Known[K]> }[keyof Known];

/** A known event, `"ignored"` for an unknown type (doc: ignore what you do not recognise), `"malformed"` otherwise. */
export function upstreamEvent(raw: string): UpstreamEvent | "ignored" | "malformed" {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return "malformed";
  }
  if (typeof value !== "object" || value === null || !("type" in value) || typeof value.type !== "string") return "malformed";
  const type = value.type;
  // Not `in`: that also finds "constructor".
  if (!Object.hasOwn(KNOWN, type)) return "ignored";
  const parsed = KNOWN[type as keyof Known].safeParse(value);
  return parsed.success ? ({ ...parsed.data, type } as UpstreamEvent) : "malformed";
}

export type Call = { callId: string; name: string; arguments: string };
type Status = "in_progress" | "completed" | "cancelled" | "failed" | "incomplete";
export type Response = { id: string; status: Status; calls: Call[]; audioItem: string | null; bytes: number; text: string; readBack: string | null; turn: number; words: string; kind: "answer" | "readback" | "ack" | "goodbye" };

/**
 * FR-012, SR-003: responses by id. Function calls are held with their response and run only once it is `completed`;
 * a `cancelled`, `incomplete` or `failed` response drops them. A call for an unknown response is ignored.
 */
export class ResponseTable {
  private readonly rows = new Map<string, Response>();
  created(id: string, meta: Pick<Response, "readBack" | "turn" | "words" | "kind">) {
    const row: Response = { id, status: "in_progress", calls: [], audioItem: null, bytes: 0, text: "", ...meta };
    this.rows.set(id, row);
    // Old responses are of no use; a session has at most a few hundred.
    if (this.rows.size > 200) this.rows.delete(this.rows.keys().next().value!);
    return row;
  }
  get(id: string) {
    return this.rows.get(id);
  }
  call(id: string, call: Call) {
    const row = this.rows.get(id);
    if (row?.status === "in_progress" && row.calls.length < LIMITS.maxCalls) row.calls.push(call);
  }
  /** The calls to run now: all of a completed response, none otherwise (they are dropped either way). */
  done(id: string, status: Status): Call[] {
    const row = this.rows.get(id);
    if (!row || row.status !== "in_progress") return [];
    row.status = status;
    const calls = row.calls;
    row.calls = [];
    return status === "completed" ? calls : [];
  }
}

/** FR-017: what the member heard of a response becomes its history (no-op without audio). */
export const truncateEvent = (response: Pick<Response, "audioItem">, playedMs: number) =>
  response.audioItem ? { type: "conversation.item.truncate", item_id: response.audioItem, content_index: 0, audio_end_ms: Math.max(0, Math.round(playedMs)) } : null;

/**
 * The pinned prices of `openai/gpt-realtime-2.1` on Azure in USD per million tokens (OpenRouter endpoint data,
 * 2026-12-19; T001/T019 confirm). Cached input is billed at one rate.
 */
export const REALTIME_PRICES = { model: REALTIME_MODEL, date: "2026-12-19", audioIn: 32, audioOut: 64, textIn: 4, textOut: 24, cachedIn: 0.4 } as const;

/**
 * What a response without usage is taken to cost: the member's audio so far as input and what it said as output, both at
 * the audio rate (about 10 tokens a second in, 20 out).
 */
export const estimateUsage = (inputSeconds: number, outputSeconds: number): Usage => ({ input_tokens: Math.ceil(inputSeconds * 10), output_tokens: Math.ceil(outputSeconds * 20) });

/**
 * FR-023: one response's cost. Cached tokens priced at the cached rate per modality when the usage splits them;
 * otherwise they are taken from text first (text is the cheaper fresh input), which errs toward a higher cost.
 */
export function priceUsage(value: Usage | null | undefined) {
  if (!value) return 0;
  const p = REALTIME_PRICES;
  const inText = value.input_token_details?.text_tokens ?? 0;
  const inAudio = value.input_token_details?.audio_tokens ?? 0;
  const cached = value.input_token_details?.cached_tokens ?? 0;
  const split = value.input_token_details?.cached_tokens_details;
  const cachedText = Math.min(inText, split?.text_tokens ?? (split?.audio_tokens !== undefined ? cached - split.audio_tokens : cached));
  const cachedAudio = Math.min(inAudio, split?.audio_tokens ?? cached - cachedText);
  const outText = value.output_token_details?.text_tokens ?? 0;
  const outAudio = value.output_token_details?.audio_tokens ?? 0;
  // Without details every token counts as the dearest kind of its direction.
  const undetailedIn = value.input_token_details ? 0 : (value.input_tokens ?? 0);
  const undetailedOut = value.output_token_details ? 0 : (value.output_tokens ?? 0);
  const usd =
    (Math.max(0, inText - cachedText) * p.textIn +
      Math.max(0, inAudio - cachedAudio) * p.audioIn +
      (cachedText + cachedAudio) * p.cachedIn +
      outText * p.textOut +
      outAudio * p.audioOut +
      undetailedIn * p.audioIn +
      undetailedOut * p.audioOut) /
    1_000_000;
  return Math.min(5, usd);
}
