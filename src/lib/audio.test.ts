import { describe, expect, it } from "vitest";
import { DAILY_RECORDING_BYTES, MAX_RECORDING_BYTES, MAX_RECORDING_MS, MIN_FREE_BYTES, sniffAudio } from "@/lib/audio";

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));

// The first bytes of real recordings: Chrome's MediaRecorder (WebM), Safari's (MP4), Firefox's (Ogg), an MP3 and a WAV.
const WEBM = bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
const MP4 = bytes([0, 0, 0, 0x1c], "ftypM4A ", [0, 0, 0, 0], "isomiso2");
const OGG = bytes("OggS", [0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
const MP3_ID3 = bytes("ID3", [4, 0, 0, 0, 0, 0, 0]);
const MP3_FRAME = bytes([0xff, 0xfb, 0x90, 0x64, 0]);
const WAV = bytes("RIFF", [0x24, 0x08, 0, 0], "WAVEfmt ");

describe("sniffAudio", () => {
  it.each([
    [WEBM, "audio/webm;codecs=opus", "audio/webm", "webm"],
    [MP4, "audio/mp4", "audio/mp4", "m4a"],
    [OGG, "audio/ogg; codecs=opus", "audio/ogg", "ogg"],
    [MP3_ID3, "audio/mpeg", "audio/mpeg", "mp3"],
    [MP3_FRAME, "audio/mpeg", "audio/mpeg", "mp3"],
    [WAV, "AUDIO/WAV", "audio/wav", "wav"],
  ])("accepts %#: declared %s", (file, declared, mime, ext) => {
    expect(sniffAudio(file, declared)).toEqual({ mime, ext });
  });

  it("refuses a file whose bytes do not match the declared type", () => {
    expect(sniffAudio(WEBM, "audio/mp4")).toBeNull();
    expect(sniffAudio(bytes("RIFF", [0, 0, 0, 0], "AVI "), "audio/wav")).toBeNull();
    expect(sniffAudio(bytes("<html><script>"), "audio/webm")).toBeNull();
    expect(sniffAudio(new Uint8Array(), "audio/ogg")).toBeNull();
  });

  it("refuses types outside the allow-list, even with valid audio bytes", () => {
    expect(sniffAudio(WEBM, "video/webm")).toBeNull();
    expect(sniffAudio(WAV, "audio/x-wav")).toBeNull();
    expect(sniffAudio(WEBM, "")).toBeNull();
    expect(sniffAudio(WEBM, "constructor")).toBeNull();
  });
});

describe("recording limits (012)", () => {
  it("fit a 2-hour in-app recording under the cap, and keep the free-space floor at twice the cap", () => {
    // The recorder asks for 64 kbit/s (recorder.tsx); browsers overshoot a little.
    expect(((MAX_RECORDING_MS / 1000) * 64_000 * 1.2) / 8).toBeLessThan(MAX_RECORDING_BYTES);
    expect(MIN_FREE_BYTES).toBe(2 * MAX_RECORDING_BYTES);
    expect(DAILY_RECORDING_BYTES).toBeGreaterThanOrEqual(5 * MAX_RECORDING_BYTES);
  });
});
