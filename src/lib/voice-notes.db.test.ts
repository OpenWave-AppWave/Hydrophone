import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appSetting, note, transcribedTime, user } from "@/db/schema";
import { saveFunctions, saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { DEFAULT_FUNCTIONS } from "@/lib/ai/models";
import { createCompany } from "@/lib/companies";
import { dealInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal, deleteDeal } from "@/lib/deals";
import { saveSpeakerLabels, speakerChoices } from "@/lib/insights/labels";
import { RECORDING_NOTICE_VERSION } from "@/lib/insights/schema";
import { listNotes } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { receiveAudio } from "@/lib/recordings";
import { createMember } from "@/lib/team";
import { warsawToday } from "@/lib/warsaw";
import { sales } from "@/test/sales";
import {
  assignVoiceNote,
  cleanupRecordings,
  createVoiceNote,
  deleteVoiceNote,
  ParentGone,
  recordingBytesToday,
  recordingRetention,
  retryTranscription,
  saveRecordingRetention,
  TRANSCRIBED_PER_DAY,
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
const upload = (parent: Parameters<typeof createVoiceNote>[0]["parent"] = null) => createVoiceNote({ clientId: randomUUID(), parent, authorId: actor, audio, durationMs: 4_000 });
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

  it("a note without a record waits in the inbox until assigned; a deleted company sends it there too, a deleted person refuses it", async () => {
    const { id } = await upload();
    expect((await voiceInbox()).map((n) => n.id)).toContain(id);
    expect(await assignVoiceNote(id, { personId: randomUUID() })).toBe(false);
    expect(await assignVoiceNote(id, { personId })).toBe(true);
    expect((await voiceInbox()).map((n) => n.id)).not.toContain(id);
    expect((await listNotes({ personId })).map((n) => n.id)).toContain(id);
    // Assigned once: not moved again from here.
    expect(await assignVoiceNote(id, { personId })).toBe(false);

    await expect(upload({ personId: randomUUID() })).rejects.toBeInstanceOf(ParentGone);
    const gone = await upload({ companyId: randomUUID() });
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
    expect(await deleteVoiceNote(id)).toEqual({ purged: [] });
    expect(await files()).not.toContain(`${id}.webm`);
    expect(await row(id)).toBeUndefined();
    expect(await deleteVoiceNote(id)).toBeNull();
    // The device that never got the answer sends it again: taken, and not brought back.
    const clientId = randomUUID();
    const send = () => createVoiceNote({ clientId, parent: { personId }, authorId: actor, audio, durationMs: 1_000 });
    const first = await send();
    await deleteVoiceNote(first.id);
    expect(await send()).toEqual({ id: clientId, created: false, live: false });
    expect(await db.$count(note, eq(note.clientId, clientId))).toBe(0);
  });
});

describe("transcription job", () => {
  it("waits without a provider, then transcribes in the author's language with recent names as keyterms", async () => {
    const { id } = await upload({ personId });
    expect(await transcribeVoiceNote(id)).toBe("waiting_provider");
    expect((await row(id)).transcriptStatus).toBe("waiting_provider");
    expect(await resumeTranscriptions()).toContainEqual({ id, conversation: false });

    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer([{ model_id: "scribe_v3" }]));
    expect(await saveKey("elevenlabs", "xi-db-test-key-0000", await signedIn(actor))).toEqual({ ok: true });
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
    expect((await resumeTranscriptions()).map((n) => n.id)).not.toContain(id);
    // A second run of the same job changes nothing and calls nobody.
    expect(await transcribeVoiceNote(id)).toBe("skipped");
    expect(fetch).toHaveBeenCalledTimes(3);
    await db.update(user).set({ locale: null }).where(eq(user.id, actor));
  });

  it("counts the time the provider billed per member and day; over 10 hours nothing more is sent, and a deletion gives none back", async () => {
    const day = warsawToday(new Date());
    const seconds = async () => (await db.select({ s: transcribedTime.seconds }).from(transcribedTime).where(eq(transcribedTime.memberId, actor)))[0]?.s;
    await db.delete(transcribedTime).where(eq(transcribedTime.memberId, actor));
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ text: "Długo.", audio_duration_secs: TRANSCRIBED_PER_DAY - 1 })).mockResolvedValueOnce(answer({ text: "Bez długości." }));
    const first = await upload({ personId });
    expect(await transcribeVoiceNote(first.id)).toBe("done");
    expect(await seconds()).toBe(TRANSCRIBED_PER_DAY - 1);
    await deleteVoiceNote(first.id);
    // One more may start; its answer names no duration, so the browser's 4 s count.
    expect(await transcribeVoiceNote((await upload({ personId })).id)).toBe("done");
    expect(await seconds()).toBe(TRANSCRIBED_PER_DAY + 3);
    const { id } = await upload({ personId });
    expect(await transcribeVoiceNote(id)).toBe("failed");
    expect(await row(id)).toMatchObject({ transcriptStatus: "failed", transcriptError: "minutes_used_up", attempts: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
    // Yesterday's time does not count.
    await db.update(transcribedTime).set({ day: "2020-01-01" }).where(and(eq(transcribedTime.memberId, actor), eq(transcribedTime.day, day)));
    fetch.mockResolvedValueOnce(answer({ text: "Tak.", audio_duration_secs: 2 }));
    await retryTranscription(id);
    expect(await transcribeVoiceNote(id)).toBe("done");
    // An answer nobody could read was perhaps paid for: the browser's 4 s count.
    fetch.mockResolvedValueOnce(answer("no transcript"));
    expect(await transcribeVoiceNote((await upload({ personId })).id)).toBe("failed");
    expect((await db.select({ s: transcribedTime.seconds }).from(transcribedTime).where(and(eq(transcribedTime.memberId, actor), eq(transcribedTime.day, day))))[0].s).toBe(6);
  });

  it("a refused request fails at once with its code; Retry starts again", async () => {
    const { id } = await upload({ personId });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer({ detail: { status: "invalid_api_key" } }, 401)).mockResolvedValueOnce(answer({ text: "Tak." }));
    expect(await transcribeVoiceNote(id)).toBe("failed");
    expect(await row(id)).toMatchObject({ transcriptStatus: "failed", transcriptError: "invalid_key", attempts: 1 });
    expect((await voiceInbox()).map((n) => n.id)).toContain(id);
    expect(await retryTranscription(id)).toEqual({ id, conversation: false });
    expect(await retryTranscription(id)).toBeNull();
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
    expect(await retryTranscription(done.id)).toBeNull();
  });
});

describe("recordings of whole conversations (012)", () => {
  const stream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  const record = async (parent: { personId: string } | { dealId: string }) => {
    const { temp } = await receiveAudio(stream(WEBM), 1_000);
    return createVoiceNote({ clientId: randomUUID(), parent, authorId: actor, audio: { temp, mime: "audio/webm", ext: "webm" }, durationMs: 60_000, notice: RECORDING_NOTICE_VERSION });
  };
  const words = [
    { text: "Dzień", start: 0, end: 0.3, type: "word", speaker_id: "speaker_0" },
    { text: "dobry.", start: 0.3, end: 0.6, type: "word", speaker_id: "speaker_0" },
    { text: "Budżet", start: 1, end: 1.4, type: "word", speaker_id: "speaker_1" },
    { text: "mamy.", start: 1.4, end: 1.8, type: "word", speaker_id: "speaker_1" },
  ];
  const functions = (stt: { provider: "openrouter" | "elevenlabs"; model: string }) => saveFunctions({ ...DEFAULT_FUNCTIONS, stt }, actor);

  it("is never put into the Voice inbox: a missing record refuses it and removes its file", async () => {
    await expect(record({ dealId: randomUUID() })).rejects.toBeInstanceOf(ParentGone);
    expect((await files()).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const kept = await record({ personId });
    expect(await row(kept.id)).toMatchObject({ noticeVersion: RECORDING_NOTICE_VERSION, personId, transcriptStatus: "pending" });
    expect(await files()).toContain(`${kept.id}.webm`);
  });

  it("goes only to the chosen transcription function, and only one that separates speakers", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(answer([{ model_id: "scribe_v3" }])).mockResolvedValueOnce(answer({ data: { limit: null, usage: 0 } }));
    expect(await saveKey("elevenlabs", "xi-db-test-key-0000", await signedIn(actor))).toEqual({ ok: true });
    expect(await saveKey("openrouter", "sk-or-db-test-0000", await signedIn(actor))).toEqual({ ok: true });
    const { id } = await record({ personId });

    // OpenRouter with a model that cannot diarize: it waits, although an ElevenLabs key is saved (never used silently).
    await functions({ provider: "openrouter", model: "openai/whisper-1" });
    fetch.mockResolvedValueOnce(answer({ id: "openai/whisper-1", output_modalities: [{ supported_parameters: { keyterms: {} } }] }));
    expect(await transcribeVoiceNote(id)).toBe("waiting_provider");
    expect(await row(id)).toMatchObject({ transcriptStatus: "waiting_provider", transcriptError: "needs_elevenlabs", attempts: 0 });
    expect(fetch.mock.calls.slice(2).map(([url]) => String(url))).toEqual(["https://openrouter.ai/api/v1/audio/transcriptions/models/openai/whisper-1"]);

    // Switched to ElevenLabs: queued again on its own queue and transcribed with speakers; no extraction by itself.
    await functions({ provider: "elevenlabs", model: "scribe_v3" });
    expect(await resumeTranscriptions()).toContainEqual({ id, conversation: true });
    fetch.mockResolvedValueOnce(answer({ text: "Dzień dobry. Budżet mamy.", audio_duration_secs: 1.8, transcription_id: "tr_conv", words })).mockResolvedValueOnce(answer({}));
    expect(await transcribeVoiceNote(id)).toBe("done");
    const form = fetch.mock.calls.at(-2)![1]?.body as FormData;
    expect([form.get("diarize"), form.get("timestamps_granularity"), form.has("use_speaker_library")]).toEqual(["true", "word", false]);
    expect(await row(id)).toMatchObject({
      body: "Dzień dobry. Budżet mamy.",
      transcriptStatus: "done",
      extractionStatus: "none",
      durationMs: 1_800,
      diarization: {
        turns: [
          { speaker: "speaker_0", start: 0, end: 0.6, text: "Dzień dobry." },
          { speaker: "speaker_1", start: 1, end: 1.8, text: "Budżet mamy." },
        ],
        labels: {},
      },
    });
  });

  it("OpenRouter transcribes it when its model separates speakers", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(answer({ id: "elevenlabs/scribe-v2", output_modalities: [{ supported_parameters: { diarize: { type: "boolean" } } }] }))
      .mockResolvedValueOnce(answer({ text: "Tak. Nie.", words: [{ word: "Tak.", start: 0, end: 0.2, speaker: 0 }, { word: "Nie.", start: 0.5, end: 0.7, speaker: 1 }] }));
    await functions({ provider: "openrouter", model: "elevenlabs/scribe-v2" });
    const { id } = await record({ personId });
    expect(await transcribeVoiceNote(id)).toBe("done");
    expect((await row(id)).diarization?.turns.map((t) => t.speaker)).toEqual(["speaker_0", "speaker_1"]);
    await functions({ provider: "elevenlabs", model: "scribe_v3" });
  });

  it("retention deletes the audio and keeps the turns", async () => {
    const { id } = await record({ personId });
    const diarization = { turns: [{ speaker: "speaker_0", start: 0, end: 1, text: "Zostaje." }], labels: {} };
    await db.update(note).set({ transcriptStatus: "done", body: "Zostaje.", diarization, createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(note.id, id));
    await cleanupRecordings();
    expect(await row(id)).toMatchObject({ audioDeletedAt: expect.any(Date), body: "Zostaje.", diarization });
    expect(await files()).not.toContain(`${id}.webm`);
  });

  it("counts today's recordings for the daily quota, not yesterday's or deleted audio", async () => {
    const before = await recordingBytesToday(actor);
    const today = await record({ personId });
    const yesterday = await record({ personId });
    await db.update(note).set({ createdAt: new Date(Date.now() - 86_400_000 - 60_000) }).where(eq(note.id, yesterday.id));
    expect(await recordingBytesToday(actor)).toBe(before + WEBM.length);
    await deleteVoiceNote(today.id);
    expect(await recordingBytesToday(actor)).toBe(before);
  });

  it("labels: speakers from the turns, people offered for the record only, roles from the list", async () => {
    const companyId = await createCompany(actor, { name: `Labels ${randomBytes(2).toString("hex")}`, website: null, phone: null, city: null });
    const make = async (firstName: string, company: string | null) => {
      const p = await createPerson(actor, { firstName, lastName: "Etykieta", email: null, phone: null, title: null, companyId: company });
      if (!p.ok) throw new Error(p.error);
      return p.id;
    };
    const [contact, colleague, stranger] = [await make("Jan", companyId), await make("Ewa", companyId), await make("Obcy", null)];
    const st = await sales();
    const d = await createDeal(actor, dealInput.parse({ title: "Etykiety", amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: "", companyId, personId: contact, expectedClose: "", lostReason: "" }));
    if (!d.ok) throw new Error(d.error);
    const { id } = await record({ dealId: d.id });
    const turns = [
      { speaker: "speaker_0", start: 0, end: 1, text: "a" },
      { speaker: "speaker_1", start: 1, end: 2, text: "b" },
    ];
    await db.update(note).set({ transcriptStatus: "done", body: "a b", diarization: { turns, labels: {} } }).where(eq(note.id, id));

    expect((await speakerChoices({ dealId: d.id, personId: null })).map((c) => c.id)).toEqual([contact, colleague]);
    expect(await saveSpeakerLabels(id, { speaker_7: { role: "member" } })).toEqual({ ok: false, error: "invalid" });
    expect(await saveSpeakerLabels(id, { speaker_1: { role: "client", personId: stranger } })).toEqual({ ok: false, error: "invalid" });
    expect(await saveSpeakerLabels(id, { speaker_1: { role: "member", personId: contact } })).toEqual({ ok: false, error: "invalid" });
    expect(await saveSpeakerLabels(randomUUID(), { speaker_1: { role: "member" } })).toEqual({ ok: false, error: "not_found" });
    const labels = { speaker_0: { role: "member" as const }, speaker_1: { role: "client" as const, personId: colleague } };
    expect(await saveSpeakerLabels(id, labels)).toEqual({ ok: true, subject: { type: "deal", id: d.id } });
    expect((await row(id)).diarization).toEqual({ turns, labels });
    // Saved again unchanged: nothing to analyse again.
    expect(await saveSpeakerLabels(id, { speaker_1: { role: "client", personId: colleague }, speaker_0: { role: "member" } })).toEqual({ ok: true, subject: null });
    await deleteDeal(d.id);
    await Promise.all([contact, colleague, stranger].map((p) => deletePerson(p)));
  });
});
