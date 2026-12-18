import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync("public/audio-worklet.js", "utf8");

/** Loads the worklet file as the browser would, with stub globals; returns its processor and the frames it posts. */
function load(sampleRate: number) {
  const frames: Int16Array[] = [];
  let Processor: new () => { process(inputs: Float32Array[][]): boolean };
  class AudioWorkletProcessor {
    port = { postMessage: (frame: Int16Array) => frames.push(frame) };
  }
  runInNewContext(SOURCE, { AudioWorkletProcessor, sampleRate, registerProcessor: (name: string, cls: typeof Processor) => name === "live-voice" && (Processor = cls) });
  return { processor: new Processor!(), frames };
}

/** `seconds` of a sine at `hz` (amplitude `amp`) in 128-sample render quanta. */
function feed(processor: { process(inputs: Float32Array[][]): boolean }, rate: number, seconds: number, hz = 440, amp = 0.5) {
  const total = Math.round(rate * seconds);
  for (let start = 0; start < total; start += 128) {
    const block = Float32Array.from({ length: 128 }, (_, i) => amp * Math.sin((2 * Math.PI * hz * (start + i)) / rate));
    expect(processor.process([[block]])).toBe(true);
  }
}

const crossings = (samples: Int16Array) => samples.reduce((n, s, i) => n + (i > 0 && (samples[i - 1] < 0) !== (s < 0) ? 1 : 0), 0);

describe("live voice worklet", () => {
  for (const rate of [48_000, 44_100]) {
    it(`turns ${rate} Hz input into 16 kHz Int16 frames of 1 600 samples with the frequency kept`, () => {
      const { processor, frames } = load(rate);
      feed(processor, rate, 1.05);
      // 1.05 s at 16 kHz: ten full 100 ms frames, the rest waits for the next.
      expect(frames).toHaveLength(10);
      for (const frame of frames) {
        // Made in the worklet's own realm, as in the browser.
        expect(frame.constructor.name).toBe("Int16Array");
        expect(frame).toHaveLength(1600);
      }
      const all = Int16Array.from(frames.flatMap((f) => [...f]));
      // 440 Hz crosses zero 880 times a second.
      expect(Math.abs(crossings(all) - 880)).toBeLessThanOrEqual(4);
      const peak = Math.max(...all.map(Math.abs));
      expect(peak).toBeGreaterThan(0.49 * 0x7fff);
      expect(peak).toBeLessThanOrEqual(0.5 * 0x8000);
    });
  }

  it("clips input outside [-1, 1] to the Int16 range", () => {
    const { processor, frames } = load(16_000);
    for (let i = 0; i < 13; i++) processor.process([[Float32Array.from({ length: 128 }, (_, j) => (j % 2 ? 3 : -3))]]);
    expect(frames[0][0]).toBe(-32768);
    expect(frames[0][1]).toBe(32767);
    expect(processor.process([])).toBe(true);
  });
});
