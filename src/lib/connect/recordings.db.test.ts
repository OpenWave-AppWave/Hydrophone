import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, utimes } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReceivedRecording } from "@/lib/received";

const room = vi.hoisted(() => {
  // Read once when the module loads: this test plays the other app on this machine.
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.OCEAN_TEST_BASE_URL = "http://localhost:1";
  process.env.BETTER_AUTH_URL = "http://localhost:3003";
  return { free: 50 * 1024 ** 3 };
});
vi.mock("@/lib/recordings", async (original) => ({ ...(await original<typeof import("@/lib/recordings")>()), freeBytes: async () => room.free }));
const { appConnection, externalRef, note, oceanOutbox, oceanProposal } = await import("@/db/schema");
const { db } = await import("@/lib/db");
const { deletePerson } = await import("@/lib/people");
const { deleteReceived } = await import("@/lib/received");
const { gatherSources, hasNewNotes, dueAnalyses } = await import("@/lib/insights/sources");
const { encryptSecret } = await import("@/lib/secrets");
const { createMember } = await import("@/lib/team");
const { cleanupRecordings, voiceAudio } = await import("@/lib/voice-notes");
const { sales } = await import("@/test/sales");
const { decideErasure } = await import("./erased");
const { eventRoute } = await import("./events");
const { deliverEvents } = await import("./outbox");
const { openProposals, toErase } = await import("./proposals");
const { allowAnalysis, downloadRecordings } = await import("./recordings");

// 017 (US9): recordings another app sends: the event, the file in parts, and what follows.
const t = randomBytes(3).toString("hex");
const secret = `whsec_${randomBytes(32).toString("base64")}`;
const PART = 16 * 1024 * 1024;
let connectionId = "";
let me = "";
let st: Awaited<ReturnType<typeof sales>>;
let dir = "";
let server: Server;
let peerUrl = "";
const told: { type: string; data: Record<string, unknown> }[] = [];
const asked: { recordingId: string; file: string; offset: number }[] = [];
/** The files the other app has; `cut`: how many bytes it sends before the line drops. */
const files = new Map<string, Buffer>();
let cut: number | null = null;
let onFile: (() => Promise<unknown>) | null = null;

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const mp3 = (size: number) => Buffer.concat([Buffer.from("ID3"), randomBytes(size - 3)]);
async function send(type: string, data: object) {
  const id = randomUUID();
  const body = JSON.stringify({ id, type, version: 1, occurredAt: new Date().toISOString(), origin: "adtsunami", actor: { name: "Anna Reklamowa", email: "anna@firma.example" }, data });
  const at = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64");
  const response = await eventRoute(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${mac}`, "ocean-connection": connectionId, "x-forwarded-for": randomUUID() }, body }));
  return { status: response.status, body: await response.json() };
}
async function lead() {
  const n = randomUUID().slice(0, 8);
  const ref = { type: "lead", id: `lead-${n}` };
  const reply = await send("record.send", { ref, url: `${peerUrl}/leads/${n}`, person: { name: `Ewa Nagrana${n}`, email: `ewa.${n}@klient.example`, phone: null, company: null, title: null }, target: { pipelineId: st.id, stageId: st.lead, ownerId: me }, deal: { title: `Szansa ${n}`, amountMinor: null, currency: null }, attribution: null, answers: [], email: null });
  return { ref, personId: reply.body.result.person.id as string, dealId: reply.body.result.deal.id as string };
}
const words = { text: "Dzień dobry. Ile to kosztuje?", segments: [{ speaker: 1, start: 0, end: 2, text: "Dzień dobry." }, { speaker: 2, start: 2.5, end: 5, text: "Ile to kosztuje?" }] };
function recording(ref: object, bytes: Buffer, change: object = {}, facts: object = {}) {
  const id = randomUUID();
  files.set(`${id}:recording`, bytes);
  return { ref, recording: { id, fileName: "rozmowa\u202e.mp3", mime: "audio/mpeg", sizeBytes: bytes.length, durationMs: 5_000, sha256: sha(bytes), occurredAt: "2026-12-20T10:00:00Z", ...facts }, transcript: words, transcriptFile: null, summary: { summary: "Pytał o cenę.", agreements: ["Oferta"], nextSteps: [] }, ...change };
}
const entry = async (personId: string) => {
  const rows = await db.select().from(note).where(and(eq(note.personId, personId), eq(note.kind, "recording")));
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0] as (typeof rows)[0] & { received: ReceivedRecording };
};
const stored = async () => (await readdir(dir)).sort();
async function report() {
  told.length = 0;
  await deliverEvents();
  return told.map((e) => e.data);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hp-ocean-files-"));
  process.env.RECORDINGS_DIR = dir;
  st = await sales();
  const made = await createMember(`files.${t}@db-test.example`, "Filip Plikowy", `db-test-${t}${t}${t}`);
  if (!made.ok) throw new Error(made.error);
  me = made.userId;
  server = createServer((req, res) => {
    // Something else on a shared machine may look at a newly opened port.
    if (req.method !== "POST") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const input = JSON.parse(body);
      if (req.url?.endsWith("/events")) {
        told.push(input);
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "applied", result: {} }));
      }
      asked.push(input);
      await onFile?.();
      const file = files.get(`${input.recordingId}:${input.file}`);
      if (!file) return res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "not_found", message: "x" } }));
      const part = file.subarray(input.offset, input.offset + PART);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": part.length });
      if (cut === null) return res.end(part);
      res.write(part.subarray(0, cut), () => setTimeout(() => res.destroy(), 20));
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  peerUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.execute(sql`delete from note where kind = 'recording'; delete from ocean_proposal; delete from external_ref; delete from app_connection`);
  connectionId = randomUUID();
  await db.insert(appConnection).values({ id: connectionId, app: "adtsunami", baseUrl: peerUrl, state: "active", secretIn: encryptSecret(secret, `app_connection:${connectionId}:secret_in`), secretOut: encryptSecret(secret, `app_connection:${connectionId}:secret_out`) });
  for (const name of await stored()) await rm(join(dir, name));
  files.clear();
  asked.length = 0;
  cut = null;
  onFile = null;
  room.free = 50 * 1024 ** 3;
});

describe("a recording", () => {
  it("is an entry at once and a checked file later, in parts; the source hears where it is", async () => {
    const { ref, personId, dealId } = await lead();
    const bytes = mp3(PART + 1000);
    const data = recording(ref, bytes);
    expect(await send("recording.send", data)).toMatchObject({ status: 200, body: { status: "applied", result: {} } });
    const waiting = await entry(personId);
    expect(waiting).toMatchObject({ body: words.text, audioPath: null, durationMs: 5000, received: { dealId, fileName: "rozmowa.mp3", state: "waiting", sentBy: "Anna Reklamowa", summary: { summary: "Pytał o cenę." } }, diarization: { turns: [{ speaker: "speaker_0" }, { speaker: "speaker_1" }], labels: {} } });
    expect(await voiceAudio(waiting.id)).toBeNull();
    expect(await downloadRecordings()).toEqual({ ready: 1, failed: 0 });
    expect(asked.map((a) => a.offset)).toEqual([0, PART]);
    expect(await stored()).toEqual([`${waiting.id}.mp3`]);
    expect(sha(await readFile(join(dir, `${waiting.id}.mp3`)))).toBe(sha(bytes));
    expect(await voiceAudio(waiting.id)).toEqual({ path: `${waiting.id}.mp3`, mime: "audio/mpeg" });
    const said = { recordingId: data.recording.id, state: "stored", url: `http://localhost:3003/people/${personId}#note-${waiting.id}`, code: null };
    expect(await report()).toEqual([said]);
    // K36: again, as a new event: the same entry, no second fetch, said once more.
    await send("recording.send", data);
    expect(await downloadRecordings()).toEqual({ ready: 0, failed: 0 });
    expect(await report()).toEqual([said]);
    expect((await entry(personId)).id).toBe(waiting.id);
  });

  it("continues after the line drops, from the last whole part", async () => {
    const { ref, personId } = await lead();
    const bytes = mp3(PART + 5000);
    await send("recording.send", recording(ref, bytes));
    onFile = async () => void (cut = asked.length === 2 ? 1234 : null);
    expect(await downloadRecordings()).toEqual({ ready: 0, failed: 0 });
    expect((await entry(personId)).received).toMatchObject({ state: "waiting", error: "source_away" });
    expect((await readFile(join(dir, (await stored())[0]))).length).toBe(PART);
    // A daily cleanup in between spares it, however old.
    await utimes(join(dir, (await stored())[0]), new Date(0), new Date(0));
    await cleanupRecordings();
    onFile = null;
    cut = null;
    expect(await downloadRecordings()).toEqual({ ready: 1, failed: 0 });
    expect(asked.map((a) => a.offset)).toEqual([0, PART, PART]);
  });

  it("a long transcript comes as a second file", async () => {
    const { ref, personId } = await lead();
    const text = Buffer.from(JSON.stringify({ text: "Długa rozmowa", segments: null }));
    const data = recording(ref, mp3(500), { transcript: null, transcriptFile: { sizeBytes: text.length, sha256: sha(text) } });
    files.set(`${data.recording.id}:transcript`, text);
    await send("recording.send", data);
    expect(await downloadRecordings()).toEqual({ ready: 1, failed: 0 });
    expect(await entry(personId)).toMatchObject({ body: "Długa rozmowa", received: { state: "ready", transcriptFile: null } });

    const endless = Buffer.from(JSON.stringify({ text: "x", segments: Array.from({ length: 10_001 }, () => ({ speaker: null, start: 0, end: 0, text: "" })) }));
    const huge = recording((await lead()).ref, mp3(500), { transcript: null, transcriptFile: { sizeBytes: endless.length, sha256: sha(endless) } });
    files.set(`${huge.recording.id}:transcript`, endless);
    await send("recording.send", huge);
    expect(await downloadRecordings()).toEqual({ ready: 0, failed: 1 });
    expect(await report()).toContainEqual(expect.objectContaining({ recordingId: huge.recording.id, code: "too_large" }));
  });

  it("what is wrong with a file is final, said with its code, and leaves nothing on disk; sending again starts anew", async () => {
    const { ref, personId } = await lead();
    const good = mp3(400);
    const cases: [object, string][] = [
      [recording(ref, good, {}, { sha256: "0".repeat(64) }), "checksum_mismatch"],
      [recording(ref, Buffer.from("<html><script>alert(1)</script></html>")), "unsupported_type"],
      [recording(ref, good, {}, { sizeBytes: 300 }), "too_large"],
      [recording(ref, good, {}, { sizeBytes: 500 }), "checksum_mismatch"],
      [recording(ref, good), "source_missing"],
    ];
    files.delete(`${(cases[4][0] as { recording: { id: string } }).recording.id}:recording`);
    for (const [data, code] of cases) {
      await db.execute(sql`delete from note where kind = 'recording'; delete from ocean_outbox`);
      await send("recording.send", data);
      expect(await downloadRecordings(), code).toEqual({ ready: 0, failed: 1 });
      expect((await entry(personId)).received).toMatchObject({ state: "failed", error: code });
      expect(await report()).toMatchObject([{ state: "failed", code }]);
      expect(await stored()).toEqual([]);
    }
    const again = cases[4][0] as ReturnType<typeof recording>;
    files.set(`${again.recording.id}:recording`, good);
    await send("recording.send", again);
    expect(await downloadRecordings()).toEqual({ ready: 1, failed: 0 });
  });

  it("never fills the disk, waits for room for a day, and keeps to 5 GB a day", async () => {
    const { ref, personId } = await lead();
    await send("recording.send", recording(ref, mp3(400)));
    room.free = 1024 ** 3 + 399;
    expect(await downloadRecordings()).toEqual({ ready: 0, failed: 0 });
    expect(asked).toEqual([]);
    expect((await entry(personId)).received).toMatchObject({ state: "waiting", error: "no_space" });
    await db.execute(sql`update note set received = received || '{"askedAt":"2020-01-01T00:00:00.000Z"}' where kind = 'recording'`);
    // Two workers at a time, as in a deploy: one does it.
    const both = await Promise.all([downloadRecordings(), downloadRecordings()]);
    expect(both.map((r) => r.failed).sort()).toEqual([0, 1]);
    expect(await report()).toMatchObject([{ state: "failed", code: "no_space" }]);

    const others = [];
    for (let i = 0; i < 6; i++) others.push(await lead());
    // All at once, and each still counts once it failed.
    await Promise.all(others.map((o) => send("recording.send", recording(o.ref, mp3(400), {}, { sizeBytes: 1024 ** 3 }))));
    const states = await Promise.all(others.map(async (o) => (await entry(o.personId)).received.error));
    expect(states.filter((s) => s === "daily_limit")).toHaveLength(1);
    expect(await report()).toMatchObject([{ state: "failed", code: "daily_limit" }]);
  });

  it("only for a lead of this connection that is still here, and for one lead only", async () => {
    const { ref, personId } = await lead();
    const other = await lead();
    const data = recording(ref, mp3(400), {}, { sha256: "0".repeat(64) });
    await send("recording.send", data);
    await downloadRecordings();
    expect((await send("recording.send", { ...data, ref: other.ref })).body.error.code).toBe("invalid");
    await db.execute(sql`delete from note where kind = 'recording'`);
    expect((await send("recording.send", recording({ type: "lead", id: "nobody" }, mp3(400)))).body.error.code).toBe("not_found");
    expect((await send("recording.send", recording({ type: "contact", id: ref.id }, mp3(400)))).status).toBe(400);
    await deletePerson(personId);
    expect((await send("recording.send", recording(ref, mp3(400)))).body.error.code).toBe("erased_here");
  });
});

describe("what is gone", () => {
  it("deleted during the download, with its person or alone: no file stays, and it does not come back", async () => {
    for (const how of ["entry", "person"] as const) {
      const { ref, personId } = await lead();
      const data = recording(ref, mp3(PART + 10));
      await send("recording.send", data);
      const { id } = await entry(personId);
      onFile = async () => void (asked.length % 2 === 0 && (await (how === "entry" ? deleteReceived(id) : deletePerson(personId))));
      asked.length = 0;
      await downloadRecordings();
      onFile = null;
      await cleanupRecordings(new Date(Date.now() + 2 * 3_600_000));
      expect(await stored(), how).toEqual([]);
      expect(await report()).toEqual(expect.arrayContaining([{ scope: "recording", ref: { type: "recording", id }, peer: { type: "recording", id: data.recording.id } }]));
      expect((await send("recording.send", data)).body.error.code).toBe("erased_here");
    }
  });

  it("the time recordings are kept for takes the file, not the words; it is not fetched again", async () => {
    const { ref, personId } = await lead();
    const data = recording(ref, mp3(400));
    await send("recording.send", data);
    await downloadRecordings();
    await cleanupRecordings(new Date(Date.now() + 31 * 86_400_000));
    expect(await stored()).toEqual([]);
    expect(await entry(personId)).toMatchObject({ body: words.text, transcriptStatus: null, transcriptError: null, audioDeletedAt: expect.any(Date) });
    await send("recording.send", data);
    expect(await downloadRecordings()).toEqual({ ready: 0, failed: 0 });
  });

  it("deleted in the source: a member decides, and nothing goes back", async () => {
    const { ref, personId } = await lead();
    const data = recording(ref, mp3(400));
    await send("recording.send", data);
    await downloadRecordings();
    await report();
    const erased = { scope: "recording", ref: { type: "recording", id: data.recording.id }, peer: null };
    await send("record.erased", erased);
    await send("record.erased", erased);
    const { id } = await entry(personId);
    const { items } = await openProposals();
    expect(items).toMatchObject([{ app: "ADTsunami", what: "recording", name: "rozmowa.mp3", href: `/people/${personId}#note-${id}` }]);
    expect(await toErase(items[0].id)).toEqual({ what: "recording", id });
    expect(await deleteReceived(id, [], (tx) => decideErasure(tx, me, items[0].id))).toBe(true);
    expect(await stored()).toEqual([]);
    expect(await report()).toEqual([]);
    expect(await db.select().from(oceanProposal)).toMatchObject([{ state: "approved", decidedById: me }]);
    // K37: one that overtakes its recording.
    const late = recording(ref, mp3(400));
    await send("record.erased", { ...erased, ref: { type: "recording", id: late.recording.id } });
    expect((await send("recording.send", late)).body.error.code).toBe("erased_here");
  });

  it("the person deleted in the source: deleting them here takes the recordings, and nothing goes back about either", async () => {
    const { ref, personId } = await lead();
    await send("recording.send", recording(ref, mp3(400)));
    await downloadRecordings();
    await report();
    await send("record.erased", { scope: "person", ref, peer: null });
    await deletePerson(personId);
    expect(await stored()).toEqual([]);
    expect(await db.select().from(oceanOutbox).where(eq(oceanOutbox.state, "pending"))).toEqual([]);
    expect(await db.$count(externalRef, sql`${externalRef.erasedAt} is null and ${externalRef.localType} <> 'deal'`)).toBe(0);
  });
});

it("analyses read a received conversation only after a member allows it, and never start by themselves (FR-048)", async () => {
  const { ref, personId, dealId } = await lead();
  await send("recording.send", recording(ref, mp3(400)));
  await downloadRecordings();
  const { id } = await entry(personId);
  const subject = { type: "deal" as const, id: dealId };
  expect((await gatherSources(subject))!.sources).toEqual([]);
  expect(await hasNewNotes(subject)).toBe(false);
  expect(await allowAnalysis({ id: me, name: "Filip" }, id)).toBe(true);
  expect(await allowAnalysis({ id: randomUUID(), name: "Ktoś" }, id)).toBe(false);
  expect((await entry(personId)).received).toMatchObject({ aiAllowedById: me, aiAllowedBy: "Filip" });
  expect((await gatherSources(subject))!.sources).toMatchObject([{ id, type: "recording", text: "[1] Speaker 1: Dzień dobry.\n[2] Speaker 2: Ile to kosztuje?" }]);
  expect(await hasNewNotes(subject)).toBe(true);
  expect(await dueAnalyses(new Date(Date.now() + 600_000))).not.toContain(dealId);
});
