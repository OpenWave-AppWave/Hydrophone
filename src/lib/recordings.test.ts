import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adoptAudio, receiveAudio, TooLarge } from "@/lib/recordings";

let dir = "";
const body = (...chunks: number[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(7));
      controller.close();
    },
  });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hp-recordings-"));
  process.env.RECORDINGS_DIR = dir;
});
afterAll(async () => {
  delete process.env.RECORDINGS_DIR;
  await rm(dir, { recursive: true, force: true });
});

describe("receiveAudio (SR-007)", () => {
  it("streams the body to a temporary file and keeps the first 16 bytes for the type check", async () => {
    const received = await receiveAudio(body(10, 10), 100);
    expect(received.size).toBe(20);
    expect([...received.head]).toEqual(Array(16).fill(7));
    const name = "0b6f0c3e-8f0e-4c55-9a52-1b2c3d4e5f60.webm";
    await adoptAudio(received.temp, name);
    expect((await readFile(join(dir, name))).length).toBe(20);
  });

  it("stops at the cap and removes what it wrote", async () => {
    const before = await readdir(dir);
    await expect(receiveAudio(body(60, 60), 100)).rejects.toBeInstanceOf(TooLarge);
    expect(await readdir(dir)).toEqual(before);
  });

  it("refuses to adopt anything but its own temporary files", async () => {
    await expect(adoptAudio("../etc/passwd", "0b6f0c3e-8f0e-4c55-9a52-1b2c3d4e5f61.webm")).rejects.toThrow("invalid temporary name");
  });
});
