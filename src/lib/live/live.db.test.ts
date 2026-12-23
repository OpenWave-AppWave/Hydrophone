import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountEvent, appSetting, company, deal, liveSession, note, person, task, user, voiceProposal } from "@/db/schema";
import { saveFunctions, saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { db } from "@/lib/db";
import type { Ref } from "@/lib/live/intent";
import { mintLive } from "@/lib/live/mint";
import { runQuestion } from "@/lib/live/queries";
import { endSession, newState, remember, takeFinal } from "@/lib/live/sessions";
import { HISTORY_UNVERIFIED, LIVE_DEFAULT_MINUTES, liveMinutes, liveVoiceSetting, saveLiveVoiceSetting, secondsUsedToday } from "@/lib/live/settings";
import { createMember } from "@/lib/team";
import { createVoiceNote } from "@/lib/voice-notes";
import { hashTicket } from "@/relay/ticket";
import { type Sales, sales } from "@/test/sales";

const NAMES = ["openrouter", "elevenlabs", "ai_functions", "live_voice"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
const members: string[] = [];
const t = randomBytes(3).toString("hex");
let dir = "";
let st: Sales;
const noParent = { personId: null, companyId: null, dealId: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function member(label: string, locale: string | null = null) {
  const created = await createMember(`live.${label}.${t}@db-test.example`, `Live ${label}`, `db-test-${randomBytes(8).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  members.push(created.userId);
  if (locale) await db.update(user).set({ locale }).where(eq(user.id, created.userId));
  return created.userId;
}
const session = (memberId: string, values: Partial<typeof liveSession.$inferInsert>) =>
  db.insert(liveSession).values({ memberId, reservedSeconds: 600, transport: "relay", language: "pl", ...values }).returning({ id: liveSession.id });

/** The speech function on a provider with a key (checked through a mocked provider). */
async function speech(provider: "openrouter" | "elevenlabs", key: string, actor: string) {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(provider === "openrouter" ? json({ data: { limit: null, usage: 0 } }) : json([{ model_id: "scribe_v3" }]));
  expect(await saveKey(provider, key, await signedIn(actor))).toEqual({ ok: true });
  vi.restoreAllMocks();
  await saveFunctions({ llm: { provider: "openrouter", model: "google/gemini-3.8-flash" }, stt: { provider, model: provider === "openrouter" ? "elevenlabs/scribe-v2" : "scribe_v3" }, tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" } }, actor);
}
/** OpenRouter's ZDR list, with or without the live model; other requests fail. */
const zdrList = (listed: boolean) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    // Not listed: only another provider's endpoint of the model is (the relay allows ElevenLabs' own only).
    String(url).endsWith("/endpoints/zdr") ? json({ data: [{ model_id: "x/y", provider_name: "ElevenLabs" }, { model_id: "elevenlabs/scribe-v3-live", provider_name: listed ? "ElevenLabs" : "Other" }] }) : json({}, 500),
  );

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hp-live-"));
  process.env.RECORDINGS_DIR = dir;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  st = await sales();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
});

afterAll(async () => {
  await db.delete(note).where(inArray(note.authorId, members));
  await db.delete(task).where(inArray(task.createdById, members));
  await db.delete(deal).where(inArray(deal.createdById, members));
  await db.delete(person).where(inArray(person.createdById, members));
  await db.delete(company).where(inArray(company.createdById, members));
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

describe("live voice setting", () => {
  it("without a row follows the T001 gate: 60 on the relay path, 0 with the history notice on ElevenLabs", async () => {
    const setting = await liveVoiceSetting();
    expect(setting.minutesPerDay).toBeNull();
    expect(liveMinutes(setting, "relay")).toBe(LIVE_DEFAULT_MINUTES.relay);
    expect(liveMinutes(setting, "elevenlabs")).toBe(0);
    expect(HISTORY_UNVERIFIED).toBe(true);
  });

  it("a saved value overrides the default and is audited with who changed it", async () => {
    const actor = await member("setting");
    await saveLiveVoiceSetting({ minutesPerDay: 15, allowNonZdr: true }, actor);
    const setting = await liveVoiceSetting();
    expect(setting).toMatchObject({ minutesPerDay: 15, allowNonZdr: true, updatedBy: "Live setting" });
    expect(liveMinutes(setting, "elevenlabs")).toBe(15);
    const [event] = await db.select().from(accountEvent).where(and(eq(accountEvent.actorId, actor), eq(accountEvent.type, "live_voice_saved")));
    expect(event.detail).toBe("15 min/day, without confirmed ZDR");
  });
});

describe("usage per Warsaw day (FR-019)", () => {
  it("counts sessions since Warsaw midnight: measured, else charged, else min(reserved, last activity − start + 60 s)", async () => {
    const id = await member("usage");
    const now = new Date("2026-12-18T12:00:00Z");
    // 23:30 UTC on the 17th is already the 18th in Warsaw; 22:59 is the day before.
    await session(id, { startedAt: new Date("2026-12-17T22:59:00Z"), chargedSeconds: 500 });
    await session(id, { startedAt: new Date("2026-12-17T23:30:00Z"), chargedSeconds: 40 });
    await session(id, { startedAt: new Date("2026-12-18T08:00:00Z"), measuredSeconds: 25 });
    await session(id, { startedAt: new Date("2026-12-18T09:00:00Z"), measuredSeconds: 25, chargedSeconds: 30 });
    // Unfinished: 20 s of activity + 60 s; and one whose activity ran past its reservation.
    await session(id, { startedAt: new Date("2026-12-18T10:00:00Z"), lastSeenAt: new Date("2026-12-18T10:00:20Z") });
    await session(id, { startedAt: new Date("2026-12-18T11:00:00Z"), lastSeenAt: new Date("2026-12-18T11:30:00Z"), reservedSeconds: 90 });
    expect(await secondsUsedToday(id, now)).toBe(40 + 25 + 25 + 80 + 90);
  });
});

describe("mintLive", () => {
  it("refuses at 0 minutes and when today's minutes are used up, without minting", async () => {
    const id = await member("refused");
    await speech("openrouter", `sk-or-live-refused-${t}`, id);
    await saveLiveVoiceSetting({ minutesPerDay: 0 }, id);
    const fetch = zdrList(true);
    expect(await mintLive({ id }, noParent)).toEqual({ ok: false, error: "live_off" });
    await saveLiveVoiceSetting({ minutesPerDay: 1 }, id);
    await session(id, { chargedSeconds: 56 });
    expect(await mintLive({ id }, noParent)).toEqual({ ok: false, error: "live_used_up" });
    // Nothing minted: the only provider request was the ZDR list.
    expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/endpoints/zdr"))).toBe(true);
    expect(await db.select().from(liveSession).where(eq(liveSession.memberId, id))).toHaveLength(1);
  });

  it("refuses the relay path when ZDR is not confirmed, until the owner opts in", async () => {
    const id = await member("gate");
    await speech("openrouter", `sk-or-live-gate-${t}`, id);
    zdrList(false);
    expect(await mintLive({ id }, noParent)).toEqual({ ok: false, error: "live_unavailable", reason: "zdr" });
    await saveLiveVoiceSetting({ minutesPerDay: 60, allowNonZdr: true }, id);
    expect((await mintLive({ id }, noParent)).ok).toBe(true);
  });

  it("reserves the seconds left today and stores only the ticket's hash", async () => {
    const id = await member("ticket", "en");
    await speech("openrouter", `sk-or-live-ticket-${t}`, id);
    await saveLiveVoiceSetting({ minutesPerDay: 2 }, id);
    await session(id, { chargedSeconds: 30 });
    zdrList(true);
    const mint = await mintLive({ id, locale: "en" }, noParent);
    if (!mint.ok || mint.transport !== "relay") throw new Error("expected a relay ticket");
    expect(mint.secondsLeft).toBe(90);
    expect(mint.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mint.url).toMatch(/\/live$/);
    const [row] = await db.select().from(liveSession).where(eq(liveSession.id, mint.sessionId));
    expect(row).toMatchObject({ reservedSeconds: 90, transport: "relay", language: "en", ticketHash: hashTicket(mint.ticket), connectedAt: null });
    expect(JSON.stringify(row)).not.toContain(mint.ticket);
    expect(row.ticketExpiresAt!.getTime() - row.startedAt.getTime()).toBe(30_000);
  });

  it("counts open reservations, so concurrent mints never reserve past the day's minutes", async () => {
    const id = await member("parallel");
    await speech("openrouter", `sk-or-live-parallel-${t}`, id);
    await saveLiveVoiceSetting({ minutesPerDay: 2 }, id);
    zdrList(true);
    const results = await Promise.all([mintLive({ id }, noParent), mintLive({ id }, noParent), mintLive({ id }, noParent)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, error: "live_used_up" },
      { ok: false, error: "live_used_up" },
    ]);
    expect(await secondsUsedToday(id)).toBe(120);
  });

  it("mints an ElevenLabs token capped to the reserved seconds, with keyterms and the realtime URL", async () => {
    const id = await member("eleven");
    await speech("elevenlabs", `xi-live-${t}`, id);
    await saveLiveVoiceSetting({ minutesPerDay: 5 }, id);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ token: "sutkn_test" }));
    const mint = await mintLive({ id }, noParent);
    if (!mint.ok || mint.transport !== "elevenlabs") throw new Error("expected a token");
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/v1\/single-use-token\/realtime_scribe\?max_session_duration_seconds=300$/);
    expect(mint.url).toMatch(/\/v1\/speech-to-text\/realtime\?model_id=scribe_v3_live&audio_format=pcm_16000&language_code=pl&commit_strategy=vad&token=sutkn_test$/);
    expect(Array.isArray(mint.keyterms)).toBe(true);
    const [row] = await db.select().from(liveSession).where(eq(liveSession.id, mint.sessionId));
    expect(row).toMatchObject({ reservedSeconds: 300, transport: "elevenlabs", ticketHash: null });
  });
});

describe("mintLive for the assistant (014, FR-031)", () => {
  it("stores purpose assistant, keeps no 011 note state, and counts against the same daily minutes", async () => {
    const id = await member("assistant");
    await speech("openrouter", `sk-or-live-assistant-${t}`, id);
    await saveLiveVoiceSetting({ minutesPerDay: 2 }, id);
    zdrList(true);
    const mint = await mintLive({ id }, noParent, "assistant");
    if (!mint.ok) throw new Error("expected a mint");
    const [row] = await db.select().from(liveSession).where(eq(liveSession.id, mint.sessionId));
    expect(row.purpose).toBe("assistant");
    expect(await takeFinal(mint.sessionId, id)).toBeNull();
    await db.update(liveSession).set({ chargedSeconds: 100, endedAt: new Date() }).where(eq(liveSession.id, mint.sessionId));
    expect(await secondsUsedToday(id)).toBe(100);
    const note = await mintLive({ id }, noParent);
    expect(note.ok && note.secondsLeft).toBe(20);
  });
});

describe("live notes (FR-004)", () => {
  const audio = { bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...randomBytes(32)]), mime: "audio/webm" as const, ext: "webm" };

  it("stores the live transcript as done with its proposals and links the session; without live state the 005 path", async () => {
    const id = await member("note");
    const [row] = await session(id, {});
    const s = newState(row.id, id, noParent, 600);
    s.final = { text: "Rozmowa z Acme.", proposals: [{ key: "K1", position: 0, kind: "add_note", targetId: null, candidates: null, payload: { values: { body: "Rozmowa.", link: "" } } }] };
    remember(s);
    expect(await takeFinal(row.id, "someone-else")).toBeNull();
    const final = await takeFinal(row.id, id);
    const created = await createVoiceNote({ clientId: randomUUID(), parent: null, authorId: id, audio, durationMs: 3_000, live: { sessionId: row.id, transcript: final!.text, proposals: final!.proposals } });
    const [saved] = await db.select().from(note).where(eq(note.id, created.id));
    expect(saved).toMatchObject({ body: "Rozmowa z Acme.", transcriptStatus: "done", extractionStatus: "proposed", extractionVersion: 1 });
    expect(await db.select({ kind: voiceProposal.kind, position: voiceProposal.position }).from(voiceProposal).where(eq(voiceProposal.noteId, created.id))).toEqual([{ kind: "add_note", position: 0 }]);
    expect((await db.select({ noteId: liveSession.noteId }).from(liveSession).where(eq(liveSession.id, row.id)))[0].noteId).toBe(created.id);

    expect(created.live).toBe(true);

    // The same session named by a second upload: its transcript is not attached again (005 path).
    const again = await createVoiceNote({ clientId: randomUUID(), parent: null, authorId: id, audio, durationMs: 3_000, live: { sessionId: row.id, transcript: "Rozmowa z Acme.", proposals: [] } });
    expect(again.live).toBe(false);
    expect((await db.select().from(note).where(eq(note.id, again.id)))[0]).toMatchObject({ body: null, transcriptStatus: "pending", extractionStatus: "none" });
    expect((await db.select({ noteId: liveSession.noteId }).from(liveSession).where(eq(liveSession.id, row.id)))[0].noteId).toBe(created.id);

    // A failed final run: the transcript is kept and the note waits for the 006 extraction.
    const [other] = await session(id, {});
    const failed = await createVoiceNote({ clientId: randomUUID(), parent: null, authorId: id, audio, durationMs: 3_000, live: { sessionId: other.id, transcript: "Tekst.", proposals: null } });
    expect((await db.select().from(note).where(eq(note.id, failed.id)))[0]).toMatchObject({ body: "Tekst.", transcriptStatus: "done", extractionStatus: "pending", extractionVersion: 0 });

    const plain = await createVoiceNote({ clientId: randomUUID(), parent: null, authorId: id, audio, durationMs: 3_000 });
    expect((await db.select().from(note).where(eq(note.id, plain.id)))[0]).toMatchObject({ body: null, transcriptStatus: "pending", extractionStatus: "none" });
  });

  it("charges an ended session once, with the relay's measured seconds when present", async () => {
    const id = await member("charge");
    const [measured] = await session(id, { measuredSeconds: 12 });
    expect(await endSession(measured.id, id, "note", 500)).toBe(true);
    expect(await endSession(measured.id, id, "note", 1)).toBe(false);
    const [reported] = await session(id, { startedAt: new Date(Date.now() - 20_000) });
    expect(await endSession(reported.id, "intruder", "fallback", 5)).toBe(false);
    expect(await endSession(reported.id, id, "fallback", 500)).toBe(true);
    const rows = await db.select({ id: liveSession.id, charged: liveSession.chargedSeconds, outcome: liveSession.outcome }).from(liveSession).where(inArray(liveSession.id, [measured.id, reported.id]));
    expect(rows.find((r) => r.id === measured.id)).toMatchObject({ charged: 12, outcome: "note" });
    // Clamped to the time since the mint.
    expect(rows.find((r) => r.id === reported.id)?.charged).toBeLessThanOrEqual(21);
    expect(rows.find((r) => r.id === reported.id)?.outcome).toBe("fallback");
  });
});

describe("named questions (FR-015)", () => {
  const ref = (type: Ref["type"], id: string, label: string): Ref => ({ type, id, label });

  it("open_deals counts the stage's open deals with totals per currency, at most 10 listed, mine only when asked", async () => {
    const id = await member("deals");
    const other = await member("deals-other");
    const [acme] = await db.insert(company).values({ name: `Qacme ${t}`, createdById: id }).returning({ id: company.id });
    const negotiation = (owner: string, amountMinor: number, currency = "PLN") => ({ title: `Q${t} ${amountMinor}`, pipelineId: st.id, stageId: st.negotiation, ownerId: owner, companyId: acme.id, amountMinor, currency, createdById: id });
    await db.insert(deal).values([
      ...Array.from({ length: 11 }, () => negotiation(id, 100_00)),
      negotiation(id, 50_00, "EUR"),
      negotiation(other, 999_00),
      { ...negotiation(id, 7_00), stageId: st.lead },
      { ...negotiation(id, 8_00), stageId: st.won, closedAt: new Date() },
    ]);
    const mine = await runQuestion({ name: "open_deals", stageId: st.negotiation, stageName: "Negocjacje", about: [], mine: true }, id);
    expect(mine.values).toEqual({ count: 12, stage: "Negocjacje", about: "none", mine: "yes" });
    expect(mine.totals).toEqual([
      { currency: "EUR", amountMinor: 50_00 },
      { currency: "PLN", amountMinor: 1_100_00 },
    ]);
    expect(mine.links).toHaveLength(10);
    const company_ = await runQuestion({ name: "open_deals", stageId: null, stageName: null, about: [ref("company", acme.id, "Qacme")], mine: false }, id);
    expect(company_.values.count).toBe(14);
    const ambiguous = await runQuestion({ name: "open_deals", stageId: null, stageName: null, about: [ref("company", acme.id, "A"), ref("person", randomUUID(), "B")], mine: false }, id);
    expect(ambiguous.key).toBe("choice");
    expect(ambiguous.links.map((l) => l.label)).toEqual(["A", "B"]);
    const won = await runQuestion({ name: "won_lost", outcome: "won", period: "this_month" }, id);
    expect(won.links.map((l) => l.label)).toContain(`Q${t} 800`);
  });

  it("my_tasks and deals_closing use Warsaw day windows", async () => {
    const id = await member("windows");
    // Wednesday 2026-12-16, 23:30 UTC: already Thursday the 17th in Warsaw.
    const now = new Date("2026-12-16T23:30:00Z");
    await db.insert(task).values([
      { title: `T${t} today`, dueDate: "2026-12-17", assigneeId: id, createdById: id },
      { title: `T${t} tomorrow`, dueDate: "2026-12-18", assigneeId: id, createdById: id },
      { title: `T${t} sunday`, dueDate: "2026-12-20", assigneeId: id, createdById: id },
      { title: `T${t} overdue`, dueDate: "2026-12-16", assigneeId: id, createdById: id },
      { title: `T${t} done`, dueDate: "2026-12-17", assigneeId: id, createdById: id, doneAt: new Date() },
    ]);
    const titles = async (window: "today" | "tomorrow" | "this_week" | "overdue" | "all_open") => (await runQuestion({ name: "my_tasks", window }, id, now)).links.map((l) => l.label).sort();
    expect(await titles("today")).toEqual([`T${t} today`]);
    expect(await titles("tomorrow")).toEqual([`T${t} tomorrow`]);
    expect(await titles("this_week")).toEqual([`T${t} overdue`, `T${t} sunday`, `T${t} today`, `T${t} tomorrow`]);
    expect(await titles("overdue")).toEqual([`T${t} overdue`]);
    expect((await runQuestion({ name: "my_tasks", window: "all_open" }, id, now)).values.count).toBe(4);
  });

  it("last_contact takes the newest conversation note, never another kind, with the open task count", async () => {
    const id = await member("contact");
    const [p] = await db.insert(person).values({ firstName: "Jan", lastName: `Nowak${t}`, createdById: id }).returning({ id: person.id });
    await db.insert(note).values([
      { body: "Rozmowa.", personId: p.id, authorId: id, createdAt: new Date("2026-12-01T10:00:00Z") },
      { kind: "voice", body: "Głos.", personId: p.id, authorId: id, transcriptStatus: "done", createdAt: new Date("2026-12-10T10:00:00Z") },
      // Not a conversation (like 012's `analysis`): never the last contact.
      { kind: "task_done", body: "Zadanie.", personId: p.id, authorId: id, createdAt: new Date("2026-12-15T10:00:00Z") },
    ]);
    await db.insert(task).values({ title: "Oddzwonić", personId: p.id, createdById: id });
    const answer = await runQuestion({ name: "last_contact", about: [ref("person", p.id, "Jan Nowak")] }, id);
    expect(answer.values).toEqual({ name: "Jan Nowak", date: "2026-12-10T10:00:00.000Z", author: "Live contact", open: 1 });
    expect(answer.links).toEqual([{ href: `/people/${p.id}`, label: "Jan Nowak" }]);
  });
});
