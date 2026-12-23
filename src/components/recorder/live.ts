import { z } from "zod";
import type { AssistantEvent } from "@/lib/assistant/events";
import type { FallbackReason } from "@/lib/assistant/realtime";
import type { Mint } from "@/lib/live/mint";
import type { LiveProposalView } from "@/lib/live/views";
import { LIVE_PROTOCOL, serverFrame } from "@/relay/protocol";
import type { VoiceParent } from "./queue";

/**
 * 011: the browser side of live voice. A worklet turns the microphone into 16 kHz PCM frames (100 ms); they wait in a
 * buffer of at most 10 s until the transport is ready (FR-005, SC-008), then go out paced below the relay's rate limit.
 * Two transports behind one interface emit the same protocol-v1 events: ElevenLabs directly (path a) or Hydrophone's
 * relay (path b). Partial text reaches React at most once per animation frame; committed segments schedule bounded
 * incremental extractions (FR-010). Any failure before Stop ends the preview; the parallel recording goes on (SR-009).
 */
export type LiveMint = Extract<Mint, { ok: true }>;
export type LiveRefusal = { ok: false; error: string; reason?: string };
export type LiveEvent =
  | { type: "ready" }
  | { type: "partial"; text: string; turn?: number }
  | { type: "committed"; text: string }
  | { type: "limit" }
  | { type: "error"; code: string }
  | { type: "closed" }
  // 015, relay only: the realtime engine's events, audio and switch to cascaded.
  | { type: "assistant"; event: AssistantEvent }
  | { type: "speak"; responseId: string }
  | { type: "spoken"; responseId: string; ms: number }
  | { type: "engine"; reason: FallbackReason; retryText?: string }
  | { type: "audio"; data: ArrayBuffer };
export type PlaybackFrame = { type: "played" | "interrupt"; responseId: string; playedMs: number };
export type Transport = { send(frame: Int16Array): void; commit(): void; close(): void; onEvent(listener: (event: LiveEvent) => void): void; sendJson?(frame: PlaybackFrame): void };
export type LiveStatus = "connecting" | "live" | "lost" | "limit" | "stopped";
export type LiveView = { status: LiveStatus; segments: string[]; partial: string; proposals: LiveProposalView[]; llm: boolean; reason?: string; secondsLeft: number };

export const MAX_PRE_READY = 100;
export const READY_MS = { elevenlabs: 5_000, relay: 10_000 } as const;
export const COMMIT_WAIT_MS = 3_000;
// The server refuses runs under 10 s apart; a little more here, as requests may arrive at different speeds.
export const RUN_GAP_MS = 10_300;
export const MAX_RUNS = 20;
const MAX_LIVE_CHARS = 50_000;
const SAMPLE_RATE = 16_000;

export async function mintLive(parent: VoiceParent | null): Promise<LiveMint | LiveRefusal> {
  try {
    const response = await fetch("/api/voice/live", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parent ? { parentType: parent.type, parentId: parent.id } : {}),
      signal: AbortSignal.timeout(8_000),
    });
    return (await response.json()) as LiveMint | LiveRefusal;
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

/** PCM16 as base64 without a stack-sized spread (3 200 bytes per frame). */
function base64(frame: Int16Array) {
  const bytes = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(text);
}

// ElevenLabs realtime messages (research.md): only these types matter; anything else is ignored (SR-008).
const scribeFrame = z.object({ message_type: z.string().max(100), text: z.string().max(10_000).optional(), turn_probability: z.number().min(0).max(1).optional().catch(undefined) });
const SCRIBE_ERRORS = /^(error|auth_error|quota_exceeded|commit_throttled|unaccepted_terms|rate_limited|queue_overflow|resource_exhausted|input_error|invalid_request|chunk_size_exceeded|insufficient_audio_activity|transcriber_error)$/;

/** Path (a): the ElevenLabs socket opened with the minted token; keyterms only by message, never in the URL. */
export function elevenlabsTransport(url: string, keyterms: string[], Socket: typeof WebSocket = WebSocket): Transport {
  const ws = new Socket(url);
  let listener: (event: LiveEvent) => void = () => {};
  const chunk = (audio: string, commit: boolean) => ws.readyState === 1 && ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: audio, commit, sample_rate: SAMPLE_RATE }));
  ws.onmessage = (event) => {
    let parsed;
    try {
      parsed = typeof event.data === "string" ? scribeFrame.safeParse(JSON.parse(event.data)) : null;
    } catch {
      return;
    }
    if (!parsed?.success) return;
    const { message_type: type, text, turn_probability: turn } = parsed.data;
    if (type === "session_started") {
      if (keyterms.length) ws.send(JSON.stringify({ message_type: "update_keyterms", keyterms }));
      listener({ type: "ready" });
    } else if (type === "partial_transcript" && text !== undefined) listener({ type: "partial", text, ...(turn !== undefined && { turn }) });
    else if (type === "committed_transcript" && text !== undefined) listener({ type: "committed", text });
    else if (type === "session_time_limit_exceeded") listener({ type: "limit" });
    else if (SCRIBE_ERRORS.test(type)) listener({ type: "error", code: type });
  };
  ws.onclose = () => listener({ type: "closed" });
  return {
    send: (frame) => chunk(base64(frame), false),
    commit: () => chunk("", true),
    close: () => ws.close(1000),
    onEvent: (l) => (listener = l),
  };
}

/** Path (b): Hydrophone's relay; the ticket goes only in the first frame, audio as binary PCM. */
export function relayTransport(url: string, ticket: string, Socket: typeof WebSocket = WebSocket): Transport {
  const ws = new Socket(url);
  ws.binaryType = "arraybuffer";
  let listener: (event: LiveEvent) => void = () => {};
  ws.onopen = () => ws.send(JSON.stringify({ type: "auth", v: LIVE_PROTOCOL, ticket }));
  ws.onmessage = (event) => {
    // 015: binary frames down are the realtime model's PCM (24 kHz), between `speak` and `spoken`.
    if (event.data instanceof ArrayBuffer) return listener({ type: "audio", data: event.data });
    if (typeof event.data !== "string") return;
    let parsed;
    try {
      parsed = serverFrame.safeParse(JSON.parse(event.data));
    } catch {
      return;
    }
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.type === "ready") listener({ type: "ready" });
    else if (frame.type === "engine") listener({ type: "engine", reason: frame.reason, ...(frame.retryText && { retryText: frame.retryText }) });
    else listener(frame);
  };
  ws.onclose = () => listener({ type: "closed" });
  const text = (value: unknown) => ws.readyState === 1 && ws.send(JSON.stringify(value));
  return {
    send: (frame) => ws.readyState === 1 && ws.send(frame as Int16Array<ArrayBuffer>),
    sendJson: (frame) => text(frame),
    commit: () => text({ type: "commit" }),
    close: () => {
      text({ type: "stop" });
      ws.close(1000);
    },
    onEvent: (l) => (listener = l),
  };
}

/**
 * The frames between the worklet and the transport: up to 10 s kept in order until `ready`, then sent at most 1.5×
 * real time (one or two frames per new frame), so a backlog drains without passing the relay's rate limit. At 24 kHz
 * (015) at most 1.25× (two frames every fourth), as 48 kB/s × 1.5 would pass the relay's 64 KiB/s.
 */
export function framePump(send: (frame: Int16Array) => void, sampleRate = SAMPLE_RATE) {
  const queue: Int16Array[] = [];
  let ready = false;
  let ticks = 0;
  let sent = 0;
  const every = sampleRate > SAMPLE_RATE ? 4 : 2;
  const drain = () => {
    for (let i = ticks++ % every === every - 1 ? 2 : 1; i > 0 && queue.length; i--) {
      const frame = queue.shift()!;
      send(frame);
      sent += frame.length;
    }
  };
  return {
    push(frame: Int16Array) {
      if (!ready && queue.length >= MAX_PRE_READY) return;
      queue.push(frame);
      if (ready) drain();
    },
    ready() {
      ready = true;
      drain();
    },
    /** Seconds of audio sent, the browser's report for charging (FR-019). */
    seconds: () => sent / sampleRate,
    waiting: () => queue.length,
  };
}

type Handlers = { view(view: LiveView): void; ready(): void; lost(reason: string): void; limit(): void };

/**
 * Starts the live preview on the recorder's audio graph. Returns `stop()` (final commit, ≤ 3 s, then the transport
 * closes) and `close()` (interrupt or discard).
 */
export async function openLive(mint: LiveMint, audio: AudioContext, source: MediaStreamAudioSourceNode, on: Handlers) {
  await audio.audioWorklet.addModule("/audio-worklet.js");
  const node = new AudioWorkletNode(audio, "live-voice", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  source.connect(node);
  // The node writes silence; connected so every browser keeps pulling it.
  node.connect(audio.destination);
  const transport = mint.transport === "elevenlabs" ? elevenlabsTransport(mint.url, mint.keyterms) : relayTransport(mint.url, mint.ticket);
  const pump = framePump((frame) => transport.send(frame));
  node.port.onmessage = (event: MessageEvent<Int16Array>) => pump.push(event.data);

  const view: LiveView = { status: "connecting", segments: [], partial: "", proposals: [], llm: true, secondsLeft: mint.secondsLeft };
  let frame = 0;
  const emit = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      on.view({ ...view, segments: [...view.segments] });
    });
  };
  let committedWaiter: (() => void) | null = null;
  const timers: { ready?: number; run?: number } = {};
  let runs = 0;
  let inFlight = false;
  let lastRun = 0;
  let dirty = false;
  let extracting = true;

  const detach = () => {
    clearTimeout(timers.ready);
    clearTimeout(timers.run);
    extracting = false;
    node.port.onmessage = null;
    source.disconnect(node);
    node.disconnect();
  };
  const report = (end: "fallback" | "discarded") =>
    fetch(`/api/voice/live/${mint.sessionId}/finish`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "", audioSeconds: Math.min(700, pump.seconds()), end }) }).catch(() => undefined);
  const end = (status: "lost" | "limit", reason: string) => {
    if (view.status !== "connecting" && view.status !== "live") return;
    view.status = status;
    view.reason = reason;
    view.partial = "";
    detach();
    transport.close();
    void report("fallback");
    emit();
    if (status === "limit") on.limit();
    else on.lost(reason);
  };

  function schedule() {
    if (!extracting || runs >= MAX_RUNS) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    const wait = lastRun + RUN_GAP_MS - Date.now();
    if (wait > 0) {
      dirty = true;
      timers.run ??= window.setTimeout(() => {
        timers.run = undefined;
        schedule();
      }, wait);
      return;
    }
    dirty = false;
    inFlight = true;
    lastRun = Date.now();
    runs += 1;
    fetch(`/api/voice/live/${mint.sessionId}/extract`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: view.segments.join(" ").slice(0, 20_000) }) })
      .then((response) => response.json())
      .then((answer: { ok: boolean; llm?: boolean; proposals?: LiveProposalView[]; error?: string }) => {
        if (!extracting) return;
        if (answer.ok) {
          view.llm = answer.llm !== false;
          view.proposals = answer.proposals ?? [];
          if (!view.llm) extracting = false;
          emit();
        } else if (answer.error === "live_lost" || answer.error === "finished") extracting = false;
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (dirty) schedule();
      });
  }

  transport.onEvent((event) => {
    if (view.status !== "connecting" && view.status !== "live") return;
    switch (event.type) {
      case "ready":
        clearTimeout(timers.ready);
        view.status = "live";
        pump.ready();
        on.ready();
        emit();
        return;
      case "partial":
        view.partial = event.text;
        emit();
        return;
      case "committed":
        // Far beyond ten minutes of speech: something is wrong with the preview, the recording goes on without it.
        if (view.segments.reduce((n, s) => n + s.length, event.text.length) > MAX_LIVE_CHARS) return end("lost", "too_long");
        if (event.text.trim()) view.segments.push(event.text.trim());
        view.partial = "";
        emit();
        committedWaiter?.();
        if (event.text.trim()) schedule();
        return;
      case "limit":
        return end("limit", "limit");
      case "error":
        return end("lost", event.code);
      case "closed":
        return end("lost", "closed");
    }
  });
  timers.ready = window.setTimeout(() => end("lost", "timeout"), READY_MS[mint.transport]);
  emit();

  return {
    sessionId: mint.sessionId,
    /** Stop: the final commit, at most 3 s for its answer; the transcript and the seconds streamed. */
    async stop(): Promise<{ ok: boolean; text: string; audioSeconds: number }> {
      if (view.status !== "live") {
        if (view.status === "connecting") end("lost", "stopped");
        return { ok: false, text: "", audioSeconds: pump.seconds() };
      }
      const { promise, resolve } = Promise.withResolvers<void>();
      committedWaiter = resolve;
      transport.commit();
      const timeout = window.setTimeout(resolve, COMMIT_WAIT_MS);
      await promise;
      clearTimeout(timeout);
      // Lost while waiting for the final commit: the recording goes through batch.
      if (view.status !== "live") return { ok: false, text: "", audioSeconds: pump.seconds() };
      view.status = "stopped";
      view.partial = "";
      detach();
      transport.close();
      emit();
      return { ok: true, text: view.segments.join(" "), audioSeconds: Math.min(700, pump.seconds()) };
    },
    /** Interrupt or discard: closes everything; `discarded` is charged and recorded as such. */
    close(discarded = false) {
      if (view.status === "connecting" || view.status === "live") {
        view.status = "stopped";
        detach();
        transport.close();
        void report(discarded ? "discarded" : "fallback");
      }
    },
  };
}

export type LiveHandle = Awaited<ReturnType<typeof openLive>>;
