import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elevenlabsTransport, framePump, type LiveEvent, MAX_PRE_READY, openLive, relayTransport } from "./live";

/** A browser WebSocket stand-in: records what is sent, lets the test deliver messages and close it. */
class FakeSocket {
  static last: FakeSocket;
  readyState = 1;
  binaryType = "blob";
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  deliver(value: unknown) {
    this.onmessage?.({ data: typeof value === "string" ? value : JSON.stringify(value) });
  }
}
const Socket = FakeSocket as unknown as typeof WebSocket;
const frame = (n: number) => Int16Array.from({ length: 1600 }, () => n);

describe("framePump", () => {
  it("keeps up to 10 s before ready, in order, then sends them paced at 1.5× real time", () => {
    const sent: number[] = [];
    const pump = framePump((f) => sent.push(f[0]));
    for (let i = 0; i < MAX_PRE_READY + 5; i++) pump.push(frame(i));
    expect(sent).toEqual([]);
    expect(pump.waiting()).toBe(MAX_PRE_READY);
    pump.ready();
    expect(sent).toEqual([0]);
    // Each new frame lets one or two waiting ones out: 15 frames per second at most, in order.
    for (let i = 0; i < 10; i++) pump.push(frame(1000 + i));
    expect(sent).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(pump.seconds()).toBeCloseTo(1.6);
  });
});

describe("elevenlabsTransport", () => {
  it("maps turn_probability onto the partial's turn, only as a number in [0, 1] (014)", () => {
    const events: LiveEvent[] = [];
    const t = elevenlabsTransport("wss://x/realtime?token=t", [], Socket);
    const ws = FakeSocket.last;
    t.onEvent((e) => events.push(e));
    ws.deliver({ message_type: "partial_transcript", text: "Co mam", turn_probability: 0.91 });
    ws.deliver({ message_type: "partial_transcript", text: "Co mam dziś", turn_probability: 7 });
    ws.deliver({ message_type: "partial_transcript", text: "Co" });
    expect(events).toEqual([{ type: "partial", text: "Co mam", turn: 0.91 }, { type: "partial", text: "Co mam dziś" }, { type: "partial", text: "Co" }]);
  });

  it("sends keyterms after session_started, base64 chunks and an empty final commit, and maps Scribe frames to v1 events", () => {
    const events: LiveEvent[] = [];
    const t = elevenlabsTransport("wss://x/realtime?token=t", ["Acme", "Łukasz Nowak"], Socket);
    const ws = FakeSocket.last;
    t.onEvent((e) => events.push(e));
    ws.deliver({ message_type: "session_started", session_id: "s" });
    expect(JSON.parse(ws.sent[0] as string)).toEqual({ message_type: "update_keyterms", keyterms: ["Acme", "Łukasz Nowak"] });
    t.send(Int16Array.from([1, -1]));
    expect(JSON.parse(ws.sent[1] as string)).toEqual({ message_type: "input_audio_chunk", audio_base_64: "AQD//w==", commit: false, sample_rate: 16000 });
    t.commit();
    expect(JSON.parse(ws.sent[2] as string)).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
    ws.deliver({ message_type: "partial_transcript", text: "Dzień" });
    ws.deliver({ message_type: "committed_transcript", text: "Dzień dobry." });
    ws.deliver({ message_type: "committed_transcript_with_timestamps", text: "Dzień dobry.", words: [] });
    ws.deliver({ message_type: "partial_transcript", text: "x".repeat(10_001) });
    ws.deliver("<script>not json");
    ws.deliver({ message_type: "session_time_limit_exceeded" });
    ws.deliver({ message_type: "quota_exceeded", error: "…" });
    expect(events).toEqual([{ type: "ready" }, { type: "partial", text: "Dzień" }, { type: "committed", text: "Dzień dobry." }, { type: "limit" }, { type: "error", code: "quota_exceeded" }]);
  });
});

describe("relayTransport", () => {
  it("sends the ticket only in the first frame, audio as binary, and passes v1 frames through", () => {
    const events: LiveEvent[] = [];
    const t = relayTransport("ws://localhost:3008/live", "a".repeat(43), Socket);
    const ws = FakeSocket.last;
    expect(ws.url).toBe("ws://localhost:3008/live");
    expect(ws.binaryType).toBe("arraybuffer");
    t.onEvent((e) => events.push(e));
    ws.onopen?.();
    expect(JSON.parse(ws.sent[0] as string)).toEqual({ type: "auth", v: 1, ticket: "a".repeat(43) });
    const pcm = Int16Array.from([1, 2]);
    t.send(pcm);
    expect(ws.sent[1]).toBe(pcm);
    ws.deliver({ type: "ready", sessionId: "11111111-1111-4111-8111-111111111111", maxSeconds: 60 });
    ws.deliver({ type: "partial", text: "Dzień" });
    ws.deliver({ type: "error", code: "access_denied" });
    ws.deliver({ type: "error", code: "made_up" });
    ws.deliver({ type: "something_else" });
    t.close();
    expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({ type: "stop" });
    ws.onclose?.();
    expect(events).toEqual([{ type: "ready" }, { type: "partial", text: "Dzień" }, { type: "error", code: "access_denied" }, { type: "closed" }]);
  });
});

describe("openLive", () => {
  class FakeNode {
    port = { onmessage: null as ((event: { data: Int16Array }) => void) | null };
    connect() {}
    disconnect() {}
  }
  const audio = { audioWorklet: { addModule: vi.fn(async () => undefined) }, destination: {} } as unknown as AudioContext;
  const source = { connect() {}, disconnect() {} } as unknown as MediaStreamAudioSourceNode;
  let fetches: string[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    fetches = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("AudioWorkletNode", FakeNode);
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 16));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (fetches.push(url), new Response(JSON.stringify({ ok: true, llm: true, proposals: [] })))));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  for (const [transport, ms] of [
    ["elevenlabs", 5_000],
    ["relay", 10_000],
  ] as const) {
    it(`falls back when ${transport} is not ready within ${ms / 1000} s`, async () => {
      const mint = transport === "elevenlabs" ? { ok: true as const, transport, sessionId: "s1", token: "t", url: "wss://x", keyterms: [], secondsLeft: 600 } : { ok: true as const, transport, sessionId: "s1", ticket: "a".repeat(43), url: "ws://r", secondsLeft: 600 };
      const lost = vi.fn();
      await openLive(mint, audio, source, { view() {}, ready() {}, lost, limit() {} });
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(lost).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(lost).toHaveBeenCalledWith("timeout");
      // The session is charged with what was streamed (nothing) and marked as a fallback.
      expect(fetches).toEqual(["/api/voice/live/s1/finish"]);
    });
  }

  it("streams buffered frames after ready, and on Stop commits and returns the committed text", async () => {
    const mint = { ok: true as const, transport: "relay" as const, sessionId: "s2", ticket: "a".repeat(43), url: "ws://r", secondsLeft: 600 };
    const views: string[] = [];
    const nodes: FakeNode[] = [];
    vi.stubGlobal(
      "AudioWorkletNode",
      class extends FakeNode {
        constructor() {
          super();
          nodes.push(this);
        }
      },
    );
    const live = await openLive(mint, audio, source, { view: (v) => views.push(`${v.status}:${v.segments.join("|")}:${v.partial}`), ready() {}, lost() {}, limit() {} });
    const ws = FakeSocket.last;
    ws.onopen?.();
    for (let i = 0; i < 3; i++) nodes[0].port.onmessage?.({ data: frame(i) });
    expect(ws.sent).toHaveLength(1);
    ws.deliver({ type: "ready", sessionId: "11111111-1111-4111-8111-111111111111", maxSeconds: 600 });
    expect((ws.sent[1] as Int16Array)[0]).toBe(0);
    ws.deliver({ type: "partial", text: "Dzień" });
    ws.deliver({ type: "partial", text: "Dzień dobry" });
    await vi.advanceTimersByTimeAsync(20);
    // Two partials, one render.
    expect(views.at(-1)).toBe("live::Dzień dobry");
    ws.deliver({ type: "committed", text: "Dzień dobry." });
    await vi.advanceTimersByTimeAsync(20);
    expect(fetches).toContain("/api/voice/live/s2/extract");
    const stopped = live.stop();
    expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({ type: "commit" });
    ws.deliver({ type: "committed", text: "Koniec." });
    await expect(stopped).resolves.toMatchObject({ ok: true, text: "Dzień dobry. Koniec." });
  });
});
