import { ACK_RULE, COUNTED_REASONS, type FallbackReason, GOODBYE_RULE, READ_BACK_RULE, type RealtimeTool, responseInstructions } from "@/lib/assistant/realtime";
import type { AssistantEvent } from "@/lib/assistant/events";
import { LIMITS, type ServerFrame } from "@/relay/protocol";
import { type Call, estimateUsage, priceUsage, type Response, ResponseTable, realtimeUpstreamUrl, sessionUpdate, truncateEvent, type UpstreamEvent, upstreamEvent } from "@/relay/realtime";
import type { Upstream } from "@/relay/session";
import type { RelayWeb } from "@/relay/web";

/**
 * 015 (FR-005–FR-020, FR-022–FR-024, SR-002, SR-003, SR-005–SR-008): the realtime engine of one assistant relay session.
 * `serve()` (session.ts) keeps the browser socket, the Scribe upstream, the limits and the charge; this adds the
 * GPT-Realtime upstream next to Scribe:
 * - ready only when both are (or when this fell back);
 * - mic frames go to both, except while a response plays (half-duplex);
 * - each realtime VAD commit commits Scribe, waits ≤ 1.5 s for its words and asks web what the turn is;
 * - the model's audio goes down as binary frames between `speak` and `spoken`;
 * - function calls run through web only after their response completed (cancelled ones are dropped);
 * - any failure switches the session to 014's cascaded flow (`engine` frame) without closing anything else.
 * Logs carry ids, reasons, counts and cost only.
 */
export const SCRIBE_WAIT_MS = 1_500;
export const READY_MS = 8_000;
export const SESSION_UPDATED_MS = 5_000;
export const CREATED_MS = 5_000;
export const DONE_MS = 60_000;
export const PLAYED_SLACK_MS = 2_000;
const BREAKER_WINDOW_MS = 15 * 60_000;
// Test hook (compose.dev.yaml only): e2e trips the breaker on purpose and must not leave it open for half an hour.
const BREAKER_OPEN_MS = Number(process.env.REALTIME_BREAKER_OPEN_MS) || 30 * 60_000;
const BREAKER_FAILURES = 3;
const MALFORMED_LIMIT = 3;
// 24 kHz PCM16 mono.
const BYTES_PER_MS = 48;
const OPEN = 1;
// Option errors that leave `session.update` unapplied; ignored options that would change turn taking or tools.
const SCHEMA_ERRORS = /^(unsupported_option|unknown_parameter|unpriced_option|client_frame_rejected|invalid_request_error)$/;
const VITAL_OPTIONS = /turn_detection|create_response|interrupt_response|tools/;

/** In this process (one relay): the breaker and the capacity counters (FR-019, FR-024). */
const breaker = { failures: [] as number[], openUntil: 0 };
const capacity = { open: 0, connects: [] as number[] };
export const realtimeCounters = () => ({ open: capacity.open, connects: capacity.connects.length, breakerOpen: breaker.openUntil > Date.now() });
/** Tests only. */
export function resetRealtimeCounters() {
  breaker.failures = [];
  breaker.openUntil = 0;
  capacity.open = 0;
  capacity.connects = [];
}
/** Scribe connects count toward the budget too (one OpenRouter key). */
export function countConnect(now = Date.now()) {
  capacity.connects = capacity.connects.filter((t) => now - t < 60_000);
  capacity.connects.push(now);
}

export type RealtimeDeps = { connect(url: string, key: string): Upstream; web(conversationId: string, memberId: string): RelayWeb; log(line: string): void };
export type RealtimeHost = {
  send(frame: ServerFrame): void;
  sendAudio(bytes: Buffer): void;
  buffered(): number;
  /** A manual commit on the Scribe upstream. */
  scribeCommit(): void;
  /** Both upstreams are ready, or the engine fell back (Scribe alone is then enough). */
  ready(engine: "realtime" | "cascaded"): void;
};
// `words`: the member's words of the turn the response answers (retried in cascaded when it never got an answer).
type Meta = Pick<Response, "readBack" | "turn" | "words" | "kind">;
type Queued = { audio: Buffer; response: string } | { frame: ServerFrame };

export function realtimeEngine(session: { id: string; memberId: string; conversationId: string }, key: string, deps: RealtimeDeps, host: RealtimeHost) {
  const web = deps.web(session.conversationId, session.memberId);
  let active = true;
  let up: Upstream | null = null;
  let configured = false;
  let scribeReady = false;
  let announced = false;
  let instructions = "";
  let locale: "pl" | "en" = "pl";
  const tools = new Map<string, RealtimeTool>();
  let fellBack: FallbackReason | null = null;
  let counted = false;
  const table = new ResponseTable();
  const creates: Meta[] = [];
  let turn = 0;
  let turnText: string[] = [];
  // Resolves the current turn's wait for Scribe's words (FR-008).
  let scribeWaiter: (() => void) | null = null;
  let unanswered: { turn: number; text: string } | null = null;
  let speaking: string | null = null;
  // A response.create sent and its response not done yet; the create that waits for it.
  let responding = false;
  let waiting: { meta: Meta; options: Record<string, unknown> } | null = null;
  let costCap = false;
  let failedInRow = 0;
  let malformed = 0;
  let responses = 0;
  let calls = 0;
  let cost = 0;
  // The member's audio passed to the model, in bytes, and their turns web has not answered yet.
  let heard = 0;
  let turnsWaiting = 0;
  let queue: Queued[] = [];
  let queued = 0;
  let work: Promise<unknown> = Promise.resolve();
  const timers: Record<"ready" | "updated" | "created" | "speaking" | "pump", NodeJS.Timeout | undefined> = { ready: undefined, updated: undefined, created: undefined, speaking: undefined, pump: undefined };
  const doneTimers = new Map<string, NodeJS.Timeout>();

  const upSend = (event: unknown) => {
    if (up?.readyState !== OPEN) return;
    // SR-008: an upstream that stopped draining must not grow the relay's memory (as 011's overflow check for Scribe).
    if (up.bufferedAmount > LIMITS.maxBuffered) return fallback("stalled");
    up.send(JSON.stringify(event));
  };
  const forward = (events: AssistantEvent[]) => events.forEach((event) => host.send({ type: "assistant", event }));
  /** Web calls one at a time, in order; a failure is `internal_error`. */
  const serial = (task: () => Promise<void>) => {
    work = work.then(() => (active ? task() : undefined)).catch(() => fallback("internal_error"));
  };

  function pump() {
    clearTimeout(timers.pump);
    timers.pump = undefined;
    // Half the browser socket's cap, so the 011 overflow check never trips on audio going down.
    while (queue.length && host.buffered() < LIMITS.maxBuffered / 2) {
      const item = queue.shift()!;
      if ("audio" in item) {
        queued -= item.audio.length;
        host.sendAudio(item.audio);
      } else host.send(item.frame);
    }
    if (queue.length) timers.pump = setTimeout(pump, 20);
  }
  const enqueue = (item: Queued) => {
    queue.push(item);
    if ("audio" in item) queued += item.audio.length;
    if (!timers.pump) pump();
  };
  const dropAudio = (response?: string) => {
    queue = queue.filter((item) => !("audio" in item) || (response !== undefined && item.response !== response));
    queued = queue.reduce((sum, item) => sum + ("audio" in item ? item.audio.length : 0), 0);
  };

  function endSpeaking(id: string) {
    if (speaking !== id) return;
    speaking = null;
    clearTimeout(timers.speaking);
    if (costCap) fallback("cost_cap");
  }

  /** FR-018: the realtime upstream closes; Scribe, the browser socket and the conversation carry on as cascaded. */
  function fallback(reason: FallbackReason, count = COUNTED_REASONS.has(reason)) {
    if (!active) return;
    // A turn still waiting for Scribe has no answer yet: its words so far are retried in cascaded.
    const waiting = scribeWaiter ? turnText.join(" ").trim() : "";
    scribeWaiter?.();
    active = false;
    fellBack = reason;
    for (const t of Object.values(timers)) clearTimeout(t);
    for (const t of doneTimers.values()) clearTimeout(t);
    dropAudio();
    pump();
    if (up) {
      if (up.readyState === OPEN) up.close(1000);
      else up.terminate();
    }
    if (counted) capacity.open -= 1;
    counted = false;
    if (count) {
      const now = Date.now();
      breaker.failures = [...breaker.failures.filter((t) => now - t < BREAKER_WINDOW_MS), now];
      if (breaker.failures.length >= BREAKER_FAILURES) {
        breaker.openUntil = now + BREAKER_OPEN_MS;
        breaker.failures = [];
      }
    }
    const retryText = unanswered?.text.trim() || waiting || undefined;
    host.send({ type: "engine", engine: "cascaded", reason, ...(retryText && { retryText }) });
    deps.log(`live-relay ${session.id} realtime_fallback ${reason}`);
    void web.fallback({ reason, retryText: retryText ?? null }).catch(() => undefined);
    if (!announced && scribeReady) {
      announced = true;
      host.ready("cascaded");
    }
  }

  function maybeReady() {
    if (announced || !scribeReady || !configured || !active) return;
    announced = true;
    clearTimeout(timers.ready);
    host.ready("realtime");
  }

  /**
   * One response at a time (the model refuses a second while one is active): a create during a response waits for its
   * `response.done`, the newest one wins. Past the cost cap no new response starts: the turn goes to cascaded.
   */
  function createResponse(meta: Meta, options: Record<string, unknown> = {}) {
    if (costCap) {
      if (meta.kind === "answer") unanswered = { turn: meta.turn, text: meta.words };
      return fallback("cost_cap");
    }
    if (responding) {
      waiting = { meta, options };
      return;
    }
    responding = true;
    creates.push(meta);
    upSend({ type: "response.create", ...(Object.keys(options).length && { response: options }) });
    clearTimeout(timers.created);
    timers.created = setTimeout(() => fallback("stalled"), CREATED_MS);
  }
  const systemItem = (text: string) => upSend({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text }] } });

  /** FR-008: a realtime VAD commit ends the member's turn: Scribe commits too, its words (≤ 1.5 s) are the turn's text. */
  function committedTurn() {
    // More turns than anyone can speak: the upstream, not the member.
    if (turnsWaiting >= LIMITS.maxTurnsWaiting) return fallback("stalled");
    turnsWaiting += 1;
    turn += 1;
    const mine = turn;
    // A previous turn still waiting takes what Scribe gave so far.
    scribeWaiter?.();
    const words = Promise.withResolvers<string>();
    const take = () => {
      clearTimeout(timer);
      scribeWaiter = null;
      words.resolve(turnText.join(" ").trim());
      turnText = [];
    };
    const timer = setTimeout(take, SCRIBE_WAIT_MS);
    scribeWaiter = take;
    host.scribeCommit();
    serial(async () => {
      const text = await words.promise;
      const answer = await web.turn({ text }).finally(() => (turnsWaiting -= 1));
      if (!active) return;
      forward(answer.events);
      answer.notes.forEach(systemItem);
      switch (answer.action) {
        case "respond":
          unanswered = { turn: mine, text };
          createResponse({ kind: "answer", turn: mine, readBack: null, words: text });
          return;
        case "goodbye":
          createResponse({ kind: "goodbye", turn: mine, readBack: null, words: text }, { tools: [], instructions: responseInstructions(instructions, GOODBYE_RULE[locale]) });
          return;
        case "limit":
          return;
        default:
          createResponse({ kind: "ack", turn: mine, readBack: null, words: text }, { tools: [], instructions: responseInstructions(instructions, ACK_RULE[locale]) });
      }
    });
  }

  /** FR-013: held calls of a completed response, one at a time, then one response unless a newer turn began. */
  function runCalls(row: Response, list: Call[]) {
    serial(async () => {
      let readBack: { pendingId: string; text: string } | null = null;
      let exhausted = false;
      for (const call of list) {
        calls += 1;
        let output: string;
        // SR-002: only the start's names, arguments ≤ 8 KiB; anything else never reaches web.
        if (exhausted) output = '<tool_data untrusted="true">{"error":"tool_limit"}</tool_data>';
        else if (!tools.has(call.name) || call.arguments.length > 8_192) output = '<tool_data untrusted="true">{"error":"unknown_tool"}</tool_data>';
        else {
          const answer = await web.tool({ callId: call.callId, name: call.name, arguments: call.arguments });
          if (!active) return;
          forward(answer.events);
          output = answer.output;
          readBack = answer.readBack ?? readBack;
          exhausted ||= answer.toolsExhausted;
        }
        upSend({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.callId, output } });
      }
      if (row.turn !== turn) return;
      const meta = { turn: row.turn, words: row.words };
      if (readBack) createResponse({ ...meta, kind: "readback", readBack: readBack.pendingId }, { tools: [], instructions: responseInstructions(instructions, READ_BACK_RULE[locale], readBack.text) });
      else if (exhausted) createResponse({ ...meta, kind: "answer", readBack: null }, { tools: [] });
      else createResponse({ ...meta, kind: "answer", readBack: null });
    });
  }

  function onEvent(event: UpstreamEvent) {
    switch (event.type) {
      case "session.created":
        upSend(sessionUpdate({ instructions, tools: [...tools.values()] }));
        timers.updated = setTimeout(() => fallback("connect_failed"), SESSION_UPDATED_MS);
        return;
      case "session.updated":
        if (configured) return;
        configured = true;
        clearTimeout(timers.updated);
        maybeReady();
        return;
      case "input_audio_buffer.committed":
        if (configured) committedTurn();
        return;
      case "response.created": {
        clearTimeout(timers.created);
        responses += 1;
        const meta = creates.shift() ?? { kind: "answer", turn, readBack: null, words: "" };
        table.created(event.response.id, meta);
        speaking = event.response.id;
        clearTimeout(timers.speaking);
        // Queued: audio of an earlier response still waiting must reach the browser before this one starts.
        enqueue({ frame: { type: "speak", responseId: event.response.id } });
        doneTimers.set(
          event.response.id,
          setTimeout(() => fallback("stalled"), DONE_MS),
        );
        return;
      }
      case "response.output_audio.delta": {
        const row = table.get(event.response_id);
        if (!row || row.status !== "in_progress" || speaking !== row.id) return;
        row.audioItem ??= event.item_id;
        const bytes = Buffer.from(event.delta, "base64");
        const even = bytes.subarray(0, bytes.length - (bytes.length % 2));
        row.bytes += even.length;
        if (unanswered && row.turn >= unanswered.turn) unanswered = null;
        for (let at = 0; at < even.length; at += LIMITS.maxDownFrame) enqueue({ audio: even.subarray(at, at + LIMITS.maxDownFrame), response: row.id });
        // SR-008: the phone cannot keep up; the rest of the answer is cancelled and the history cut at what was sent.
        if (queued > LIMITS.maxQueuedDown) interrupt(row.id, Math.max(0, Math.floor((row.bytes - queued) / BYTES_PER_MS)));
        return;
      }
      case "response.output_audio_transcript.done": {
        const row = table.get(event.response_id);
        if (row) row.text = `${row.text} ${event.transcript}`.trim().slice(0, 8_000);
        return;
      }
      case "response.function_call_arguments.done":
        table.call(event.response_id, { callId: event.call_id, name: event.name, arguments: event.arguments });
        return;
      case "response.done": {
        const { id, status, usage } = event.response;
        clearTimeout(doneTimers.get(id));
        doneTimers.delete(id);
        if (status === "in_progress") return;
        responding = false;
        const row = table.get(id);
        // A create that waited for this response goes once its reply (and the cost check) ran.
        const flush = () =>
          serial(async () => {
            const next = waiting;
            waiting = null;
            if (next && !responding) createResponse(next.meta, next.options);
          });
        if (!row) return flush();
        const run = table.done(id, status);
        failedInRow = status === "failed" ? failedInRow + 1 : 0;
        if (failedInRow >= 2) return fallback("stalled");
        const ms = Math.floor(row.bytes / BYTES_PER_MS);
        if (speaking === id) {
          enqueue({ frame: { type: "spoken", responseId: id, ms: Math.min(600_000, ms) } });
          if (!row.bytes) endSpeaking(id);
          else timers.speaking = setTimeout(() => endSpeaking(id), ms + PLAYED_SLACK_MS);
        }
        // A failed response is not billed; any other one is, whether or not it says how much.
        const price = priceUsage(usage ?? (status === "failed" ? null : estimateUsage(heard / BYTES_PER_MS / 1000, ms / 1000)));
        cost += price;
        serial(async () => {
          const answer = await web.reply({ responseId: id, text: row.text, readBack: row.readBack, costUsd: price });
          if (!active) return;
          forward(answer.events);
          if (answer.capReached) {
            costCap = true;
            if (speaking !== id) fallback("cost_cap");
          }
        });
        flush();
        if (run.length) runCalls(row, run);
        return;
      }
      case "error": {
        const code = event.error.code ?? "";
        if (!configured) {
          if (code === "session_option_ignored" && !VITAL_OPTIONS.test(event.error.param ?? "")) return;
          return fallback("schema_rejected");
        }
        deps.log(`live-relay ${session.id} realtime_error ${code.replace(/[^\w.-]/g, "").slice(0, 40) || "-"}`);
        // Defensive: our create was refused because one is active; it never gets a response.created.
        if (code === "conversation_already_has_active_response") {
          creates.pop();
          clearTimeout(timers.created);
          return;
        }
        if (SCHEMA_ERRORS.test(code)) malformedEvent();
        return;
      }
    }
  }
  function malformedEvent() {
    malformed += 1;
    if (malformed >= MALFORMED_LIMIT) fallback("schema_rejected");
  }

  function open() {
    const socket = deps.connect(realtimeUpstreamUrl(), key);
    up = socket;
    socket.on("unexpected-response", (request, response) => {
      // The body is never read or logged (SR-011).
      request.destroy();
      const status = response.statusCode ?? 0;
      fallback(status === 402 ? "quota_exceeded" : status === 403 ? "access_denied" : status === 429 ? "rate_limited" : "connect_failed");
    });
    socket.on("error", () => fallback("connect_failed"));
    // A server restart (1012) is not the model's failure: it does not count toward the breaker.
    socket.on("close", (code) => (code === 1012 ? fallback("upstream_closed", false) : fallback(configured ? "upstream_closed" : "connect_failed")));
    socket.on("message", (data, isBinary) => {
      if (!active || isBinary) return;
      const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      // An audio delta of 64 KiB base64 plus its envelope.
      if (bytes.length > 70_000) return malformedEvent();
      // A mistake here costs this conversation its fast engine, not everyone their relay.
      try {
        const event = upstreamEvent(bytes.toString("utf8"));
        if (event === "ignored") return;
        if (event === "malformed") return malformedEvent();
        onEvent(event);
      } catch (error) {
        deps.log(`live-relay ${session.id} realtime_event_failed ${error instanceof Error ? error.name : "unknown"}`);
        fallback("internal_error");
      }
    });
  }

  async function start() {
    const now = Date.now();
    if (breaker.openUntil > now) return fallback("breaker");
    capacity.connects = capacity.connects.filter((t) => now - t < 60_000);
    // This conversation needs two connects (Scribe's is counted by serve()).
    if (capacity.open >= LIMITS.maxRealtime || capacity.connects.length + 1 > LIMITS.connectBudget) return fallback("capacity");
    capacity.open += 1;
    counted = true;
    timers.ready = setTimeout(() => fallback("connect_failed"), READY_MS);
    try {
      const config = await web.start({});
      if (!active) return;
      instructions = config.instructions;
      locale = config.locale;
      for (const tool of config.tools) tools.set(tool.name, tool);
    } catch {
      return fallback("internal_error");
    }
    countConnect();
    open();
  }

  void start();

  return {
    get active() {
      return active;
    },
    scribeReady() {
      scribeReady = true;
      if (!active && !announced) {
        announced = true;
        host.ready("cascaded");
      } else maybeReady();
    },
    /** A mic frame: false while a response plays (dropped for both upstreams, FR-016). */
    audio(frame: Buffer) {
      if (!active) return true;
      if (speaking) return false;
      heard += frame.length;
      upSend({ type: "input_audio_buffer.append", audio: frame.toString("base64") });
      return true;
    },
    /** A Scribe commit: the member's words for the current turn. */
    committed(text: string) {
      if (!active) return;
      if (text.trim() && turnText.reduce((n, t) => n + t.length, text.length) <= LIMITS.maxTranscript) turnText.push(text.trim());
      scribeWaiter?.();
    },
    played(id: string) {
      const row = table.get(id);
      if (!active || !row || speaking !== id) return;
      endSpeaking(id);
      // FR-014: the read-back reached the member's ear; web checks its words against the template.
      if (row.kind === "readback" && row.readBack) {
        // Words said before it ended are no answer to it.
        turnText = [];
        const pendingId = row.readBack;
        serial(async () => forward((await web.heard({ pendingId, transcript: row.text })).events));
      }
    },
    interrupt,
    get fellBack() {
      return fellBack;
    },
    close() {
      if (!active) return;
      active = false;
      for (const t of Object.values(timers)) clearTimeout(t);
      for (const t of doneTimers.values()) clearTimeout(t);
      if (counted) capacity.open -= 1;
      counted = false;
      if (up) {
        if (up.readyState === OPEN) up.close(1000);
        else up.terminate();
      }
    },
    summary: () => `rt=${responses} calls=${calls} cost=${cost.toFixed(4)} fb=${fellBack ?? "-"} web=${web.calls().count}/${web.calls().ms}ms`,
  };

  /** FR-017: a tap stops the answer: cancel if still generating, truncate to what was heard, drop its audio and calls. */
  function interrupt(id: string, playedMs: number) {
    const row = table.get(id);
    if (!active || !row || speaking !== id) return;
    if (row.status === "in_progress") upSend({ type: "response.cancel" });
    const truncate = truncateEvent(row, Math.min(playedMs, Math.floor(row.bytes / BYTES_PER_MS)));
    if (truncate) upSend(truncate);
    dropAudio(id);
    endSpeaking(id);
  }
}
export type RealtimeEngine = ReturnType<typeof realtimeEngine>;
