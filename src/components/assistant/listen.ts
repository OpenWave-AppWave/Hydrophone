import { loadWorklet } from "@/components/assistant/playback";
import { elevenlabsTransport, framePump, type LiveEvent, type LiveMint, type PlaybackFrame, READY_MS, relayTransport, type Transport } from "@/components/recorder/live";

/**
 * 014 (FR-005, FR-006, FR-008): the assistant's listening on 011's transports. The capture worklet's frames go through
 * a gate: while the assistant speaks (and 250 ms after) every frame is replaced by zeros, and the transcript events of
 * speech that began before the gate reopened are dropped. The end of a turn is decided here from the partials' turn
 * probability, the microphone level and the provider's VAD commits.
 */
export const TURN_HIGH = 0.8;
export const TURN_LOW = 0.3;
export const QUIET_MS = 600;
export const HOLD_MS = 1_200;
export const COMMIT_WAIT_MS = 1_000;
export const SILENCE_MS = 20_000;
// RMS below this counts as quiet (normal speech sits around 0.05–0.3).
export const QUIET_LEVEL = 0.02;

type Timers = { set(fn: () => void, ms: number): number; clear(id: number): void; now(): number };
const browserTimers: Timers = { set: (fn, ms) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id), now: () => Date.now() };

/**
 * The end-of-turn rules without audio or sockets (unit-tested): partials and commits in, `turn(text)` out.
 * (a) partial text, turn ≥ 0.8 and quiet for 600 ms → a manual commit, then ≤ 1 s for its `committed`;
 * (b) a VAD commit after a partial with turn < 0.3 → wait ≤ 1.2 s for more speech;
 * (c) otherwise the commit ends the turn. Events of speech that began while the gate was closed are dropped.
 */
export function turnTracker(on: { commit(): void; turn(text: string): void; partial(text: string): void }, timers: Timers = browserTimers) {
  let segments: string[] = [];
  let partial = "";
  let turn: number | undefined;
  let closed = false;
  let epoch = 0;
  // The epoch the current speech began in; -1 while nothing is being said.
  let speechEpoch = -1;
  let quietSince: number | null = null;
  let hold = 0;
  let commitWait = 0;
  let committing = false;

  const send = () => {
    timers.clear(hold);
    timers.clear(commitWait);
    hold = commitWait = 0;
    committing = false;
    const text = segments.join(" ").trim();
    segments = [];
    partial = "";
    turn = undefined;
    speechEpoch = -1;
    if (text) on.turn(text);
  };
  const stale = () => closed || (speechEpoch !== -1 && speechEpoch !== epoch);

  return {
    /** Closed while the assistant speaks; reopening starts a new epoch. */
    gate(close: boolean) {
      if (close === closed) return;
      closed = close;
      if (!close) epoch += 1;
      // Whatever was heard so far belongs to the old epoch.
      segments = [];
      partial = "";
      turn = undefined;
      speechEpoch = -1;
      timers.clear(hold);
      hold = 0;
    },
    get closed() {
      return closed;
    },
    event(event: LiveEvent) {
      if (event.type === "partial") {
        if (closed) return;
        if (event.text.trim() && speechEpoch === -1) speechEpoch = epoch;
        if (stale()) return;
        partial = event.text;
        turn = event.turn;
        if (hold && event.text.trim()) {
          timers.clear(hold);
          hold = 0;
        }
        on.partial(partial);
      } else if (event.type === "committed") {
        // A commit counts only for speech whose partials began in this epoch with the gate open (FR-006).
        if (closed || speechEpoch !== epoch) {
          if (!closed) speechEpoch = -1;
          return;
        }
        // A manual commit answered empty still ends with the words heard so far.
        const text = event.text.trim() || (committing ? partial.trim() : "");
        if (text) segments.push(text);
        partial = "";
        speechEpoch = -1;
        if (committing) return send();
        if (!segments.length) return;
        // (b) the speaker seemed mid-sentence: wait for more.
        if (turn !== undefined && turn < TURN_LOW) {
          timers.clear(hold);
          hold = timers.set(send, HOLD_MS);
          return;
        }
        send();
      }
    },
    /** The microphone level, once per frame: rule (a). */
    level(value: number) {
      const now = timers.now();
      if (value >= QUIET_LEVEL) {
        quietSince = null;
        return;
      }
      quietSince ??= now;
      if (!closed && !committing && partial.trim() && turn !== undefined && turn >= TURN_HIGH && now - quietSince >= QUIET_MS) {
        committing = true;
        on.commit();
        commitWait = timers.set(send, COMMIT_WAIT_MS);
      }
    },
    reset: send,
  };
}

export type Listening = Awaited<ReturnType<typeof openListening>>;
export type RealtimeEvent = Extract<LiveEvent, { type: "assistant" | "speak" | "spoken" | "engine" | "audio" }>;
type Handlers = { ready(): void; partial(text: string): void; turn(text: string): void; lost(reason: string): void; limit(): void; level(value: number): void; realtime?(event: RealtimeEvent): void };

/**
 * Opens the transport on the conversation's context and microphone; frames flow through the gate. 015: a 24 kHz relay
 * mint is a realtime session: the relay decides the turns (each Scribe commit is the member's words, no manual commits)
 * until its `engine` frame switches to 014's rules.
 */
export async function openListening(mint: LiveMint, audio: AudioContext, stream: MediaStream, on: Handlers) {
  await loadWorklet(audio);
  const sampleRate = mint.transport === "relay" && mint.sampleRate === 24_000 ? 24_000 : 16_000;
  let realtime = sampleRate === 24_000;
  const source = audio.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(audio, "live-voice", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { targetRate: sampleRate } });
  const analyser = audio.createAnalyser();
  analyser.fftSize = 512;
  source.connect(node);
  source.connect(analyser);
  // The capture node writes silence; connected so every browser keeps pulling it.
  node.connect(audio.destination);
  const transport: Transport = mint.transport === "elevenlabs" ? elevenlabsTransport(mint.url, mint.keyterms) : relayTransport(mint.url, mint.ticket);
  const pump = framePump((frame) => transport.send(frame), sampleRate);
  const tracker = turnTracker({ commit: () => transport.commit(), turn: on.turn, partial: on.partial });
  node.port.onmessage = (event: MessageEvent<Int16Array>) => pump.push(tracker.closed ? new Int16Array(event.data.length) : event.data);

  let status: "connecting" | "live" | "closed" = "connecting";
  const samples = new Uint8Array(analyser.fftSize);
  let frame = 0;
  const draw = () => {
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const value of samples) sum += ((value - 128) / 128) ** 2;
    const rms = Math.sqrt(sum / samples.length);
    if (!realtime) tracker.level(rms);
    if (!tracker.closed) on.level(Math.min(1, rms * 4));
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);

  const close = () => {
    if (status === "closed") return;
    status = "closed";
    window.clearTimeout(readyTimer);
    cancelAnimationFrame(frame);
    node.port.onmessage = null;
    source.disconnect();
    node.disconnect();
    transport.close();
  };
  const lose = (reason: string, limit = false) => {
    if (status === "closed") return;
    close();
    if (limit) on.limit();
    else on.lost(reason);
  };
  transport.onEvent((event) => {
    if (status === "closed") return;
    if (event.type === "ready") {
      window.clearTimeout(readyTimer);
      status = "live";
      pump.ready();
      on.ready();
    } else if ((event.type === "partial" || event.type === "committed") && realtime) {
      if (tracker.closed || !event.text.trim()) return;
      if (event.type === "partial") on.partial(event.text);
      else on.turn(event.text.trim());
    } else if (event.type === "partial" || event.type === "committed") tracker.event(event);
    else if (event.type === "engine") {
      realtime = false;
      on.realtime?.(event);
    } else if (event.type === "assistant" || event.type === "speak" || event.type === "spoken" || event.type === "audio") on.realtime?.(event);
    else if (event.type === "limit") lose("limit", true);
    else if (event.type === "error") lose(event.code);
    else if (event.type === "closed") lose("closed");
  });
  const readyTimer = window.setTimeout(() => lose("timeout"), READY_MS[mint.transport]);

  return {
    gate: (closed: boolean) => tracker.gate(closed),
    seconds: () => pump.seconds(),
    /** 015: `played` or `interrupt` for a realtime response. */
    report: (frame: PlaybackFrame) => transport.sendJson?.(frame),
    close,
    get live() {
      return status === "live";
    },
  };
}
