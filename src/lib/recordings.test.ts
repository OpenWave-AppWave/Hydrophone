import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptAudio, receiveAudio, strayRecordings, TooLarge } from "@/lib/recordings";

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

describe("strayRecordings: the daily cleanup", () => {
  const now = Date.now();
  const make = async (count: number, { ext = ".webm", ageH = 5 } = {}) => {
    const ids = Array.from({ length: count }, () => randomUUID());
    for (const id of ids) {
      const path = join(dir, ext === ".tmp" ? `.${id}.tmp` : `${id}${ext}`);
      await writeFile(path, "x");
      await utimes(path, new Date(now - ageH * 3_600_000), new Date(now - ageH * 3_600_000));
    }
    return ids;
  };
  const clean = (known: string[] = []) => strayRecordings(async (ids) => new Set(ids.filter((id) => known.includes(id))), new Date(now - 3_600_000));
  const left = async () => (await readdir(dir)).length;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  beforeEach(async () => {
    log.mockClear();
    for (const name of await readdir(dir)) await rm(join(dir, name));
  });

  it("an empty database takes no recording with it: only temporary files go, and the log gives the number alone", async () => {
    await make(30);
    await make(5, { ext: ".part" });
    await make(40, { ext: ".tmp" });
    expect(await clean()).toBe(40);
    expect(await left()).toBe(35);
    expect(log.mock.calls).toEqual([["recordings-cleanup: 35 recordings without a note: none deleted, check the database"]]);
  });

  it("a few leftovers go as before, also when they are all there is", async () => {
    const known = await make(4);
    await make(3);
    expect([await clean(known), await left()]).toEqual([3, 4]);
    expect([await clean(), await left()]).toEqual([4, 0]);
    expect(log).not.toHaveBeenCalled();
  });

  it("twenty go, twenty-one stay, however many others there are; temporary files go either way", async () => {
    const known = await make(300);
    await make(20);
    await make(3, { ext: ".tmp" });
    expect([await clean(known), await left()]).toEqual([23, 300]);
    expect(log).not.toHaveBeenCalled();
    await make(21);
    await make(3, { ext: ".tmp" });
    expect([await clean(known), await left()]).toEqual([3, 321]);
    expect(log).toHaveBeenCalledOnce();
  });

  it("keeps the old recordings while new ones come in on an empty database, and says so every night", async () => {
    await make(100);
    const added: string[] = [];
    for (let night = 1; night <= 12; night++) {
      added.push(...(await make(10)));
      expect([await clean(added), await left()]).toEqual([0, 100 + added.length]);
      expect(log).toHaveBeenCalledTimes(night);
    }
  });

  it("an older copy of the database does not cost the recordings made since", async () => {
    const known = await make(60);
    await make(50);
    expect([await clean(known), await left()]).toEqual([0, 110]);
  });
});
