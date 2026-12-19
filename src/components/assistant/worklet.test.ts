import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync("public/audio-worklet.js", "utf8");
type Message = { type: string; value?: number };
type Processor = { port: { onmessage: (event: { data: unknown }) => void }; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };

/** The assistant-playback processor with stub globals at `sampleRate`, and the messages it posts. */
function load(sampleRate: number) {
  const posted: Message[] = [];
  let Cls: new () => Processor;
  class AudioWorkletProcessor {
    port = { postMessage: (m: Message) => posted.push(m), onmessage: null };
  }
  runInNewContext(SOURCE, { AudioWorkletProcessor, sampleRate, registerProcessor: (name: string, cls: typeof Cls) => name === "assistant-playback" && (Cls = cls) });
  const processor = new Cls!();
  const send = (data: unknown) => processor.port.onmessage({ data });
  /** Renders `blocks` quanta of 128 and returns the samples played. */
  const render = (blocks: number) => {
    const out: number[] = [];
    for (let b = 0; b < blocks; b++) {
      const block = new Float32Array(128);
      processor.process([], [[block]]);
      out.push(...block);
    }
    return out;
  };
  return { send, render, posted };
}

const sine = (rate: number, seconds: number, hz = 440) => Int16Array.from({ length: Math.round(rate * seconds) }, (_, i) => Math.round(0.5 * 0x7fff * Math.sin((2 * Math.PI * hz * i) / rate)));
const crossings = (samples: number[]) => samples.reduce((n, s, i) => n + (i > 0 && (samples[i - 1] < 0) !== (s < 0) ? 1 : 0), 0);

/** The live-voice capture processor with `targetRate` (015), and the frames it posts. */
function capture(sampleRate: number, targetRate?: number) {
  const frames: Int16Array[] = [];
  let Cls: new (options?: unknown) => Processor;
  class AudioWorkletProcessor {
    port = { postMessage: (m: Int16Array) => frames.push(m), onmessage: null };
  }
  runInNewContext(SOURCE, { AudioWorkletProcessor, sampleRate, registerProcessor: (name: string, cls: typeof Cls) => name === "live-voice" && (Cls = cls) });
  const processor = new Cls!(targetRate ? { processorOptions: { targetRate } } : undefined);
  return { frames, processor };
}

describe("live-voice capture worklet (015 FR-006)", () => {
  for (const [target, size] of [
    [undefined, 1_600],
    [24_000, 2_400],
  ] as const) {
    it(`frames 100 ms at ${target ?? 16_000} Hz from a 48 kHz microphone, frequency kept`, () => {
      const { frames, processor } = capture(48_000, target);
      const input = Float32Array.from({ length: 48_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000));
      for (let at = 0; at < input.length; at += 128) processor.process([[input.subarray(at, at + 128)]], [[new Float32Array(128)]]);
      expect(frames.every((f) => f.length === size)).toBe(true);
      expect(frames.length).toBeGreaterThanOrEqual(9);
      const samples = frames.flatMap((f) => [...f]);
      // 440 Hz crosses zero 880 times a second.
      expect(Math.abs(crossings(samples) / (samples.length / (target ?? 16_000)) - 880)).toBeLessThan(10);
    });
  }
});

describe("assistant playback worklet (FR-024)", () => {
  for (const rate of [48_000, 44_100]) {
    it(`plays 24 kHz PCM at ${rate} Hz with the length ratio and frequency kept, then drains after end`, () => {
      const { send, render, posted } = load(rate);
      send({ type: "pcm", rate: 24_000, samples: sine(24_000, 0.5) });
      send({ type: "end" });
      const played = render(Math.ceil((rate * 0.6) / 128));
      const sound = played.filter((s) => s !== 0);
      // 0.5 s of input lasts 0.5 s at the context rate.
      expect(Math.abs(sound.length - rate * 0.5)).toBeLessThan(rate * 0.01);
      // 440 Hz crosses zero 880 times a second.
      expect(Math.abs(crossings(sound) - 440)).toBeLessThanOrEqual(4);
      expect(posted.filter((m) => m.type === "drained")).toHaveLength(1);
      // Level every 50 ms while playing (10 in 0.5 s), then 0.
      const levels = posted.filter((m) => m.type === "level");
      expect(levels.length).toBeGreaterThanOrEqual(10);
      expect(levels.some((m) => m.value! > 0.5)).toBe(true);
      expect(posted.some((m) => m.type === "starved")).toBe(false);
    });
  }

  it("reports starved once on an underrun before end, and stop drops the buffer without drained", () => {
    const { send, render, posted } = load(48_000);
    send({ type: "pcm", rate: 24_000, samples: sine(24_000, 0.05) });
    render(40);
    expect(posted.filter((m) => m.type === "starved")).toHaveLength(1);
    send({ type: "pcm", rate: 24_000, samples: sine(24_000, 0.5) });
    render(10);
    send({ type: "stop" });
    expect(render(10).every((s) => s === 0)).toBe(true);
    expect(posted.some((m) => m.type === "drained")).toBe(false);
  });
});
