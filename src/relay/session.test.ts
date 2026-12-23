import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Consumed } from "@/relay/ticket";
import { closeCode, type Deps, serve, statusCode } from "@/relay/session";

class FakeSocket extends EventEmitter {
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  terminated = false;
  bufferedAmount = 0;
  readyState = 1;
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
  frames() {
    return this.sent.map((s) => JSON.parse(s));
  }
}

const TICKET = "a".repeat(43);
const SESSION: Consumed = { id: "11111111-1111-4111-8111-111111111111", memberId: "member-1", reservedSeconds: 6, language: "pl", purpose: "note" };
const flush = () => setImmediate();

function setup(overrides: Partial<Deps> = {}, session: Consumed = SESSION) {
  const browser = new FakeSocket();
  const upstream = new FakeSocket();
  upstream.readyState = 0;
  const lines: string[] = [];
  const deps: Deps = {
    consume: vi.fn(async (ticket: string) => (ticket === TICKET ? session : null)),
    key: async () => "sk-or-v1-secret-key",
    allowed: async () => true,
    connect: vi.fn(() => upstream as never),
    measured: vi.fn(async () => undefined),
    log: (line) => lines.push(line),
    ...overrides,
  };
  serve(browser as never, deps);
  const text = (value: unknown) => browser.emit("message", Buffer.from(typeof value === "string" ? value : JSON.stringify(value)), false);
  const audio = (bytes: number) => browser.emit("message", Buffer.alloc(bytes), true);
  const fromUpstream = (value: unknown) => upstream.emit("message", Buffer.from(JSON.stringify(value)), false);
  const ready = async () => {
    text({ type: "auth", v: 1, ticket: TICKET });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    upstream.readyState = 1;
    upstream.emit("open");
    fromUpstream({ message_type: "session_started", session_id: "x" });
  };
  return { browser, upstream, deps, lines, text, audio, fromUpstream, ready };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe("relay session: authentication", () => {
  it("closes 1008 auth_failed without an auth frame within 5 s", async () => {
    const { browser, deps } = setup();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(browser.closed).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.closed).toEqual({ code: 1008, reason: "auth_timeout" });
    expect(browser.frames()).toEqual([{ type: "error", code: "auth_failed" }]);
    expect(deps.consume).not.toHaveBeenCalled();
  });

  it("refuses anything but auth as the first frame, and an unknown or replayed ticket", async () => {
    for (const first of [{ type: "commit" }, { type: "auth", v: 2, ticket: TICKET }, { type: "auth", v: 1, ticket: "short" }, "not json", { type: "auth", v: 1, ticket: TICKET, extra: 1 }]) {
      const { browser, text } = setup();
      text(first);
      expect(browser.closed?.code, JSON.stringify(first)).toBe(1008);
    }
    const binary = setup();
    binary.audio(3200);
    expect(binary.browser.closed).toEqual({ code: 1008, reason: "auth_failed" });
    const replay = setup({ consume: async () => null });
    replay.text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    expect(replay.browser.closed).toEqual({ code: 1008, reason: "auth_failed" });
    expect(replay.browser.frames()).toEqual([{ type: "error", code: "auth_failed" }]);
  });

  it("opens one upstream with the server's key, the session language and fixed parameters only", async () => {
    const { deps, ready, browser } = setup();
    await ready();
    expect(deps.connect).toHaveBeenCalledTimes(1);
    expect(deps.connect).toHaveBeenCalledWith(
      "wss://openrouter.ai/api/alpha/realtime?model=elevenlabs%2Fscribe-v3-live&audio_format=pcm_16000&language_code=pl&commit_strategy=vad&provider=%7B%22only%22%3A%5B%22elevenlabs%22%5D%2C%22allow_fallbacks%22%3Afalse%7D",
      "sk-or-v1-secret-key",
    );
    expect(browser.frames()).toEqual([{ type: "ready", sessionId: SESSION.id, maxSeconds: 6 }]);
  });

  it("refuses a third socket of the same member with 1013, and a member without the gate with access_denied", async () => {
    const member = { ...SESSION, memberId: "member-cap" };
    const a = setup({}, member);
    const b = setup({}, member);
    const c = setup({}, member);
    for (const s of [a, b, c]) s.text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    expect(c.browser.closed).toEqual({ code: 1013, reason: "member_limit" });
    expect(a.browser.closed).toBeNull();
    const gated = setup({ allowed: async () => false }, { ...SESSION, memberId: "member-gate" });
    gated.text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    await flush();
    expect(gated.browser.frames()).toEqual([{ type: "error", code: "access_denied" }]);
    expect(gated.deps.connect).not.toHaveBeenCalled();
  });
});

describe("relay session: audio and transcripts", () => {
  it("forwards PCM as input_audio_chunk and transcript events as v1 frames, never update_keyterms", async () => {
    const { upstream, browser, ready, audio, text, fromUpstream } = setup({}, { ...SESSION, memberId: "m-audio" });
    await ready();
    audio(3200);
    text({ type: "commit" });
    fromUpstream({ message_type: "partial_transcript", text: "Dzień" });
    fromUpstream({ message_type: "committed_transcript", text: "Dzień dobry." });
    fromUpstream({ message_type: "something_new", text: "ignored" });
    fromUpstream({ message_type: "partial_transcript", text: "x".repeat(10_001) });
    const sent = upstream.frames();
    expect(sent[0]).toEqual({ message_type: "input_audio_chunk", audio_base_64: Buffer.alloc(3200).toString("base64"), commit: false, sample_rate: 16000 });
    expect(sent[1]).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
    expect(upstream.sent.join()).not.toContain("keyterms");
    expect(browser.frames().slice(1)).toEqual([
      { type: "partial", text: "Dzień" },
      { type: "committed", text: "Dzień dobry." },
    ]);
  });

  it("closes 1008 bad_frame on odd, empty, oversized or early binary frames and on unknown text frames", async () => {
    for (const bytes of [3, 0, 6402]) {
      const s = setup({}, { ...SESSION, memberId: `m-bad-${bytes}` });
      await s.ready();
      s.audio(bytes);
      expect(s.browser.closed, String(bytes)).toEqual({ code: 1008, reason: "bad_frame" });
    }
    const early = setup({}, { ...SESSION, memberId: "m-early" });
    early.text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    early.audio(3200);
    expect(early.browser.closed).toEqual({ code: 1008, reason: "bad_frame" });
    const unknown = setup({}, { ...SESSION, memberId: "m-unknown" });
    await unknown.ready();
    unknown.text({ type: "update_keyterms", keyterms: ["x"] });
    expect(unknown.browser.closed).toEqual({ code: 1008, reason: "bad_frame" });
    expect(unknown.upstream.sent).toEqual([]);
  });

  it("closes 1008 rate_exceeded over 64 KiB/s or 50 frames/s averaged over 2 s", async () => {
    const bytes = setup({}, { ...SESSION, memberId: "m-rate" });
    await bytes.ready();
    // 2 s of budget at once: 131 072 bytes; the 21st full frame is over it.
    for (let i = 0; i < 20; i++) bytes.audio(6400);
    expect(bytes.browser.closed).toBeNull();
    bytes.audio(6400);
    expect(bytes.browser.closed).toEqual({ code: 1008, reason: "rate_exceeded" });

    const frames = setup({}, { ...SESSION, memberId: "m-frames" });
    await frames.ready();
    for (let i = 0; i < 100; i++) frames.audio(2);
    expect(frames.browser.closed).toBeNull();
    frames.audio(2);
    expect(frames.browser.closed).toEqual({ code: 1008, reason: "rate_exceeded" });

    // Real-time audio (10 frames of 3 200 bytes per second) never hits the limit.
    const steady = setup({}, { ...SESSION, memberId: "m-steady", reservedSeconds: 600 });
    await steady.ready();
    for (let i = 0; i < 300; i++) {
      steady.audio(3200);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(steady.browser.closed).toBeNull();
  });

  it("closes 1008 rate_exceeded on a stream of text frames that ask for nothing", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-text" });
    await s.ready();
    for (let i = 0; i < 100; i++) s.text({ type: "played", responseId: "x", playedMs: 1 });
    expect(s.browser.closed).toBeNull();
    s.text({ type: "played", responseId: "x", playedMs: 1 });
    expect(s.browser.closed).toEqual({ code: 1008, reason: "rate_exceeded" });
  });

  it("audio sent faster than it was spoken ends at the reserved time and is charged as audio", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-fast", reservedSeconds: 30 });
    await s.ready();
    // Twice real time: 20 frames of 0.1 s every second.
    for (let i = 0; i < 200; i++) {
      s.audio(3200);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(s.browser.closed).toBeNull();
    s.text({ type: "stop" });
    expect(s.deps.measured).toHaveBeenCalledWith(SESSION.id, 20);
    const over = setup({}, { ...SESSION, memberId: "m-over", reservedSeconds: 30 });
    await over.ready();
    for (let i = 0; i < 460 && !over.browser.closed; i++) {
      over.audio(3200);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(over.browser.closed).toEqual({ code: 1000, reason: "limit" });
    expect(over.upstream.sent.length).toBeLessThanOrEqual(450);
    expect(over.deps.measured).toHaveBeenCalledWith(SESSION.id, 30);
  });

  it("closes 1008 rate_exceeded on a stream of commit frames", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-commits" });
    await s.ready();
    for (let i = 0; i < 5; i++) s.text({ type: "commit" });
    expect(s.browser.closed).toBeNull();
    s.text({ type: "commit" });
    expect(s.browser.closed).toEqual({ code: 1008, reason: "rate_exceeded" });
    expect(s.upstream.frames().filter((f) => f.commit)).toHaveLength(5);
  });

  it("allows 100 commit frames for an assistant session, the purpose taken from the consumed row (014)", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-assistant", purpose: "assistant" });
    await s.ready();
    for (let i = 0; i < 100; i++) s.text({ type: "commit" });
    expect(s.browser.closed).toBeNull();
    s.text({ type: "commit" });
    expect(s.browser.closed).toEqual({ code: 1008, reason: "rate_exceeded" });
  });

  it("forwards turn_probability as turn only when it is a number in [0, 1] (014)", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-turn" });
    await s.ready();
    s.fromUpstream({ message_type: "partial_transcript", text: "Co", turn_probability: 0.42 });
    s.fromUpstream({ message_type: "partial_transcript", text: "Co mam", turn_probability: 1.5 });
    s.fromUpstream({ message_type: "partial_transcript", text: "Co mam dziś", turn_probability: "0.9" });
    s.fromUpstream({ message_type: "committed_transcript", text: "Co mam dziś?", turn_probability: 0.9 });
    expect(s.browser.frames().slice(1)).toEqual([
      { type: "partial", text: "Co", turn: 0.42 },
      { type: "partial", text: "Co mam" },
      { type: "partial", text: "Co mam dziś" },
      { type: "committed", text: "Co mam dziś?" },
    ]);
  });

  it("closes on 15 s without a frame either way", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-idle", reservedSeconds: 600 });
    await s.ready();
    await vi.advanceTimersByTimeAsync(14_000);
    s.audio(3200);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(s.browser.closed).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.browser.closed).toEqual({ code: 1008, reason: "idle" });
    expect(s.browser.frames().at(-1)).toEqual({ type: "error", code: "idle" });
  });

  it("sends limit at the reserved cap, closes both sockets and records the measured seconds", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-cap" });
    await s.ready();
    for (let i = 0; i < 6; i++) {
      s.audio(3200);
      await vi.advanceTimersByTimeAsync(999);
    }
    expect(s.browser.closed).toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    expect(s.browser.frames().at(-1)).toEqual({ type: "limit" });
    expect(s.browser.closed).toEqual({ code: 1000, reason: "limit" });
    expect(s.upstream.closed).toEqual({ code: 1000, reason: undefined });
    expect(s.deps.measured).toHaveBeenCalledWith(SESSION.id, 6);
  });

  it("closes on backpressure over 256 KiB", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-buffer" });
    await s.ready();
    s.upstream.bufferedAmount = 300 * 1024;
    s.audio(3200);
    expect(s.browser.closed).toEqual({ code: 1011, reason: "buffer_overflow" });
  });

  it("on stop waits for the answer to a pending commit (≤ 3 s), then closes 1000", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-stop" });
    await s.ready();
    s.text({ type: "commit" });
    s.text({ type: "stop" });
    expect(s.browser.closed).toBeNull();
    s.fromUpstream({ message_type: "committed_transcript", text: "Koniec." });
    expect(s.browser.frames().at(-1)).toEqual({ type: "committed", text: "Koniec." });
    expect(s.browser.closed).toEqual({ code: 1000, reason: "stop" });
    const slow = setup({}, { ...SESSION, memberId: "m-stop2" });
    await slow.ready();
    slow.text({ type: "commit" });
    slow.text({ type: "stop" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(slow.browser.closed).toEqual({ code: 1000, reason: "stop" });
  });

  it("closes the upstream when the browser goes away", async () => {
    const s = setup({}, { ...SESSION, memberId: "m-gone" });
    await s.ready();
    s.browser.readyState = 3;
    s.browser.emit("close", 1001, Buffer.from(""));
    expect(s.upstream.closed).toEqual({ code: 1000, reason: undefined });
    expect(s.lines).toEqual([`live-relay ${SESSION.id} client_closed 0s`]);
  });
});

describe("relay session: upstream failures", () => {
  it("maps handshake statuses and close codes to v1 codes", async () => {
    expect([402, 403, 429, 401, 400, 500, 502].map(statusCode)).toEqual(["quota_exceeded", "access_denied", "rate_limited", "upstream_refused", "upstream_refused", "upstream_unavailable", "upstream_unavailable"]);
    expect(closeCode(1008, "budget_exhausted")).toBe("quota_exceeded");
    expect(closeCode(1008, "reservation_expired")).toBe("quota_exceeded");
    expect(closeCode(1008, "rate_limited")).toBe("rate_limited");
    expect(closeCode(1008, "access_revoked")).toBe("access_denied");
    expect(closeCode(1011, "relay_error")).toBe("upstream_unavailable");
    expect(closeCode(1006, "")).toBe("upstream_unavailable");
    expect(closeCode(1012, "server_restart")).toBe("server_restart");
    expect(closeCode(1000, "max_session_duration")).toBe("limit");
    expect(closeCode(1000, "provider_closed")).toBeNull();

    const refused = setup({}, { ...SESSION, memberId: "m-403" });
    refused.text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    const destroy = vi.fn();
    refused.upstream.emit("unexpected-response", { destroy }, { statusCode: 403 });
    expect(destroy).toHaveBeenCalled();
    expect(refused.browser.frames()).toEqual([{ type: "error", code: "access_denied" }]);
    expect(refused.browser.closed).toEqual({ code: 1011, reason: "upstream_403" });
    expect(refused.upstream.terminated).toBe(true);

    const dropped = setup({}, { ...SESSION, memberId: "m-drop" });
    await dropped.ready();
    dropped.upstream.readyState = 3;
    dropped.upstream.emit("close", 1008, Buffer.from("budget_exhausted"));
    expect(dropped.browser.frames().at(-1)).toEqual({ type: "error", code: "quota_exceeded" });
    expect(dropped.browser.closed?.code).toBe(1011);

    const scribe = setup({}, { ...SESSION, memberId: "m-scribe" });
    await scribe.ready();
    scribe.fromUpstream({ message_type: "transcriber_error", error: "secret provider text" });
    expect(scribe.browser.frames().at(-1)).toEqual({ type: "error", code: "upstream_refused" });
    expect(scribe.lines.join()).not.toContain("secret");
  });

  it("logs only the session id, the reason and the seconds: no ticket, key, audio or text", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const s = setup({}, { ...SESSION, memberId: "m-log" });
    await s.ready();
    s.audio(3200);
    s.fromUpstream({ message_type: "committed_transcript", text: "Tajne słowa klienta." });
    await vi.advanceTimersByTimeAsync(2_000);
    s.browser.readyState = 3;
    s.browser.emit("close", 1000, Buffer.from(""));
    expect(s.lines).toEqual([`live-relay ${SESSION.id} client_closed 2s`]);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
