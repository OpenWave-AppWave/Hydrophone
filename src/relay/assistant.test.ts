import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRealtimeCounters } from "@/relay/assistant";
import { type Deps, serve } from "@/relay/session";
import type { Consumed } from "@/relay/ticket";
import type { RelayWeb } from "@/relay/web";

class FakeSocket extends EventEmitter {
  sent: (string | Buffer)[] = [];
  closed: { code?: number; reason?: string } | null = null;
  bufferedAmount = 0;
  readyState = 1;
  send(data: string | Buffer) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  terminate() {
    this.readyState = 3;
  }
  json() {
    return this.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s));
  }
  binary() {
    return this.sent.filter((s): s is Buffer => Buffer.isBuffer(s));
  }
}

const TICKET = "a".repeat(43);
const SESSION: Consumed = { id: "11111111-1111-4111-8111-111111111111", memberId: "member-1", reservedSeconds: 60, language: "pl", purpose: "assistant", conversationId: "22222222-2222-4222-8222-222222222222", engine: "realtime" };
const PENDING = "33333333-3333-4333-8333-333333333333";
const TOOLS = [{ type: "function" as const, name: "list_deals", description: "d", parameters: {} }];

function fakeWeb(overrides: Partial<Record<keyof RelayWeb, unknown>> = {}) {
  const web = {
    start: vi.fn(async () => ({ instructions: "INSTR", locale: "pl" as const, tools: TOOLS })),
    turn: vi.fn(async () => ({ action: "respond" as const, notes: [], events: [] })),
    tool: vi.fn(async () => ({ output: "<tool_data>{}</tool_data>", events: [{ type: "card" as const, card: { kind: "notice" as const, code: "x" } }], readBack: null, toolsExhausted: false })),
    reply: vi.fn(async () => ({ capReached: false, events: [] })),
    heard: vi.fn(async () => ({ voice: true, events: [] })),
    fallback: vi.fn(async () => ({})),
    calls: () => ({ count: 0, ms: 0 }),
    ...overrides,
  };
  return web as unknown as RelayWeb & Record<keyof RelayWeb, ReturnType<typeof vi.fn>>;
}

let members = 0;
function setup(web = fakeWeb()) {
  // A member of its own: serve() allows two sockets per member in this process.
  const session: Consumed = { ...SESSION, memberId: `member-${++members}` };
  const browser = new FakeSocket();
  const scribe = new FakeSocket();
  const model = new FakeSocket();
  scribe.readyState = 0;
  model.readyState = 0;
  const lines: string[] = [];
  const deps: Deps = {
    consume: async (ticket) => (ticket === TICKET ? session : null),
    key: async () => "sk-or-v1-secret",
    allowed: async () => true,
    connect: vi.fn((url: string) => (url.includes("gpt-realtime") ? model : scribe) as never),
    measured: async () => undefined,
    log: (line) => lines.push(line),
    web: () => web,
  };
  serve(browser as never, deps);
  const text = (value: unknown) => browser.emit("message", Buffer.from(JSON.stringify(value)), false);
  const mic = () => browser.emit("message", Buffer.alloc(4800), true);
  const fromScribe = (value: unknown) => scribe.emit("message", Buffer.from(JSON.stringify(value)), false);
  const fromModel = (value: unknown) => model.emit("message", Buffer.from(JSON.stringify(value)), false);
  const modelSent = () => model.json();
  const scribeAudio = () => scribe.json().filter((m) => m.message_type === "input_audio_chunk" && m.audio_base_64).length;
  const appends = () => modelSent().filter((m) => m.type === "input_audio_buffer.append").length;
  const flush = async () => {
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
  };
  /** Auth, both upstreams open, session.updated: `ready` with engine realtime. */
  const ready = async () => {
    text({ type: "auth", v: 1, ticket: TICKET });
    await flush();
    await flush();
    scribe.readyState = 1;
    model.readyState = 1;
    fromScribe({ message_type: "session_started" });
    fromModel({ type: "session.created" });
    fromModel({ type: "session.updated" });
    await flush();
  };
  /** One member turn: the model's VAD commit, Scribe's words, web's turn. */
  const turn = async (words: string) => {
    fromModel({ type: "input_audio_buffer.committed", item_id: "item_u" });
    fromScribe({ message_type: "committed_transcript", text: words });
    await flush();
    await flush();
  };
  const audio = (response: string, bytes = 9600) => fromModel({ type: "response.output_audio.delta", response_id: response, item_id: `item_${response}`, delta: Buffer.alloc(bytes).toString("base64") });
  return { browser, scribe, model, deps, lines, web, text, mic, fromScribe, fromModel, modelSent, scribeAudio, appends, flush, ready, turn, audio };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  resetRealtimeCounters();
});
afterEach(() => vi.useRealTimers());

describe("realtime engine: start (FR-005)", () => {
  it("is ready only when Scribe and the configured model both are; Scribe runs at 24 kHz", async () => {
    const t = setup();
    t.text({ type: "auth", v: 1, ticket: TICKET });
    await t.flush();
    await t.flush();
    t.scribe.readyState = 1;
    t.model.readyState = 1;
    t.fromScribe({ message_type: "session_started" });
    expect(t.browser.json().some((f) => f.type === "ready")).toBe(false);
    t.fromModel({ type: "session.created" });
    const update = t.modelSent().find((m) => m.type === "session.update");
    expect(update.session.instructions).toBe("INSTR");
    expect(update.session.tools).toEqual(TOOLS);
    t.fromModel({ type: "session.updated" });
    expect(t.browser.json().find((f) => f.type === "ready")).toMatchObject({ engine: "realtime" });
    expect((t.deps.connect as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => url).find((u: string) => u.includes("scribe"))).toContain("audio_format=pcm_24000");
  });

  it("falls back on a refused upgrade with the mapped reason, and is ready on Scribe alone", async () => {
    for (const [status, reason] of [
      [402, "quota_exceeded"],
      [403, "access_denied"],
      [429, "rate_limited"],
      [500, "connect_failed"],
    ] as const) {
      resetRealtimeCounters();
      const t = setup();
      t.text({ type: "auth", v: 1, ticket: TICKET });
      await t.flush();
      await t.flush();
      t.model.emit("unexpected-response", { destroy() {} }, { statusCode: status });
      t.scribe.readyState = 1;
      t.fromScribe({ message_type: "session_started" });
      await t.flush();
      const frames = t.browser.json();
      expect(frames.find((f) => f.type === "engine")).toEqual({ type: "engine", engine: "cascaded", reason });
      expect(frames.find((f) => f.type === "ready")).toMatchObject({ engine: "cascaded" });
      expect(t.web.fallback).toHaveBeenCalledWith({ reason, retryText: null });
      expect(t.browser.closed).toBeNull();
    }
  });

  it("falls back on a refused session.update (schema) and after 8 s without readiness", async () => {
    const t = setup();
    t.text({ type: "auth", v: 1, ticket: TICKET });
    await t.flush();
    await t.flush();
    t.model.readyState = 1;
    t.fromModel({ type: "session.created" });
    t.fromModel({ type: "error", error: { code: "unknown_parameter", param: "session.modalities" } });
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("schema_rejected");

    resetRealtimeCounters();
    const slow = setup();
    slow.text({ type: "auth", v: 1, ticket: TICKET });
    await slow.flush();
    await slow.flush();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(slow.browser.json().find((f) => f.type === "engine")?.reason).toBe("connect_failed");
  });

  it("opens the breaker after 3 counted failures and then starts cascaded without connecting", async () => {
    for (let i = 0; i < 3; i++) {
      const t = setup();
      t.text({ type: "auth", v: 1, ticket: TICKET });
      await t.flush();
      await t.flush();
      t.model.emit("unexpected-response", { destroy() {} }, { statusCode: 500 });
    }
    const t = setup();
    t.text({ type: "auth", v: 1, ticket: TICKET });
    await t.flush();
    await t.flush();
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("breaker");
    expect((t.deps.connect as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("gpt-realtime"))).toBe(false);
  });

  it("starts cascaded past 8 realtime conversations (capacity)", async () => {
    for (let i = 0; i < 8; i++) {
      const t = setup();
      t.text({ type: "auth", v: 1, ticket: TICKET });
      await t.flush();
      await t.flush();
    }
    const t = setup();
    t.text({ type: "auth", v: 1, ticket: TICKET });
    await t.flush();
    await t.flush();
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("capacity");
  });
});

describe("realtime engine: turns and half-duplex (FR-008, FR-016)", () => {
  it("commits Scribe on the model's VAD commit, waits for its words, then asks web and creates the response", async () => {
    const t = await (async () => {
      const t = setup();
      await t.ready();
      return t;
    })();
    t.fromModel({ type: "input_audio_buffer.committed", item_id: "u1" });
    expect(t.scribe.json().at(-1)).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 24000 });
    await t.flush();
    expect(t.web.turn).not.toHaveBeenCalled();
    t.fromScribe({ message_type: "committed_transcript", text: "Ile mam szans?" });
    await t.flush();
    await t.flush();
    expect(t.web.turn).toHaveBeenCalledWith({ text: "Ile mam szans?" });
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(1);
  });

  it("asks web with no words after 1.5 s without Scribe", async () => {
    const t = setup();
    await t.ready();
    t.fromModel({ type: "input_audio_buffer.committed", item_id: "u1" });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(t.web.turn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await t.flush();
    expect(t.web.turn).toHaveBeenCalledWith({ text: "" });
  });

  it("inserts the notes as system items and answers acknowledgements without tools", async () => {
    const web = fakeWeb({ turn: vi.fn(async () => ({ action: "confirmed", notes: ["Hydrophone note: saved."], events: [] })) });
    const t = setup(web);
    await t.ready();
    await t.turn("tak");
    const sent = t.modelSent();
    expect(sent.find((m) => m.type === "conversation.item.create")?.item).toEqual({ type: "message", role: "system", content: [{ type: "input_text", text: "Hydrophone note: saved." }] });
    expect(sent.find((m) => m.type === "response.create").response.tools).toEqual([]);
  });

  it("drops mic audio for both upstreams while a response plays, until played (or its duration + 2 s)", async () => {
    const t = setup();
    await t.ready();
    t.mic();
    expect(t.appends()).toBe(1);
    expect(t.scribeAudio()).toBe(1);
    await t.turn("pytanie");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.audio("r1", 48_000);
    t.mic();
    t.mic();
    expect(t.appends()).toBe(1);
    expect(t.scribeAudio()).toBe(1);
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    await t.flush();
    const frames = t.browser.json();
    expect(frames.filter((f) => f.type === "speak")).toEqual([{ type: "speak", responseId: "r1" }]);
    expect(frames.find((f) => f.type === "spoken")).toEqual({ type: "spoken", responseId: "r1", ms: 1000 });
    expect(t.browser.binary().reduce((n, b) => n + b.length, 0)).toBe(48_000);
    expect(t.browser.binary().every((b) => b.length <= 6400)).toBe(true);
    // A forged played for another response changes nothing.
    t.text({ type: "played", responseId: "other", playedMs: 0 });
    t.mic();
    expect(t.appends()).toBe(1);
    t.text({ type: "played", responseId: "r1", playedMs: 1000 });
    t.mic();
    expect(t.appends()).toBe(2);
    expect(t.scribeAudio()).toBe(2);

    // Without played, the mic opens at the audio's duration + 2 s.
    t.fromModel({ type: "response.created", response: { id: "r2" } });
    t.audio("r2", 48_000);
    t.fromModel({ type: "response.done", response: { id: "r2", status: "completed" } });
    await t.flush();
    await vi.advanceTimersByTimeAsync(2_999);
    t.mic();
    expect(t.appends()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    t.mic();
    expect(t.appends()).toBe(3);
  });

  it("ignores the browser's commits while realtime decides the turns", async () => {
    const t = setup();
    await t.ready();
    const before = t.scribe.json().length;
    t.text({ type: "commit" });
    expect(t.scribe.json().length).toBe(before);
  });
});

describe("realtime engine: function calls (FR-012, FR-013, SR-002, SR-003)", () => {
  it("runs a completed response's calls through web, sends the outputs and one response", async () => {
    const t = setup();
    await t.ready();
    await t.turn("ile szans");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", item_id: "f", call_id: "call_1", name: "list_deals", arguments: '{"status":"open"}' });
    expect(t.web.tool).not.toHaveBeenCalled();
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    await t.flush();
    await t.flush();
    expect(t.web.tool).toHaveBeenCalledWith({ callId: "call_1", name: "list_deals", arguments: '{"status":"open"}' });
    expect(t.browser.json().filter((f) => f.type === "assistant").map((f) => f.event.type)).toContain("card");
    const sent = t.modelSent();
    expect(sent.find((m) => m.item?.type === "function_call_output")?.item).toEqual({ type: "function_call_output", call_id: "call_1", output: "<tool_data>{}</tool_data>" });
    expect(sent.filter((m) => m.type === "response.create")).toHaveLength(2);
  });

  it("never runs the calls of a cancelled response (tap interrupt → cancel + truncate)", async () => {
    const t = setup();
    await t.ready();
    await t.turn("dodaj zadanie");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.audio("r1", 48_000);
    t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", item_id: "f", call_id: "call_1", name: "list_deals", arguments: "{}" });
    t.text({ type: "interrupt", responseId: "r1", playedMs: 700 });
    expect(t.modelSent().find((m) => m.type === "response.cancel")).toBeTruthy();
    expect(t.modelSent().find((m) => m.type === "conversation.item.truncate")).toEqual({ type: "conversation.item.truncate", item_id: "item_r1", content_index: 0, audio_end_ms: 700 });
    t.fromModel({ type: "response.done", response: { id: "r1", status: "cancelled" } });
    await t.flush();
    await t.flush();
    expect(t.web.tool).not.toHaveBeenCalled();
    expect(t.modelSent().some((m) => m.item?.type === "function_call_output")).toBe(false);
  });

  it("answers an unknown tool name without web, and skips the response when a newer turn began", async () => {
    const t = setup();
    await t.ready();
    await t.turn("pierwsze");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", item_id: "f", call_id: "call_x", name: "delete_everything", arguments: "{}" });
    t.fromModel({ type: "input_audio_buffer.committed", item_id: "u2" });
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    t.fromScribe({ message_type: "committed_transcript", text: "drugie" });
    await t.flush();
    await t.flush();
    await t.flush();
    expect(t.web.tool).not.toHaveBeenCalled();
    const sent = t.modelSent();
    expect(sent.find((m) => m.item?.type === "function_call_output")?.item.output).toContain("unknown_tool");
    // One response for each turn, none after the stale tool output.
    expect(sent.filter((m) => m.type === "response.create")).toHaveLength(2);
  });

  it("speaks a proposed change's read-back verbatim, then reports it heard only after played", async () => {
    const web = fakeWeb({ tool: vi.fn(async () => ({ output: "o", events: [], readBack: { pendingId: PENDING, text: "Dodam zadanie. Potwierdzasz?" }, toolsExhausted: false })) });
    const t = setup(web);
    await t.ready();
    await t.turn("dodaj");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", item_id: "f", call_id: "c1", name: "list_deals", arguments: "{}" });
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    await t.flush();
    await t.flush();
    const create = t.modelSent().filter((m) => m.type === "response.create").at(-1);
    expect(create.response.tools).toEqual([]);
    expect(create.response.instructions).toContain("INSTR");
    expect(create.response.instructions).toContain("«Dodam zadanie. Potwierdzasz?»");
    t.fromModel({ type: "response.created", response: { id: "r2" } });
    t.audio("r2");
    t.fromModel({ type: "response.output_audio_transcript.done", response_id: "r2", transcript: "Dodam zadanie. Potwierdzasz?" });
    t.fromModel({ type: "response.done", response: { id: "r2", status: "completed" } });
    await t.flush();
    expect(web.heard).not.toHaveBeenCalled();
    // Words of an earlier turn that arrive during the read-back are no answer to it.
    t.fromScribe({ message_type: "committed_transcript", text: "tak" });
    t.text({ type: "played", responseId: "r2", playedMs: 200 });
    await t.flush();
    expect(web.heard).toHaveBeenCalledWith({ pendingId: PENDING, transcript: "Dodam zadanie. Potwierdzasz?" });
    await t.turn("");
    expect(web.turn).toHaveBeenLastCalledWith({ text: "" });
  });
});

describe("realtime engine: fallback mid-conversation (FR-018–FR-020, FR-023)", () => {
  it("an upstream drop switches at once, carrying the unanswered words; nothing else closes", async () => {
    const t = setup();
    await t.ready();
    await t.turn("ile mam szans");
    t.model.readyState = 3;
    t.model.emit("close", 1011, Buffer.from("relay_error"));
    expect(t.browser.json().find((f) => f.type === "engine")).toEqual({ type: "engine", engine: "cascaded", reason: "upstream_closed", retryText: "ile mam szans" });
    expect(t.browser.closed).toBeNull();
    // From now on 014's flow: the browser's commits reach Scribe again, audio flows.
    const before = t.scribe.json().length;
    t.text({ type: "commit" });
    t.mic();
    expect(t.scribe.json().length).toBe(before + 2);
  });

  it("a response that never starts is a stall (5 s); a failed web call is internal_error", async () => {
    const t = setup();
    await t.ready();
    await t.turn("pytanie");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("stalled");

    resetRealtimeCounters();
    const failing = setup(fakeWeb({ turn: vi.fn(async () => Promise.reject(new Error("down"))) }));
    await failing.ready();
    await failing.turn("pytanie");
    expect(failing.browser.json().find((f) => f.type === "engine")?.reason).toBe("internal_error");
  });

  it("a response without usage costs an estimate from its audio; a failed one nothing", async () => {
    const t = setup();
    await t.ready();
    for (let i = 0; i < 10; i++) t.mic(); // 1 s
    await t.turn("pytanie");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.audio("r1", 48_000); // 1 s
    t.fromModel({ type: "response.done", response: { id: "r1", status: "cancelled" } });
    await t.flush();
    t.fromModel({ type: "response.created", response: { id: "r2" } });
    t.fromModel({ type: "response.done", response: { id: "r2", status: "failed" } });
    await t.flush();
    const costs = t.web.reply.mock.calls.map(([r]) => (r as { costUsd: number }).costUsd);
    expect(costs).toEqual([(10 * 32 + 20 * 64) / 1_000_000, 0]);
  });

  it("holds at most 16 calls of a response, asks web for none past its limit, and falls back when turns pile up", async () => {
    const t = setup(fakeWeb({ tool: vi.fn(async () => ({ output: "<tool_data>{}</tool_data>", events: [], readBack: null, toolsExhausted: true })) }));
    await t.ready();
    await t.turn("pytanie");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    for (let i = 0; i < 40; i++) t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", call_id: `c${i}`, name: "list_deals", arguments: "{}" });
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed", usage: {} } });
    await t.flush();
    await t.flush();
    expect(t.web.tool).toHaveBeenCalledTimes(1);
    expect(t.modelSent().filter((m) => m.item?.type === "function_call_output")).toHaveLength(16);

    const stuck = setup(fakeWeb({ turn: vi.fn(() => new Promise(() => {})) }));
    await stuck.ready();
    for (let i = 0; i < 6; i++) stuck.fromModel({ type: "input_audio_buffer.committed", item_id: `i${i}` });
    expect(stuck.browser.json().find((f) => f.type === "engine")?.reason).toBe("stalled");
  });

  it("at the cost cap it switches once the answer has played", async () => {
    const t = setup(fakeWeb({ reply: vi.fn(async () => ({ capReached: true, events: [] })) }));
    await t.ready();
    await t.turn("pytanie");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.audio("r1");
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed", usage: { output_tokens: 100 } } });
    await t.flush();
    await t.flush();
    expect(t.browser.json().some((f) => f.type === "engine")).toBe(false);
    t.text({ type: "played", responseId: "r1", playedMs: 200 });
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("cost_cap");
  });

  it("past the cost cap no further response starts: a held call's follow-up goes to cascaded with the words", async () => {
    const t = setup(fakeWeb({ reply: vi.fn(async () => ({ capReached: true, events: [] })) }));
    await t.ready();
    await t.turn("ile mam szans");
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    t.audio("r1");
    t.fromModel({ type: "response.function_call_arguments.done", response_id: "r1", item_id: "f", call_id: "c1", name: "list_deals", arguments: "{}" });
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    await t.flush();
    await t.flush();
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(1);
    expect(t.browser.json().find((f) => f.type === "engine")).toEqual({ type: "engine", engine: "cascaded", reason: "cost_cap", retryText: "ile mam szans" });
  });

  it("one response at a time: a turn during a response waits for its end, nothing stalls", async () => {
    const t = setup();
    await t.ready();
    await t.turn("dodaj notatkę do Jana");
    await t.turn("o spotkaniu");
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(1);
    t.fromModel({ type: "response.created", response: { id: "r1" } });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(t.browser.json().some((f) => f.type === "engine")).toBe(false);
    t.fromModel({ type: "response.done", response: { id: "r1", status: "completed" } });
    await t.flush();
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(2);
  });

  it("a held create still goes out when the finished response is unknown (evicted from the table)", async () => {
    const t = setup();
    await t.ready();
    await t.turn("pierwsze");
    await t.turn("drugie");
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(1);
    t.fromModel({ type: "response.done", response: { id: "evicted", status: "completed" } });
    await t.flush();
    expect(t.modelSent().filter((m) => m.type === "response.create")).toHaveLength(2);
  });

  it("an upstream that stops draining falls back and closes (backpressure)", async () => {
    const t = setup();
    await t.ready();
    t.model.bufferedAmount = 300_000;
    t.mic();
    expect(t.browser.json().find((f) => f.type === "engine")?.reason).toBe("stalled");
    expect(t.model.closed?.code).toBe(1000);
  });

  it("closes both upstreams with the browser socket; the log line has no content", async () => {
    const t = setup();
    await t.ready();
    await t.turn("tajne słowa");
    t.browser.readyState = 3;
    t.browser.emit("close", 1000, Buffer.from(""));
    expect(t.model.closed?.code).toBe(1000);
    expect(t.scribe.closed?.code).toBe(1000);
    const line = t.lines.at(-1)!;
    expect(line).toMatch(/^live-relay 11111111-1111-4111-8111-111111111111 client_closed \d+s rt=0 calls=0 cost=0\.0000 fb=- web=0\/0ms$/);
    expect(t.lines.join("\n")).not.toContain("tajne");
  });
});
