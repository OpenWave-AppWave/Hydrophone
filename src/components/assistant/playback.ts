/**
 * 014 (FR-024, FR-026, FR-039): speech out. Each sentence is fetched from the server by sequence number (the client
 * never sends text to speak), one ahead of the one playing, and its PCM chunks go to the `assistant-playback` worklet
 * on the conversation's AudioContext as they arrive. The first chunk of a turn closes the microphone gate; `drained`
 * reopens it (the caller waits 250 ms). `stop()` aborts the fetches, empties the buffer and skips the rest of the turn.
 * Any failure turns speech off for the conversation (the caller shows text only).
 */
export type Playback = ReturnType<typeof createPlayback>;

const modules = new WeakMap<AudioContext, Promise<void>>();
/** `/audio-worklet.js` once per context (both processors are in it). */
export function loadWorklet(audio: AudioContext) {
  let loading = modules.get(audio);
  if (!loading) {
    loading = audio.audioWorklet.addModule("/audio-worklet.js");
    modules.set(audio, loading);
  }
  return loading;
}
type Handlers = { start(): void; drained(): void; level(value: number): void; failed(reason: string): void };

const PREFETCH = 2;

export function createPlayback(audio: AudioContext, node: AudioWorkletNode, conversationId: string, sampleRate: number, on: Handlers) {
  let queue: number[] = [];
  const started = new Map<number, Promise<Response>>();
  const controllers = new Set<AbortController>();
  let running = false;
  let ended = false;
  let playing = false;
  let generation = 0;
  let failed = false;

  node.port.onmessage = (event: MessageEvent<{ type: string; value?: number }>) => {
    if (event.data.type === "level") on.level(event.data.value ?? 0);
    else if (event.data.type === "drained") {
      playing = false;
      ended = false;
      on.drained();
    }
  };

  const fetchSentence = (seq: number) => {
    const controller = new AbortController();
    controllers.add(controller);
    const request = fetch(`/api/assistant/${conversationId}/speech`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seq }), signal: controller.signal });
    request.finally(() => controllers.delete(controller)).catch(() => undefined);
    return request;
  };
  const prefetch = () => {
    for (const seq of queue.slice(0, PREFETCH)) if (!started.has(seq)) started.set(seq, fetchSentence(seq));
  };
  const fail = (reason: string) => {
    if (failed) return;
    failed = true;
    stop();
    on.failed(reason);
  };

  async function run(turn: number) {
    running = true;
    let carry: number | null = null;
    while (queue.length && turn === generation) {
      prefetch();
      const seq = queue[0];
      let response: Response;
      try {
        response = await started.get(seq)!;
      } catch {
        if (turn === generation) fail("failed");
        return;
      }
      if (!response.ok || !response.body) return fail("failed");
      const reader = response.body.getReader();
      for (;;) {
        let read: ReadableStreamReadResult<Uint8Array>;
        try {
          read = await reader.read();
        } catch {
          if (turn === generation) fail("failed");
          return;
        }
        if (turn !== generation) return void reader.cancel().catch(() => undefined);
        if (read.done) break;
        // PCM16 little-endian; a chunk may end in the middle of a sample.
        let bytes = read.value;
        if (carry !== null) {
          const joined = new Uint8Array(bytes.length + 1);
          joined[0] = carry;
          joined.set(bytes, 1);
          bytes = joined;
          carry = null;
        }
        if (bytes.length % 2) {
          carry = bytes[bytes.length - 1];
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        const samples = new Int16Array(bytes.length / 2);
        new Uint8Array(samples.buffer).set(bytes);
        if (!playing) {
          playing = true;
          void audio.resume();
          on.start();
        }
        node.port.postMessage({ type: "pcm", rate: sampleRate, samples }, [samples.buffer]);
      }
      queue.shift();
      started.delete(seq);
    }
    running = false;
    if (turn === generation && ended && playing) node.port.postMessage({ type: "end" });
    else if (turn === generation && ended && !playing) {
      ended = false;
      on.drained();
    }
  }

  function stop() {
    generation += 1;
    queue = [];
    started.clear();
    for (const c of controllers) c.abort();
    controllers.clear();
    running = false;
    ended = false;
    playing = false;
    node.port.postMessage({ type: "stop" });
    on.level(0);
  }

  return {
    /** A sentence of the current turn, in order. */
    queue(seq: number) {
      if (failed) return;
      queue.push(seq);
      prefetch();
      if (!running) void run(generation);
    },
    /** The turn's last sentence was queued: `drained` follows when it has played (at once when nothing played). */
    end() {
      if (failed) return;
      ended = true;
      if (!running && !queue.length) {
        if (playing) node.port.postMessage({ type: "end" });
        else {
          ended = false;
          on.drained();
        }
      }
    },
    stop,
    get playing() {
      return playing || running;
    },
    get failed() {
      return failed;
    },
  };
}

/**
 * 015 (FR-007, FR-016, FR-017): the realtime engine's speech: PCM16 24 kHz frames pushed as they arrive from the relay
 * into the same worklet. `end()` after `spoken`; `drained` once it has all played. `heardMs()` is what the member heard
 * of the current response (the AudioContext clock since its first sample, at most what was pushed), for `interrupt`.
 */
export function createStreamPlayback(audio: AudioContext, node: AudioWorkletNode, on: Pick<Handlers, "start" | "drained" | "level">) {
  let playing = false;
  let startedAt = 0;
  let pushedMs = 0;
  node.port.onmessage = (event: MessageEvent<{ type: string; value?: number }>) => {
    if (event.data.type === "level") on.level(event.data.value ?? 0);
    else if (event.data.type === "drained" && playing) {
      playing = false;
      on.drained();
    }
  };
  return {
    push(data: ArrayBuffer) {
      const samples = new Int16Array(data.byteLength >> 1);
      new Uint8Array(samples.buffer).set(new Uint8Array(data, 0, samples.length * 2));
      if (!samples.length) return;
      if (!playing) {
        playing = true;
        startedAt = audio.currentTime;
        pushedMs = 0;
        void audio.resume();
        on.start();
      }
      pushedMs += samples.length / 24;
      node.port.postMessage({ type: "pcm", rate: 24_000, samples }, [samples.buffer]);
    },
    end() {
      if (playing) node.port.postMessage({ type: "end" });
    },
    stop() {
      playing = false;
      node.port.postMessage({ type: "stop" });
      on.level(0);
    },
    heardMs: () => Math.round(Math.min(pushedMs, Math.max(0, (audio.currentTime - startedAt) * 1000))),
    get playing() {
      return playing;
    },
  };
}
export type StreamPlayback = ReturnType<typeof createStreamPlayback>;

/** FR-039: two short tones on the playback context, no file: rising for "heard", falling for "ended". */
export function earcon(audio: AudioContext, kind: "heard" | "ended") {
  const tones = kind === "heard" ? [660, 880] : [880, 660];
  const at = audio.currentTime + 0.01;
  tones.forEach((hz, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = hz;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(audio.destination);
    osc.start(at + i * 0.06);
    osc.stop(at + i * 0.06 + 0.06);
  });
}
