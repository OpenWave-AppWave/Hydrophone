import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { realtimeUrl } from "@/lib/ai/providers";
import { countConnect, type RealtimeEngine, realtimeEngine } from "@/relay/assistant";
import { clientFrame, LIMITS, type RelayError, type ServerFrame } from "@/relay/protocol";
import type { Consumed } from "@/relay/ticket";
import type { RelayWeb } from "@/relay/web";

/**
 * 011: one browser connection of the relay (FR-025, SR-010–SR-014): await_auth → connecting_upstream → live → closing.
 * The ticket arrives as the first frame; then exactly one upstream OpenRouter Realtime socket opens with the server's
 * key and fixed parameters. PCM goes up as `input_audio_chunk`, transcripts come down as protocol v1 events. Every
 * limit ends the session with a code; the log line carries the session id, the reason and the seconds, nothing else.
 */
export type Socket = {
  on(event: "message", listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown;
  on(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  readonly bufferedAmount: number;
  readonly readyState: number;
};
export type Upstream = Socket & {
  on(event: "open", listener: () => void): unknown;
  on(event: "unexpected-response", listener: (request: { destroy(): void }, response: IncomingMessage) => void): unknown;
};

export type Deps = {
  consume(ticket: string): Promise<Consumed | null>;
  key(): Promise<string | null>;
  allowed(key: string): Promise<boolean>;
  connect(url: string, key: string): Upstream;
  measured(id: string, seconds: number): Promise<void>;
  log(line: string): void;
  /** 015: the signed client of web's internal route for a realtime conversation. */
  web?(conversationId: string, memberId: string): RelayWeb;
};

export const UPSTREAM_MODEL = "elevenlabs/scribe-v3-live";
const OPEN = 1;
// Scribe's error frames (research.md); OpenRouter adds a plain `error`.
const SCRIBE_ERRORS = new Set([
  "error",
  "auth_error",
  "quota_exceeded",
  "commit_throttled",
  "unaccepted_terms",
  "rate_limited",
  "queue_overflow",
  "resource_exhausted",
  "input_error",
  "invalid_request",
  "chunk_size_exceeded",
  "insufficient_audio_activity",
  "transcriber_error",
]);
const upstreamFrame = z.object({ message_type: z.string().max(100), text: z.string().optional(), turn_probability: z.unknown().optional() });

/**
 * The upstream URL: the fixed host from resolveBases and fixed parameters; nothing from the browser (SR-013). Only
 * ElevenLabs' own endpoint, no fallback to another provider: the one the ZDR check confirmed (SR-015; the JSON
 * `provider` parameter was accepted live on 2026-12-18, research.md).
 */
export const UPSTREAM_PROVIDER = JSON.stringify({ only: ["elevenlabs"], allow_fallbacks: false });
export const upstreamUrl = (language: "pl" | "en", sampleRate: 16000 | 24000 = 16000) =>
  `${realtimeUrl("openrouter")}?${new URLSearchParams({ model: UPSTREAM_MODEL, audio_format: `pcm_${sampleRate}`, language_code: language, commit_strategy: "vad", provider: UPSTREAM_PROVIDER })}`;

/** HTTP refusals of the upstream handshake as v1 codes. */
export function statusCode(status: number): RelayError {
  if (status === 402) return "quota_exceeded";
  if (status === 403) return "access_denied";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 401) return "upstream_refused";
  return "upstream_unavailable";
}

/** Upstream close codes as v1 codes; `limit` for the session cap, null for a normal end. */
export function closeCode(code: number, reason: string): RelayError | "limit" | null {
  if (reason === "max_session_duration") return "limit";
  if (code === 1008) return reason === "budget_exhausted" || reason === "reservation_expired" ? "quota_exceeded" : reason === "rate_limited" ? "rate_limited" : reason === "access_revoked" ? "access_denied" : "upstream_refused";
  if (code === 1012) return "server_restart";
  if (code === 1000) return null;
  return "upstream_unavailable";
}

// Two authenticated sockets per member, in this process (SR-012).
const perMember = new Map<string, number>();

export function serve(socket: Socket, deps: Deps, hooks: { authenticated(): void } = { authenticated() {} }) {
  let state: "auth" | "connecting" | "live" | "closing" | "closed" = "auth";
  let session: Consumed | null = null;
  let upstream: Upstream | null = null;
  let readyAt = 0;
  let commitPending = false;
  let commits = 0;
  // 015: a realtime conversation's second upstream; its audio is 24 kHz (also after a fallback).
  let engine: RealtimeEngine | null = null;
  let sampleRate: 16000 | 24000 = 16000;
  // Bytes passed on: what is paid for is audio, which may arrive faster than it was spoken.
  let streamed = 0;
  const streamedSeconds = () => streamed / (sampleRate * 2);
  const timers: Record<"auth" | "idle" | "cap" | "stop", NodeJS.Timeout | undefined> = { auth: undefined, idle: undefined, cap: undefined, stop: undefined };
  // Token buckets over two seconds (SR-012), full at the start.
  const bucket = { bytes: LIMITS.bytesPerSecond * LIMITS.windowSeconds, frames: LIMITS.framesPerSecond * LIMITS.windowSeconds, at: Date.now() };

  const send = (frame: ServerFrame) => {
    if (socket.readyState === OPEN) socket.send(JSON.stringify(frame));
  };
  const overflow = () => socket.bufferedAmount > LIMITS.maxBuffered || (upstream?.bufferedAmount ?? 0) > LIMITS.maxBuffered;

  function finish(code: number, reason: string, error?: RelayError | "limit") {
    if (state === "closed") return;
    state = "closed";
    for (const t of Object.values(timers)) clearTimeout(t);
    engine?.close();
    if (error === "limit") send({ type: "limit" });
    else if (error) send({ type: "error", code: error });
    if (upstream) {
      if (upstream.readyState === OPEN) upstream.close(1000);
      else upstream.terminate();
    }
    if (socket.readyState === OPEN) socket.close(code, reason);
    const seconds = readyAt ? Math.ceil(Math.max((Date.now() - readyAt) / 1000, streamedSeconds())) : 0;
    if (session) {
      perMember.set(session.memberId, (perMember.get(session.memberId) ?? 1) - 1);
      if (!perMember.get(session.memberId)) perMember.delete(session.memberId);
      const id = session.id;
      deps.measured(id, Math.min(session.reservedSeconds, seconds)).catch(() => deps.log(`live-relay ${id} measure_failed`));
    }
    deps.log(`live-relay ${session?.id ?? "-"} ${reason} ${Math.min(session?.reservedSeconds ?? 0, seconds)}s${engine ? ` ${engine.summary()}` : ""}`);
  }

  const idle = () => {
    clearTimeout(timers.idle);
    timers.idle = setTimeout(() => finish(1008, "idle", "idle"), LIMITS.idleMs);
  };
  timers.auth = setTimeout(() => finish(1008, "auth_timeout", "auth_failed"), LIMITS.authMs);
  idle();

  /** Both upstreams ready (or Scribe alone for 011/014 and after a realtime fallback): audio may flow. */
  function ready(live: Consumed, mode?: "realtime" | "cascaded") {
    if (state !== "connecting") return;
    state = "live";
    readyAt = Date.now();
    send({ type: "ready", sessionId: live.id, maxSeconds: live.reservedSeconds, ...(mode && { engine: mode }) });
    timers.cap = setTimeout(() => finish(1000, "limit", "limit"), live.reservedSeconds * 1000);
  }

  function openUpstream(key: string, live: Consumed) {
    countConnect();
    const up = deps.connect(upstreamUrl(live.language, sampleRate), key);
    upstream = up;
    up.on("unexpected-response", (request, response) => {
      // The body is never read or logged (SR-014).
      request.destroy();
      finish(1011, `upstream_${response.statusCode ?? 0}`, statusCode(response.statusCode ?? 0));
    });
    up.on("error", () => finish(1011, "upstream_error", "upstream_unavailable"));
    up.on("close", (code, why) => {
      if (state === "closed") return;
      const mapped = closeCode(code, why.toString().slice(0, 64));
      if (state === "closing" && mapped !== "limit") return finish(1000, "stop");
      if (mapped === "limit") return finish(1000, "limit", "limit");
      finish(mapped === "server_restart" ? 1012 : 1011, `upstream_close_${code}`, mapped ?? "upstream_unavailable");
    });
    up.on("message", (data, isBinary) => {
      if (state === "closed" || isBinary) return;
      idle();
      let parsed;
      try {
        parsed = upstreamFrame.safeParse(JSON.parse(data.toString()));
      } catch {
        return;
      }
      if (!parsed.success) return;
      const { message_type: type, text, turn_probability: turn } = parsed.data;
      if (type === "session_started" && state === "connecting") {
        if (engine) engine.scribeReady();
        else ready(live);
      } else if ((type === "partial_transcript" || type === "committed_transcript") && text !== undefined) {
        // Longer than any real segment: dropped rather than forwarded (SR-014).
        if (text.length > LIMITS.maxTranscript) return;
        if (type === "committed_transcript") send({ type: "committed", text });
        // 014: Scribe's end-of-turn estimate, forwarded only as a number in [0, 1] (SR-014).
        else send({ type: "partial", text, ...(typeof turn === "number" && turn >= 0 && turn <= 1 && { turn }) });
        if (type === "committed_transcript") {
          commitPending = false;
          engine?.committed(text);
          if (state === "closing") finish(1000, "stop");
        }
        if (overflow()) finish(1011, "buffer_overflow");
      } else if (type === "session_time_limit_exceeded") finish(1000, "limit", "limit");
      // 015: the relay's own manual commit found nothing to transcribe: the turn has no words (the model heard it).
      else if (engine?.active && (type === "commit_throttled" || type === "insufficient_audio_activity")) engine.committed("");
      else if (SCRIBE_ERRORS.has(type)) {
        // During the final commit an error only ends the session; otherwise the preview falls back.
        if (state === "closing") finish(1000, "stop");
        else finish(1011, `upstream_${type}`, "upstream_refused");
      }
    });
  }

  async function authenticate(ticket: string) {
    clearTimeout(timers.auth);
    state = "connecting";
    const live = await deps.consume(ticket);
    if (state !== "connecting") return;
    if (!live) return finish(1008, "auth_failed", "auth_failed");
    if ((perMember.get(live.memberId) ?? 0) >= LIMITS.perMember) return finish(1013, "member_limit", "rate_limited");
    session = live;
    perMember.set(live.memberId, (perMember.get(live.memberId) ?? 0) + 1);
    hooks.authenticated();
    const key = await deps.key();
    if (state !== "connecting") return;
    if (!key) return finish(1011, "no_key", "upstream_unavailable");
    if (!(await deps.allowed(key))) return finish(1011, "not_allowed", "access_denied");
    if (state !== "connecting") return;
    if (live.engine === "realtime" && live.conversationId && deps.web) {
      sampleRate = 24000;
      const web = deps.web;
      engine = realtimeEngine({ id: live.id, memberId: live.memberId, conversationId: live.conversationId }, key, { connect: deps.connect, web, log: deps.log }, {
        send,
        sendAudio: (bytes) => {
          if (socket.readyState === OPEN) socket.send(bytes);
        },
        buffered: () => socket.bufferedAmount,
        scribeCommit: () => upstream?.readyState === OPEN && upstream.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: sampleRate })),
        ready: (mode) => ready(live, mode),
      });
    }
    openUpstream(key, live);
  }

  /** Every message, text ones too: each is read and checked in the one process all members share. */
  function withinRate(bytes: number) {
    const now = Date.now();
    const elapsed = (now - bucket.at) / 1000;
    bucket.at = now;
    bucket.bytes = Math.min(LIMITS.bytesPerSecond * LIMITS.windowSeconds, bucket.bytes + elapsed * LIMITS.bytesPerSecond) - bytes;
    bucket.frames = Math.min(LIMITS.framesPerSecond * LIMITS.windowSeconds, bucket.frames + elapsed * LIMITS.framesPerSecond) - 1;
    return bucket.bytes >= 0 && bucket.frames >= 0;
  }

  function audio(frame: Buffer) {
    if (frame.length < 2 || frame.length > LIMITS.maxAudioBytes || frame.length % 2) return finish(1008, "bad_frame", "bad_frame");
    // 015 (FR-016): while the assistant speaks, the member's audio reaches neither model.
    if (engine && !engine.audio(frame)) return;
    streamed += frame.length;
    if (streamedSeconds() > session!.reservedSeconds + LIMITS.backlogSeconds) return finish(1000, "limit", "limit");
    upstream!.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: frame.toString("base64"), commit: false, sample_rate: sampleRate }));
    if (overflow()) finish(1011, "buffer_overflow");
  }

  socket.on("message", (data, isBinary) => {
    if (state === "closed") return;
    idle();
    const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    // The first frame decides by itself: anything but a ticket closes the socket.
    if (state !== "auth" && !withinRate(bytes.length)) return finish(1008, "rate_exceeded", "rate_exceeded");
    if (isBinary) {
      // Audio only once the upstream is ready; anything binary before is a protocol fault.
      if (state !== "live") return finish(1008, state === "auth" ? "auth_failed" : "bad_frame", state === "auth" ? "auth_failed" : "bad_frame");
      return audio(bytes);
    }
    let frame;
    try {
      frame = bytes.length <= LIMITS.maxText ? clientFrame.safeParse(JSON.parse(bytes.toString("utf8"))) : null;
    } catch {
      frame = null;
    }
    if (state === "auth") {
      if (!frame?.success || frame.data.type !== "auth") return finish(1008, "auth_failed", "auth_failed");
      void authenticate(frame.data.ticket).catch(() => finish(1011, "relay_error", "upstream_unavailable"));
      return;
    }
    if (!frame?.success || frame.data.type === "auth") return finish(1008, "bad_frame", "bad_frame");
    // 015: playback reports for the realtime engine; checked against the responses it announced (SR-007).
    if (frame.data.type === "played" || frame.data.type === "interrupt") {
      if (frame.data.type === "played") engine?.played(frame.data.responseId);
      else engine?.interrupt(frame.data.responseId, frame.data.playedMs);
      return;
    }
    if (frame.data.type === "stop") {
      if (state !== "live" || !commitPending) return finish(1000, "stop");
      state = "closing";
      timers.stop = setTimeout(() => finish(1000, "stop"), 3_000);
      return;
    }
    // The realtime engine commits Scribe itself, on the model's VAD (FR-008); the browser's commits wait for a fallback.
    if (state === "live" && !engine?.active) {
      // A note commits once, on Stop (a few more tolerated); a conversation once per turn (SR-012, SR-014).
      if (++commits > LIMITS.commits[session!.purpose]) return finish(1008, "rate_exceeded", "rate_exceeded");
      commitPending = true;
      upstream!.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: sampleRate }));
    }
  });
  socket.on("close", () => finish(1000, "client_closed"));
  socket.on("error", () => finish(1011, "client_error"));

  return { restart: () => finish(1012, "server_restart", "server_restart") };
}
