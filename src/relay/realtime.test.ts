import { describe, expect, it } from "vitest";
import { priceUsage, REALTIME_PRICES, ResponseTable, realtimeUpstreamUrl, sessionUpdate, truncateEvent, upstreamEvent } from "@/relay/realtime";

describe("realtime upstream (SR-005)", () => {
  it("pins the model and Azure without fallback, nothing else in the URL", () => {
    const url = new URL(realtimeUpstreamUrl());
    expect(url.pathname).toBe("/api/alpha/realtime");
    expect(Object.fromEntries(url.searchParams)).toEqual({ model: "openai/gpt-realtime-2.1", provider: '{"only":["azure"],"allow_fallbacks":false}' });
  });

  it("sends exactly the GA session fields: no transcription, no beta names, VAD without responses", () => {
    const update = sessionUpdate({ instructions: "x", tools: [{ type: "function", name: "list_deals", description: "d", parameters: {} }] });
    const json = JSON.stringify(update);
    expect(json).not.toMatch(/transcription|"modalities"|input_audio_format|max_response_output_tokens/);
    expect(Object.keys(update.session).sort()).toEqual(["audio", "instructions", "max_output_tokens", "output_modalities", "tool_choice", "tools", "type"]);
    expect(update.session.audio.input.turn_detection).toMatchObject({ type: "server_vad", create_response: false, interrupt_response: false });
    expect(update.session.audio.input.format).toEqual({ type: "audio/pcm", rate: 24000 });
    expect(update.session.audio.output).toEqual({ format: { type: "audio/pcm", rate: 24000 }, voice: "marin" });
    expect(update.session.max_output_tokens).toBe(1600);
  });
});

describe("upstream events (SR-006)", () => {
  it("parses known events, ignores unknown types and flags malformed or oversized ones", () => {
    expect(upstreamEvent(JSON.stringify({ type: "response.created", response: { id: "resp_1" } }))).toMatchObject({ type: "response.created", response: { id: "resp_1" } });
    expect(upstreamEvent(JSON.stringify({ type: "openrouter.keepalive" }))).toBe("ignored");
    for (const type of ["constructor", "toString", "__proto__"]) expect(upstreamEvent(JSON.stringify({ type }))).toBe("ignored");
    expect(upstreamEvent(JSON.stringify({ type: "response.created", response: {} }))).toBe("malformed");
    expect(upstreamEvent("{")).toBe("malformed");
    expect(upstreamEvent(JSON.stringify({ no: "type" }))).toBe("malformed");
    expect(upstreamEvent(JSON.stringify({ type: "response.output_audio.delta", response_id: "r", item_id: "i", delta: "A".repeat(65_537) }))).toBe("malformed");
    expect(upstreamEvent(JSON.stringify({ type: "response.function_call_arguments.done", response_id: "r", call_id: "c", name: "x", arguments: "a".repeat(8_193) }))).toBe("malformed");
    expect(upstreamEvent(JSON.stringify({ type: "response.output_audio_transcript.done", response_id: "r".repeat(65), transcript: "" }))).toBe("malformed");
  });
});

describe("ResponseTable (FR-012, SR-003)", () => {
  const call = { callId: "call_1", name: "list_deals", arguments: "{}" };
  const meta = { readBack: null, turn: 1, words: "", kind: "answer" as const };

  it("runs a completed response's calls once", () => {
    const table = new ResponseTable();
    table.created("r1", meta);
    table.call("r1", call);
    expect(table.done("r1", "completed")).toEqual([call]);
    expect(table.done("r1", "completed")).toEqual([]);
  });

  for (const status of ["cancelled", "incomplete", "failed"] as const) {
    it(`drops the calls of a ${status} response`, () => {
      const table = new ResponseTable();
      table.created("r1", meta);
      table.call("r1", call);
      expect(table.done("r1", status)).toEqual([]);
    });
  }

  it("ignores calls for unknown or finished responses", () => {
    const table = new ResponseTable();
    table.call("nope", call);
    expect(table.done("nope", "completed")).toEqual([]);
    table.created("r1", meta);
    table.done("r1", "completed");
    table.call("r1", call);
    expect(table.get("r1")?.calls).toEqual([]);
  });

  it("truncates at what was heard, only for a response with audio", () => {
    expect(truncateEvent({ audioItem: "item_1" }, 1234.4)).toEqual({ type: "conversation.item.truncate", item_id: "item_1", content_index: 0, audio_end_ms: 1234 });
    expect(truncateEvent({ audioItem: null }, 1000)).toBeNull();
  });
});

describe("priceUsage (FR-023)", () => {
  const p = REALTIME_PRICES;
  it("prices fresh, cached and output tokens per modality", () => {
    const usd = priceUsage({
      input_token_details: { text_tokens: 1_000, audio_tokens: 2_000, cached_tokens: 1_500, cached_tokens_details: { text_tokens: 500, audio_tokens: 1_000 } },
      output_token_details: { text_tokens: 100, audio_tokens: 1_000 },
    });
    expect(usd).toBeCloseTo((500 * p.textIn + 1_000 * p.audioIn + 1_500 * p.cachedIn + 100 * p.textOut + 1_000 * p.audioOut) / 1e6, 10);
  });

  it("without a split takes cached tokens from text first (the higher estimate)", () => {
    const usd = priceUsage({ input_token_details: { text_tokens: 1_000, audio_tokens: 2_000, cached_tokens: 1_500 } });
    expect(usd).toBeCloseTo((0 * p.textIn + 1_500 * p.audioIn + 1_500 * p.cachedIn) / 1e6, 10);
  });

  it("prices undetailed totals at the dearest rate, nothing for no usage", () => {
    expect(priceUsage({ input_tokens: 1_000, output_tokens: 1_000 })).toBeCloseTo((1_000 * p.audioIn + 1_000 * p.audioOut) / 1e6, 10);
    expect(priceUsage(null)).toBe(0);
  });
});
