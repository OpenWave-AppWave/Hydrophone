import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Read once when the module loads: this test plays the other app on this machine.
vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.OCEAN_TEST_BASE_URL = "http://localhost:1";
  process.env.BETTER_AUTH_URL = "http://localhost:3003";
});
const { appConnection, deal, externalRef, oceanInbox, oceanOutbox, oceanProposal, person } = await import("@/db/schema");
const { db } = await import("@/lib/db");
const { deleteDeal, moveDeal, updateDeal } = await import("@/lib/deals");
const { deletePerson } = await import("@/lib/people");
const { addStage, deleteStage } = await import("@/lib/pipelines");
const { encryptSecret } = await import("@/lib/secrets");
const { createMember } = await import("@/lib/team");
const { sales } = await import("@/test/sales");
const { createCode, disconnect, listConnections } = await import("./connections");
const { decideErasure } = await import("./erased");
const { eventRoute, pairRoute } = await import("./events");
const { cleanupOutbox, deliverEvents, sendAgain } = await import("./outbox");
const { dismissProposal, openProposals, toErase } = await import("./proposals");

// 017 (US3, US4): what goes back to the app a deal came from, and deletions on either side.
const t = randomBytes(3).toString("hex");
const secret = `whsec_${randomBytes(32).toString("base64")}`;
let connectionId = "";
let st: Awaited<ReturnType<typeof sales>>;
let me = "";
let server: Server;
let peerUrl = "";
type Event = { id: string; type: string; origin: string; actor: unknown; data: Record<string, unknown> };
let got: Event[] = [];
let answer: (event: Event) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const fine = () => ({ status: 200, body: { status: "applied", result: {} } });

const outbox = () => db.select().from(oceanOutbox).orderBy(oceanOutbox.occurredAt);
/** As if the 60 seconds, or the wait before the next attempt, were over. */
// A second ago: the database counts microseconds, the code milliseconds, so "now" may still lie ahead of it.
const due = () => db.execute(sql`update ocean_outbox set not_before = now() - interval '1 second', next_attempt_at = now() - interval '1 second' where state = 'pending'`);
async function deliver() {
  await due();
  got = [];
  await deliverEvents();
  return got;
}
async function send(type: string, data: object, id = randomUUID()) {
  const body = JSON.stringify({ id, type, version: 1, occurredAt: new Date().toISOString(), origin: "adtsunami", actor: null, data });
  const at = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64");
  const response = await eventRoute(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${mac}`, "ocean-connection": connectionId, "x-forwarded-for": randomUUID() }, body }));
  return { status: response.status, body: await response.json() };
}
async function lead() {
  const n = randomUUID().slice(0, 8);
  const ref = { type: "lead", id: `lead-${n}` };
  const reply = await send("record.send", { ref, url: `${peerUrl}/leads/${n}`, person: { name: `Ewa Wysłana${n}`, email: `ewa.${n}@klient.example`, phone: null, company: null, title: null }, target: { pipelineId: st.id, stageId: st.lead, ownerId: me }, deal: { title: `Szansa ${n}`, amountMinor: 100_000, currency: "PLN" }, attribution: null, answers: [], email: null });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return { ref, personId: reply.body.result.person.id as string, dealId: reply.body.result.deal.id as string };
}

beforeAll(async () => {
  st = await sales();
  const made = await createMember(`outbox.${t}@db-test.example`, "Olga Wysyłkowa", `db-test-${t}${t}${t}`);
  if (!made.ok) throw new Error(made.error);
  me = made.userId;
  server = createServer((req, res) => {
    // Something else on a shared machine may look at a newly opened port.
    if (req.method !== "POST") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const event = JSON.parse(body) as Event;
      got.push(event);
      const { status, body: reply } = await answer(event);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  peerUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => server.close(done)));
beforeEach(async () => {
  await db.execute(sql`delete from ocean_proposal; delete from external_ref; delete from app_connection`);
  connectionId = randomUUID();
  await db.insert(appConnection).values({ id: connectionId, app: "adtsunami", baseUrl: peerUrl, state: "active", secretIn: encryptSecret(secret, `app_connection:${connectionId}:secret_in`), secretOut: encryptSecret(secret, `app_connection:${connectionId}:secret_out`) });
  answer = fine;
  got = [];
});

describe("how a deal is doing", () => {
  it("every way of changing it leads to one message with the state at the end, after a minute", async () => {
    const { ref, dealId } = await lead();
    expect(await outbox()).toEqual([]);
    const moved = await moveDeal(dealId, st.won, me);
    if (!moved.ok) throw new Error(moved.error);
    // Undo, then another stage and amount.
    await moveDeal(dealId, st.lead, me);
    const [held] = await db.select().from(deal).where(eq(deal.id, dealId));
    const { title, companyId, personId, ownerId, expectedClose, pipelineId } = held;
    expect((await updateDeal(dealId, me, { title, companyId, personId, ownerId, expectedClose, pipelineId, stageId: st.won, amount: 250_050, currency: "EUR", lostReason: null } as Parameters<typeof updateDeal>[2], st.lead)).ok).toBe(true);
    const [row, ...more] = await outbox();
    expect(more).toEqual([]);
    expect(row.notBefore!.getTime()).toBeGreaterThan(Date.now() + 50_000);
    await deliverEvents();
    expect(got).toEqual([]);

    expect(await deliver()).toMatchObject([{ id: row.id, type: "record.status", origin: "hydrophone", actor: null, data: { ref, deal: { id: dealId, url: `http://localhost:3003/deals/${dealId}` }, stage: { id: st.won, name: "Wygrana" }, state: "won", amountMinor: 250_050, currency: "EUR" } }]);
    expect(await outbox()).toMatchObject([{ state: "delivered", errorCode: null }]);
    expect(await deliver()).toEqual([]);
    // Nothing the other app does not hear about: a new title.
    await db.update(deal).set({ title: "Inny tytuł" }).where(eq(deal.id, dealId));
    expect(await outbox()).toHaveLength(1);
  });

  it("removing a stage reports the deals it moved; deals nobody sent stay quiet", async () => {
    const { dealId } = await lead();
    const stage = await addStage(st.id, `Etap ${t}`, me);
    if (!stage.ok) throw new Error(stage.error);
    await moveDeal(dealId, stage.id, me);
    await deliver();
    expect(await deleteStage(stage.id, st.proposal, me)).toMatchObject({ ok: true, moved: 1 });
    const [own] = await db.insert(deal).values({ title: `Własna ${t}`, pipelineId: st.id, stageId: st.lead }).returning({ id: deal.id });
    await moveDeal(own.id, st.won, me);
    expect((await deliver()).map((e) => [(e.data.deal as { id: string }).id, (e.data.stage as { name: string }).name])).toEqual([[dealId, "Oferta"]]);
  });

  it("a change after an attempt is a new message; a failed one comes again under its id with what is true then (K10)", async () => {
    const { dealId } = await lead();
    await moveDeal(dealId, st.qualified, me);
    answer = () => ({ status: 503, body: { error: { code: "internal", message: "x" } } });
    const [first] = await deliver();
    expect(await outbox()).toMatchObject([{ id: first.id, state: "pending", attempts: 1, errorCode: "internal", leaseToken: null }]);
    expect((await listConnections())[0].lastError).toBe("internal");
    await moveDeal(dealId, st.won, me);
    expect(await outbox()).toHaveLength(2);
    answer = fine;
    const again = await deliver();
    expect(again.map((e) => e.data.state)).toEqual(["won", "won"]);
    expect(again.map((e) => e.id)).toContain(first.id);
    // What is newer says so.
    const times = Object.fromEntries(again.map((e) => [e.id, e.data.changedAt as string]));
    expect(times[first.id] < times[again.find((e) => e.id !== first.id)!.id]).toBe(true);
    expect((await listConnections())[0].lastError).toBeNull();
  });

  it("two workers send it once; a change during the sending is not lost", async () => {
    const { dealId } = await lead();
    await moveDeal(dealId, st.won, me);
    await due();
    answer = async () => {
      if (got.length === 1) await moveDeal(dealId, st.lost, me, { lostReason: "x" });
      return fine();
    };
    await Promise.all([deliverEvents(), deliverEvents(), deliverEvents()]);
    expect(got).toHaveLength(1);
    expect((await deliver()).map((e) => e.data.state)).toEqual(["lost"]);
  });

  it("given up after about three days: shown, sent again as a new message, or made pointless by a later one", async () => {
    const { dealId } = await lead();
    const other = await lead();
    await moveDeal(dealId, st.won, me);
    await moveDeal(other.dealId, st.won, me);
    await db.update(oceanOutbox).set({ attempts: 18 });
    answer = () => ({ status: 500, body: {} });
    const old = (await deliver()).map((e) => e.id);
    expect(await outbox()).toMatchObject([{ state: "dead" }, { state: "dead" }]);
    expect((await listConnections())[0].undelivered).toBe(2);
    answer = fine;
    await moveDeal(other.dealId, st.lead, me);
    await deliver();
    expect((await listConnections())[0].undelivered).toBe(1);
    expect(await sendAgain(me, connectionId)).toEqual({ ok: true, count: 1 });
    const again = await deliver();
    expect(again.map((e) => (e.data.deal as { id: string }).id)).toEqual([dealId]);
    expect(old).not.toContain(again[0].id);
    expect((await listConnections())[0].undelivered).toBe(0);
    await cleanupOutbox(new Date(Date.now() + 91 * 86_400_000));
    expect(await outbox()).toEqual([]);
  });

  it("a refusal is final and says nothing about the connection; a closed one ends it", async () => {
    const { dealId } = await lead();
    await moveDeal(dealId, st.won, me);
    answer = () => ({ status: 409, body: { error: { code: "erased_here", message: "x" } } });
    await deliver();
    expect(await outbox()).toMatchObject([{ state: "rejected", errorCode: "erased_here" }]);
    expect((await listConnections())[0].lastError).toBeNull();
    await moveDeal(dealId, st.lead, me);
    answer = () => ({ status: 410, body: { error: { code: "closed", message: "x" } } });
    await deliver();
    expect(await listConnections()).toEqual([]);
    // Nothing is written for a closed connection.
    const before = await outbox();
    await moveDeal(dealId, st.won, me);
    expect(await outbox()).toEqual(before);
  });

  it("after connecting again the state of now goes out once (K14)", async () => {
    const { ref, dealId } = await lead();
    const gone = await lead();
    await moveDeal(dealId, st.qualified, me);
    await disconnect(me, connectionId);
    await moveDeal(dealId, st.won, me);
    await deleteDeal(gone.dealId);
    expect(await deliver()).toEqual([]);
    const sessionId = randomUUID();
    await db.execute(sql`insert into session (id, token, user_id, expires_at, updated_at) values (${sessionId}, ${sessionId}, ${me}, now() + interval '1 hour', now())`);
    const code = await createCode(me, sessionId, "adtsunami", peerUrl);
    if (!code.ok) throw new Error(code.error);
    answer = (event) => (event.type === "connection.verify" ? { status: 200, body: { status: "applied", result: { app: "adtsunami", contractVersion: 1, baseUrl: "http://localhost:1" } } } : fine());
    const response = await pairRoute(new Request("http://localhost/api/v1/connections/pair", { method: "POST", headers: { "x-forwarded-for": t }, body: JSON.stringify({ code: code.code, connectionId: randomUUID(), app: "adtsunami", baseUrl: peerUrl, secret, contractVersion: 1 }) }));
    expect(response.status).toBe(200);
    const events = await deliver();
    expect(events).toHaveLength(2);
    expect(events).toContainEqual(expect.objectContaining({ type: "record.status", data: expect.objectContaining({ ref, state: "won" }) }));
    // Deleted while nobody could be told.
    expect(events).toContainEqual(expect.objectContaining({ type: "record.erased", data: { scope: "deal", ref: { type: "deal", id: gone.dealId }, peer: gone.ref } }));
  });
});

describe("deletions", () => {
  const waiting = async () => (await openProposals()).items;
  const personThere = async (id: string) => (await db.$count(person, eq(person.id, id))) === 1;

  it("a person or a deal deleted here is told by ids only, and nothing else goes out about it", async () => {
    const { ref, personId, dealId } = await lead();
    await moveDeal(dealId, st.won, me);
    await deleteDeal(dealId);
    await deletePerson(personId);
    const events = await deliver();
    expect(events.map((e) => [e.type, e.data])).toEqual(
      expect.arrayContaining([
        ["record.erased", { scope: "deal", ref: { type: "deal", id: dealId }, peer: ref }],
        ["record.erased", { scope: "person", ref: { type: "person", id: personId }, peer: ref }],
      ]),
    );
    expect(events).toHaveLength(2);
  });

  it("a person deleted there waits for a decision; deleting them here too sends nothing back", async () => {
    const { ref, personId, dealId } = await lead();
    const erased = { scope: "person", ref, peer: { type: "person", id: personId } };
    const id = randomUUID();
    expect(await send("record.erased", erased, id)).toMatchObject({ status: 200, body: { status: "applied", result: {} } });
    expect((await send("record.erased", erased, id)).body.status).toBe("duplicate");
    await send("record.erased", erased);
    const [item, ...more] = await waiting();
    expect(more).toEqual([]);
    expect(item).toMatchObject({ app: "ADTsunami", what: "person", name: expect.stringMatching(/^Ewa Wysłana/), href: `/people/${personId}` });
    expect(await personThere(personId)).toBe(true);
    // Deleted there, it is not taken again under the same record.
    expect(await db.$count(externalRef, and(eq(externalRef.localId, personId), sql`${externalRef.status}->>'erasedBy' = 'remote'`))).toBe(1);
    // The deal is ours; the app that forgot the person hears no more of it, not even what already waited.
    await moveDeal(dealId, st.won, me);
    expect(await toErase(item.id)).toEqual({ what: "person", id: personId });
    const decide = () => deletePerson(personId, [], (tx) => decideErasure(tx, me, item.id));
    expect((await Promise.all([decide(), decide()])).sort()).toEqual([false, true]);
    expect(await personThere(personId)).toBe(false);
    expect((await db.select().from(deal).where(eq(deal.id, dealId)))[0]).toMatchObject({ personId: null });
    await deleteDeal(dealId);
    expect(await deliver()).toEqual([]);
    expect(await db.select().from(oceanProposal)).toMatchObject([{ state: "approved", decidedById: me, subjectId: personId }]);
    expect(await db.select().from(externalRef).where(eq(externalRef.localId, personId))).toMatchObject([{ status: null, url: null, erasedAt: expect.any(Date) }]);
  });

  it("a deletion is not given up on; one that finds the lead still being saved, or its person already gone, is not missed", async () => {
    const { ref, personId, dealId } = await lead();
    await deletePerson(personId);
    answer = () => ({ status: 422, body: { error: { code: "unsupported", message: "x" } } });
    await deliver();
    expect(await outbox()).toMatchObject([{ state: "rejected", errorCode: "unsupported" }]);
    await cleanupOutbox();
    answer = fine;
    expect((await deliver()).map((e) => e.data.scope)).toEqual(["person"]);
    // Deleted there as well: its deal is no longer theirs to follow.
    await moveDeal(dealId, st.won, me);
    await send("record.erased", { scope: "person", ref, peer: null });
    await moveDeal(dealId, st.lead, me);
    await deleteDeal(dealId);
    expect(await deliver()).toEqual([]);

    const n = randomUUID().slice(0, 8);
    const at = { type: "lead", id: `race-${n}` };
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const lead2 = { ref: at, url: `${peerUrl}/leads/${n}`, person: { name: "Ada Szybka", email: `ada.${n}@klient.example`, phone: null, company: null, title: null }, target: { pipelineId: st.id, stageId: st.lead, ownerId: me }, deal: { title: "Szybka", amountMinor: null, currency: null }, attribution: null, answers: [], email: null };
    // The lead is held up in the middle: its stage is locked.
    const both = await db
      .transaction(async (tx) => {
        await tx.execute(sql`select 1 from pipeline_stage where id = ${st.lead} for update`);
        const sending = send("record.send", lead2);
        await pause(400);
        const erasing = send("record.erased", { scope: "person", ref: at, peer: null });
        await pause(200);
        return { sending, erasing };
      })
      .then(({ sending, erasing }) => Promise.all([sending, erasing]));
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await waiting()).toHaveLength(1);
  });

  it("a deletion that overtakes its lead: the lead is refused when it comes (K37)", async () => {
    const n = randomUUID().slice(0, 8);
    const ref = { type: "lead", id: `late-${n}` };
    expect((await send("record.erased", { scope: "person", ref, peer: null })).status).toBe(200);
    const late = await send("record.send", { ref, url: `${peerUrl}/leads/${n}`, person: { name: "Ola Późna", email: `ola.${n}@klient.example`, phone: null, company: null, title: null }, target: { pipelineId: st.id, stageId: st.lead, ownerId: me }, deal: { title: "Późna", amountMinor: null, currency: null }, attribution: null, answers: [], email: null });
    expect([late.status, late.body.error.code]).toEqual([409, "erased_here"]);
    expect(await db.$count(person, eq(person.email, `ola.${n}@klient.example`))).toBe(0);
    expect(await waiting()).toEqual([]);
  });

  it("deleted on their own page while the question waits: nobody is recorded as the one who decided", async () => {
    const { ref, personId } = await lead();
    await send("record.erased", { scope: "person", ref, peer: null });
    await deletePerson(personId);
    expect(await db.select().from(oceanProposal)).toMatchObject([{ state: "expired", errorCode: "deleted", decidedById: null }]);
  });

  it("kept: they stay, the choice is recorded and not asked again; deleted later, still nothing goes back", async () => {
    const { ref, personId } = await lead();
    await send("record.erased", { scope: "person", ref, peer: null });
    const [item] = await waiting();
    expect(await dismissProposal(me, item.id)).toBe(true);
    await send("record.erased", { scope: "person", ref, peer: null });
    expect(await waiting()).toEqual([]);
    expect(await db.select().from(oceanProposal)).toMatchObject([{ state: "rejected", decidedById: me }]);
    expect(await deletePerson(personId, [], (tx) => decideErasure(tx, me, item.id))).toBe(false);
    expect(await personThere(personId)).toBe(true);
    await deletePerson(personId);
    expect(await deliver()).toEqual([]);
  });

  it("another app that sent the same person hears of the deletion; unknown and foreign records change nothing", async () => {
    const { ref, personId } = await lead();
    const other = randomUUID();
    await db.insert(appConnection).values({ id: other, app: "mailocean", baseUrl: "https://mail.example", state: "active" });
    await db.insert(externalRef).values({ connectionId: other, remoteType: "person", remoteId: "contact-1", localType: "person", localId: personId });
    expect((await send("record.erased", { scope: "person", ref: { type: "lead", id: "nobody" }, peer: { type: "person", id: personId } })).status).toBe(200);
    expect(await waiting()).toEqual([]);
    expect((await send("record.erased", { scope: "person", ref: { type: "contact", id: "contact-1" }, peer: null })).status).toBe(400);
    expect((await send("record.erased", { scope: "deal", ref, peer: null })).status).toBe(400);
    await send("record.erased", { scope: "person", ref, peer: null });
    await deletePerson(personId);
    expect(await outbox()).toMatchObject([{ connectionId: other, type: "record.erased", params: { peer: { type: "contact", id: "contact-1" } } }]);
    // The stored answers hold nothing about anyone: only the codes of the two refusals.
    expect(await db.$count(oceanInbox, and(eq(oceanInbox.sourceId, connectionId), eq(oceanInbox.type, "record.erased"), sql`${oceanInbox.result} <> '{}'`))).toBe(2);
  });
});
