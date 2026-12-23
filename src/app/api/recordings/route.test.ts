import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/recordings/route";
import type * as Recordings from "@/lib/recordings";
import { ParentGone } from "@/lib/voice-notes";

const mocks = vi.hoisted(() => ({
  member: { id: "member-1" } as { id: string } | null,
  free: 10 * 1024 ** 3,
  today: 0,
  existing: undefined as { id: string } | undefined,
  create: vi.fn(),
  queue: vi.fn(async () => {}),
  receive: null as null | (() => Promise<never>),
}));

vi.mock("@/lib/api-auth", () => ({ sessionForRequest: async () => mocks.member && { user: mocks.member, session: { id: "s" } }, unauthorized: () => Response.json({ ok: false }, { status: 401 }) }));
vi.mock("@/lib/queue", () => ({ queueTranscription: mocks.queue }));
vi.mock("@/lib/voice-notes", () => {
  class ParentGone extends Error {}
  return { ParentGone, SignedOut: class extends Error {}, createVoiceNote: mocks.create, recordingBytesToday: async () => mocks.today, voiceNoteByClientId: async () => mocks.existing };
});
vi.mock("@/lib/recordings", async (original) => {
  const real = await original<typeof Recordings>();
  return { ...real, freeBytes: async () => mocks.free, receiveAudio: (...args: Parameters<typeof real.receiveAudio>) => (mocks.receive ? mocks.receive() : real.receiveAudio(...args)) };
});

const MB = 1024 * 1024;
const WEBM = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81];
let dir = "";
let n = 0;

/** A request whose body records whether anything read it. */
function upload({ notice = "1", bytes = new Uint8Array([...WEBM, 1, 2, 3, 4]), length = bytes.length as number | null, type = "audio/webm;codecs=opus", member = "member-1", gate = Promise.resolve() } = {}) {
  mocks.member = { id: member };
  const state = { read: false };
  // No queue: pulled only when the route reads it; `gate` holds the bytes back (an upload still streaming).
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        state.read = true;
        await gate;
        controller.enqueue(bytes);
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const url = `http://localhost/api/recordings?clientId=0b6f0c3e-8f0e-4c55-9a52-1b2c3d4e5${String(n++).padStart(3, "0")}&parentType=deal&parentId=0b6f0c3e-8f0e-4c55-9a52-1b2c3d4e5f60&durationMs=2000&notice=${notice}`;
  const headers: Record<string, string> = { "content-type": type };
  if (length !== null) headers["content-length"] = String(length);
  return { request: new Request(url, { method: "POST", body, headers, duplex: "half" } as RequestInit), state };
}
const answer = async (response: Response) => [response.status, (await response.json()).error];
const temps = async () => (await readdir(dir)).filter((f) => f.endsWith(".tmp"));

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hp-route-"));
  process.env.RECORDINGS_DIR = dir;
});
afterAll(async () => {
  delete process.env.RECORDINGS_DIR;
  await rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
  // The mocked note store never adopts the temporary file.
  for (const name of await temps()) await rm(join(dir, name));
  Object.assign(mocks, { free: 10 * 1024 ** 3, today: 0, existing: undefined });
  mocks.create.mockReset();
  mocks.queue.mockClear();
});

describe("POST /api/recordings (SR-006, SR-007)", () => {
  it("stores a sniffed recording from a temporary file and queues its diarized transcription", async () => {
    mocks.create.mockImplementation(async (upload: { audio: { temp: string; mime: string; ext: string }; notice: number }) => {
      expect([upload.audio.mime, upload.audio.ext, upload.notice]).toEqual(["audio/webm", "webm", 1]);
      expect(upload.audio.temp).toMatch(/^\.[0-9a-f-]{36}\.tmp$/);
      return { id: "note-1", created: true, live: false };
    });
    const { request } = upload();
    expect(await answer(await POST(request))).toEqual([201, undefined]);
    expect(mocks.queue).toHaveBeenCalledWith([{ id: "note-1", conversation: true }]);
  });

  it("refuses without the current notice, a length, or within the size cap, before reading the body", async () => {
    for (const [options, expected] of [
      [{ notice: "0" }, [400, "notice_required"]],
      [{ length: null }, [411, "invalid"]],
      [{ length: 100 * MB + 1 }, [413, "recording_too_large"]],
    ] as const) {
      const { request, state } = upload(options);
      expect(await answer(await POST(request))).toEqual(expected);
      expect(state.read).toBe(false);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("stops a body longer than it announced and removes what it wrote", async () => {
    const { request } = upload({ bytes: new Uint8Array(64).fill(1), length: 16 });
    expect(await answer(await POST(request))).toEqual([413, "recording_too_large"]);
    expect(await temps()).toEqual([]);
  });

  it("refuses bytes that are not the declared audio type (415) and removes the file", async () => {
    const { request } = upload({ bytes: new TextEncoder().encode("this is a text file, not audio"), type: "audio/wav" });
    expect(await answer(await POST(request))).toEqual([415, "audio_unsupported"]);
    expect(await temps()).toEqual([]);
  });

  it("refuses below 200 MB free and over 500 MB today, before reading the body", async () => {
    mocks.free = 200 * MB - 1;
    let { request, state } = upload();
    expect(await answer(await POST(request))).toEqual([507, "storage_full"]);
    expect(state.read).toBe(false);
    mocks.free = 10 * 1024 ** 3;
    mocks.today = 500 * MB - 8;
    ({ request, state } = upload());
    expect(await answer(await POST(request))).toEqual([429, "recording_quota"]);
    expect(state.read).toBe(false);
    mocks.today = 500 * MB - 12;
    mocks.create.mockResolvedValue({ id: "note-2", created: true, live: false });
    expect((await POST(upload().request)).status).toBe(201);
  });

  it("answers a repeated clientId with the stored note without reading the body", async () => {
    mocks.existing = { id: "note-9" };
    const { request, state } = upload();
    const response = await POST(request);
    expect([response.status, (await response.json()).id, state.read]).toEqual([200, "note-9", false]);
  });

  it("answers 404 when the deal or person is gone", async () => {
    mocks.create.mockRejectedValue(new ParentGone());
    expect(await answer(await POST(upload().request))).toEqual([404, "not_found"]);
  });

  it("counts uploads streaming at the same time against the free-space floor and the daily quota (P1)", async () => {
    mocks.create.mockResolvedValue({ id: "note-c", created: true, live: false });
    const hold = Promise.withResolvers<void>();
    // 10 bytes above the floor: the first 12-byte upload streams; the second may not take the rest of the disk.
    mocks.free = 200 * MB + 10;
    const streaming = upload({ member: "parallel", gate: hold.promise });
    const first = POST(streaming.request);
    // Past its checks and reading its body.
    await vi.waitFor(() => expect(streaming.state.read).toBe(true));
    expect(await answer(await POST(upload({ member: "parallel" }).request))).toEqual([507, "storage_full"]);
    // The member's in-flight bytes count towards today's 500 MB as well.
    mocks.free = 10 * 1024 ** 3;
    mocks.today = 500 * MB - 20;
    expect(await answer(await POST(upload({ member: "parallel" }).request))).toEqual([429, "recording_quota"]);
    hold.resolve();
    expect((await first).status).toBe(201);
    // Released once done: the same upload fits again.
    expect((await POST(upload({ member: "parallel" }).request)).status).toBe(201);
  });

  it("a deleted recording does not give its bytes back that day", async () => {
    mocks.create.mockResolvedValue({ id: "note-d", created: true, live: false });
    // Received in full as far as the quota knows; the test sends no 90 MB.
    for (let i = 0; i < 5; i++) expect((await POST(upload({ member: "deletes", length: 90 * MB }).request)).status).toBe(201);
    mocks.today = 0;
    expect(await answer(await POST(upload({ member: "deletes", length: 90 * MB }).request))).toEqual([429, "recording_quota"]);
    expect((await POST(upload({ member: "someone", length: 90 * MB }).request)).status).toBe(201);
  });

  it("a full disk while streaming is storage_full; any other failure is the server's (the client retries)", async () => {
    mocks.receive = async () => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    };
    expect(await answer(await POST(upload().request))).toEqual([507, "storage_full"]);
    mocks.receive = async () => {
      throw Object.assign(new Error("disk"), { code: "EIO" });
    };
    await expect(POST(upload().request)).rejects.toThrow("disk");
    mocks.receive = null;
  });

  it("allows 20 uploads per member per hour; a repeated one costs no slot", async () => {
    mocks.existing = { id: "note-9" };
    for (let i = 0; i < 25; i++) expect((await POST(upload({ member: "busy" }).request)).status).toBe(200);
    mocks.existing = undefined;
    mocks.create.mockResolvedValue({ id: "note-b", created: true, live: false });
    for (let i = 0; i < 20; i++) expect((await POST(upload({ member: "busy" }).request)).status).toBe(201);
    const response = await POST(upload({ member: "busy" }).request);
    expect(await answer(response)).toEqual([429, "rate_limited"]);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
