import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appSetting, note, user } from "@/db/schema";
import { saveFunctions, saveKey } from "@/lib/ai/settings";
import { DEFAULT_FUNCTIONS } from "@/lib/ai/models";
import { db } from "@/lib/db";
import { listNotes } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { createMember } from "@/lib/team";
import {
  assignVoiceNote,
  cleanupRecordings,
  createVoiceNote,
  deleteVoiceNote,
  recordingRetention,
  retryTranscription,
  saveRecordingRetention,
  transcribeVoiceNote,
  resumeTranscriptions,
  voiceAudio,
  voiceInbox,
} from "@/lib/voice-notes";

// Instance-wide settings the local stack's e2e runs may have saved: put them back afterwards.
const NAMES = ["openrouter", "elevenlabs", "ai_functions", "recording_retention"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
let dir = "";
let actor = "";
let personId = "";
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...randomBytes(64)]);
const audio = { bytes: WEBM, mime: "audio/webm" as const, ext: "webm" };
const upload = (parent: { personId: string } | null = null) => createVoiceNote({ clientId: randomUUID(), parent, authorId: actor, audio, durationMs: 4_000 });
const files = () => readdir(dir);
const row = async (id: string) => (await db.select().from(note).where(eq(note.id, id)))[0];
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hp-recordings-"));
  process.env.RECORDINGS_DIR = dir;
  const member = await createMember(`voice.${randomBytes(4).toString("hex")}@db-test.example`, "Speaker", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
  const created = await createPerson(actor, { firstName: "Łucja", lastName: `Głos${randomBytes(2).toString("hex")}`, email: null, phone: null, title: null, companyId: null });
  if (!created.ok) throw new Error(created.error);
  personId = created.id;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(note).where(eq(note.authorId, actor));
  await deletePerson(personId);
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

describe("voice notes", () => {
  it("an upload repeated with the same client id stores one note and one file", async () => {
    const clientId = randomUUID();
    const input = { clientId, parent: { personId }, authorId: actor, audio, durationMs: 4_000 };
    const [first, second] = await Promise.all([createVoiceNote(input), createVoiceNote(input)]);
    const again = await createVoiceNote(input);
    expect(new Set([first.id, second.id, again.id]).size).toBe(1);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    expect(again.created).toBe(false);
    expect((await files()).filter((f) => f.startsWith(first.id))).toEqual([`${first.id}.webm`]);
    expect((await files()).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const [listed] = await listNotes({ personId });
    expect(listed).toMatchObject({ id: first.id, kind: "voice", body: null, durationMs: 4_000, transcriptStatus: "pending", authorName: "Speaker" });
    expect(await voiceAudio(first.id)).toEqual({ path: `${first.id}.webm`, mime: "audio/webm" });
  });

  it("a note without a record waits in the inbox until assigned; a deleted record sends it there too", async () => {
    const { id } = await upload();
    expect((await voiceInbox()).map((n) => n.id)).toContain(id);
    expect(await assignVoiceNote(id, { personId: randomUUID() })).toBe(false);
    expect(await assignVoiceNote(id, { personId })).toBe(true);
    expect((await voiceInbox()).map((n) => n.id)).not.toContain(id);
    expect((await listNotes({ personId })).map((n) => n.id)).toContain(id);
    // Assigned once: not moved again from here.
    expect(await assignVoiceNote(id, { personId })).toBe(false);

    const gone = await upload({ personId: randomUUID() });
    expect(gone.created).toBe(true);
    expect(await row(gone.id)).toMatchObject({ personId: null, companyId: null, dealId: null });
    // A typed note still needs exactly one record.
    await expect(db.insert(note).values({ body: "x", authorId: actor })).rejects.toThrow();
  });

  it("deleting a person deletes their voice notes' files right after", async () => {
    const other = await createPerson(actor, { firstName: "Gone", lastName: null, email: null, phone: null, title: null, companyId: null });
    if (!other.ok) throw new Error(other.error);
    const { id } = await upload({ personId: other.id });
    expect(await files()).toContain(`${id}.webm`);
    expect(await deletePerson(other.id)).toBe(true);
    expect(await files()).not.toContain(`${id}.webm`);
    expect(await row(id)).toBeUndefined();
  });

  it("keeps the device's recording time, but never in the future or before the retention window", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000);
    const recordedAt = async (at: Date) => (await row((await createVoiceNote({ clientId: randomUUID(), parent: { personId }, authorId: actor, audio, durationMs: 1_000, recordedAt: at })).id)).recordedAt!;
    expect(await recordedAt(hourAgo)).toEqual(hourAgo);
    expect((await recordedAt(new Date(Date.now() + 86_400_000))).getTime()).toBeLessThanOrEqual(Date.now());
    // 30 days by default.
    expect(Date.now() - (await recordedAt(new Date(0))).getTime()).toBeLessThan(30 * 86_400_000 + 60_000);
    // An upload without it (an older app version) falls back to the upload time later.
    expect((await row((await upload()).id)).recordedAt).toBeNull();
  });

  it("deleting a voice note deletes its file at once", async () => {
    const { id } = await upload();
    expect(await files()).toContain(`${id}.webm`);
    expect(await deleteVoiceNote(id)).toBe(true);
    expect(await files()).not.toContain(`${id}.webm`);
    expect(await row(id)).toBeUndefined();
    expect(await deleteVoiceNote(id)).toBe(false);
  });
});

describe("transcription job", () => {
  it("waits without a provider, then transcribes in the author's language with recent names as keyterms", async () => {
    const { id } = await upload({ personId });
    expect(await transcribeVoiceNote(id)).toBe("waiting_provider");
    expect((await row(id)).transcriptStatus).toBe("waiting_provider");
    expect(await resumeTranscriptions()).toContain(id);

    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer([{ model_id: "scribe_v3" }]));
    expect(await saveKey("elevenlabs", "xi-db-test-key-0000", actor)).toEqual({ ok: true });
    await saveFunctions(DEFAULT_FUNCTIONS, actor);
    await db.update(user).set({ locale: "en" }).where(eq(user.id, actor));
    fetch.mockResolvedValueOnce(answer({ text: "Call Łucja on Monday.", language_code: "eng", audio_duration_secs: 4.5, transcription_id: "tr_db" })).mockResolvedValueOnce(answer({}));
    expect(await transcribeVoiceNote(id)).toBe("done");
    const form = fetch.mock.calls[1][1]?.body as FormData;
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/v1\/speech-to-text$/);
    expect(form.get("language_code")).toBe("en");
    expect(form.getAll("keyterms")).toContainEqual(expect.stringMatching(/^Łucja Głos/));
    expect(await row(id)).toMatchObject({ body: "Call Łucja on Monday.", transcriptStatus: "done", durationMs: 4_500, attempts: 1, transcriptError: null, extractionStatus: "pending" });
    // Saved here first, then deleted from the provider's history.
    expect(String(fetch.mock.calls[2][0])).toMatch(/\/v1\/speech-to-text\/transcripts\/tr_db$/);
    expect(fetch.mock.calls[2][1]?.method).toBe("DELETE");
    expect(await resumeTranscriptions()).not.toContain(id);
    // A second run of the same job changes nothing and calls nobody.
    expect(await transcribeVoiceNote(id)).toBe("skipped");
    expect(fetch).toHaveBeenCalledTimes(3);
    await db.update(user).set({ locale: null }).where(eq(user.id, actor));
  });

  it("a refused request fails at once with its code; Retry starts again", async () => {
    const { id } = await upload({ personId });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ detail: { status: "invalid_api_key" } }, 401)).mockResolvedValueOnce(answer({ text: "Tak." }));
    expect(await transcribeVoiceNote(id)).toBe("failed");
    expect(await row(id)).toMatchObject({ transcriptStatus: "failed", transcriptError: "invalid_key", attempts: 1 });
    expect((await voiceInbox()).map((n) => n.id)).toContain(id);
    expect(await retryTranscription(id)).toBe(true);
    expect(await retryTranscription(id)).toBe(false);
    expect(await row(id)).toMatchObject({ transcriptStatus: "pending", transcriptError: null, attempts: 0 });
    expect(await transcribeVoiceNote(id)).toBe("done");
    expect((await row(id)).body).toBe("Tak.");
  });

  it("a passing failure is retried (the job throws) and fails for good after 3 attempts", async () => {
    const { id } = await upload({ personId });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => answer({}, 503));
    await expect(transcribeVoiceNote(id)).rejects.toThrow("http_503");
    expect(await row(id)).toMatchObject({ transcriptStatus: "pending", transcriptError: "http_503", attempts: 1 });
    await expect(transcribeVoiceNote(id)).rejects.toThrow("http_503");
    expect(await transcribeVoiceNote(id)).toBe("failed");
    expect(await row(id)).toMatchObject({ transcriptStatus: "failed", transcriptError: "http_503", attempts: 3 });
  });
});

describe("retention", () => {
  it("defaults to 30 days; the cleanup deletes old audio of every note, keeps transcripts and removes stray files", async () => {
    expect((await recordingRetention()).days).toBe(30);
    const done = await upload({ personId });
    const waiting = await upload({ personId });
    const recent = await upload({ personId });
    await db.update(note).set({ transcriptStatus: "done", body: "Kept text" }).where(inArray(note.id, [done.id, recent.id]));
    const old = new Date(Date.now() - 31 * 86_400_000);
    await db.update(note).set({ createdAt: old }).where(inArray(note.id, [done.id, waiting.id]));
    const stray = `${randomUUID()}.ogg`;
    await writeFile(join(dir, stray), "x");
    await utimes(join(dir, stray), old, old);

    // Keep forever: no audio expires, but files without a note still go.
    await saveRecordingRetention(null, actor);
    const forever = await cleanupRecordings();
    expect(forever.expired).toBe(0);
    expect(forever.stray).toBeGreaterThanOrEqual(1);
    expect(await files()).toContain(`${done.id}.webm`);
    await saveRecordingRetention(30, actor);
    expect((await cleanupRecordings()).expired).toBeGreaterThanOrEqual(1);
    const left = await files();
    expect(left).not.toContain(`${done.id}.webm`);
    expect(left).not.toContain(stray);
    expect(left).not.toContain(`${waiting.id}.webm`);
    expect(left).toContain(`${recent.id}.webm`);
    expect(await row(done.id)).toMatchObject({ body: "Kept text", transcriptStatus: "done", audioDeletedAt: expect.any(Date) });
    // Not transcribed within the retention: it can never be now.
    expect(await row(waiting.id)).toMatchObject({ transcriptStatus: "failed", transcriptError: "audio_missing", audioDeletedAt: expect.any(Date) });
    expect(await voiceAudio(done.id)).toBeNull();
    expect(await retryTranscription(done.id)).toBe(false);
  });
});
