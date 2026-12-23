import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { appSetting, company, companyResearch, liveSession, note, session, voiceProposal } from "@/db/schema";
import { DEFAULT_FUNCTIONS } from "@/lib/ai/models";
import { removeKey, saveFunctions } from "@/lib/ai/settings";
import { saveAssistantSetting } from "@/lib/assistant/settings";
import { db } from "@/lib/db";
import { confirmProposals, undoConfirm } from "@/lib/extraction/apply";
import { saveLiveVoiceSetting } from "@/lib/live/settings";
import { confirmResearch } from "@/lib/research/apply";
import { removeGusKey, saveResearchSettings } from "@/lib/research/settings";
import { createMember, sameSession } from "@/lib/team";
import { createVoiceNote, saveRecordingRetention, SignedOut } from "@/lib/voice-notes";
import { consumeTicket, hashTicket } from "@/relay/ticket";
import { signedIn } from "@/test/signed-in";

vi.stubEnv("ENCRYPTION_KEYS", process.env.ENCRYPTION_KEYS ?? `k1:${Buffer.alloc(32, 7).toString("base64")}`);
const t = randomBytes(3).toString("hex");
let me = "";
let dir = "";
beforeAll(async () => {
  const member = await createMember(`signed-out.${t}@db-test.example`, "Anna Testowa", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  me = member.userId;
  dir = await mkdtemp(join(tmpdir(), "hp-signed-out-"));
  vi.stubEnv("RECORDINGS_DIR", dir);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await db.$client.end();
});

/** A sign-in that ended while the work was on its way. */
async function ended() {
  const { sessionId } = await signedIn(me);
  await db.delete(session).where(eq(session.id, sessionId));
  return sameSession({ id: me }, { id: sessionId });
}
const here = async () => sameSession({ id: me }, { id: (await signedIn(me)).sessionId });

it("settings are not changed by a sign-in that ended meanwhile", async () => {
  const gone = await ended();
  const before = await db.select().from(appSetting).orderBy(appSetting.name);
  const refused = { ok: false, error: "unauthorized" };
  expect(await removeKey("openrouter", me, gone)).toEqual(refused);
  expect(await saveFunctions(DEFAULT_FUNCTIONS, me, gone)).toEqual(refused);
  expect(await removeGusKey(me, gone)).toEqual(refused);
  for (const save of [saveRecordingRetention(7, me, gone), saveAssistantSetting({ turnsPerDay: 1, engine: "cascaded" }, me, gone), saveLiveVoiceSetting({ minutesPerDay: 1 } as never, me, gone), saveResearchSettings({ webSearch: true }, me, gone)]) expect(await save).toBe(false);
  expect(await db.select().from(appSetting).orderBy(appSetting.name)).toEqual(before);
});

it("a review, its Undo and a research proposal are confirmed only by somebody still signed in", async () => {
  const [{ id: firm }] = await db.insert(company).values({ name: `Koniec sesji ${t}`, city: "Gdańsk" }).returning({ id: company.id });
  const cityOf = async () => (await db.select({ city: company.city }).from(company).where(eq(company.id, firm)))[0].city;
  const [{ id }] = await db.insert(note).values({ companyId: firm, kind: "voice", body: "x", transcriptStatus: "done", extractionStatus: "proposed", extractionVersion: 1 }).returning({ id: note.id });
  const [{ id: proposal }] = await db.insert(voiceProposal).values({ noteId: id, position: 0, kind: "update_company", targetId: firm, payload: { values: { city: "Sopot" }, before: { city: "Gdańsk" }, labels: {} } }).returning({ id: voiceProposal.id });
  const items = [{ id: proposal, include: true, values: {}, choices: {} }];
  const gone = await ended();
  expect(await confirmProposals(id, 1, items, me, gone)).toEqual({ ok: false, error: "unauthorized" });
  expect(await cityOf()).toBe("Gdańsk");
  const done = await confirmProposals(id, 1, items, me, await here());
  if (!done.ok) throw new Error(done.error);
  expect(await undoConfirm(done.undo, me, [], gone)).toEqual({ ok: false, error: "unauthorized" });
  expect(await cityOf()).toBe("Sopot");
  expect(await undoConfirm(done.undo, me, [], await here())).toEqual({ ok: true });

  const [{ id: research }] = await db.insert(companyResearch).values({ companyId: firm, domain: "x.example", locale: "pl", status: "proposed", proposal: { description: "Opis", sources: [], nip: null } as never }).returning({ id: companyResearch.id });
  expect(await confirmResearch(research, { description: "Opis", includeNip: false }, me, gone)).toEqual({ ok: false, error: "unauthorized" });
  expect(await db.$count(companyResearch, eq(companyResearch.status, "applied"))).toBe(0);
  expect(await confirmResearch(research, { description: "Opis", includeNip: false }, me, await here())).toMatchObject({ ok: true });
});

it("an upload that ends after the sign-out leaves neither a note nor a file", async () => {
  const clientId = randomUUID();
  const upload = async (allowed: Awaited<ReturnType<typeof ended>>) => createVoiceNote({ clientId, parent: null, authorId: me, audio: { bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), mime: "audio/webm", ext: "webm" }, durationMs: 1_000, allowed });
  await expect(upload(await ended())).rejects.toBeInstanceOf(SignedOut);
  expect(await db.$count(note, eq(note.clientId, clientId))).toBe(0);
  expect(await readdir(dir)).toEqual([]);
  expect(await upload(await here())).toMatchObject({ created: true });
});

it("a relay ticket ends with the sign-in it was made with", async () => {
  const ticket = async (sessionId: string | null) => {
    const value = randomBytes(32).toString("base64url");
    await db.insert(liveSession).values({ memberId: me, sessionId, reservedSeconds: 60, transport: "relay", language: "pl", ticketHash: hashTicket(value), ticketExpiresAt: new Date(Date.now() + 30_000) });
    return value;
  };
  const { sessionId } = await signedIn(me);
  const [used, late] = [await ticket(sessionId), await ticket(sessionId)];
  expect(await consumeTicket(used)).toMatchObject({ memberId: me });
  await db.delete(session).where(eq(session.id, sessionId));
  expect(await consumeTicket(late)).toBeNull();
});
