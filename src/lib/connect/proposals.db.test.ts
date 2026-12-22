import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { apiKey, company, deal, note, oceanProposal, person, session, task, voiceChange } from "@/db/schema";
import { db } from "@/lib/db";
import { deletePerson } from "@/lib/people";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";
import { mcp } from "@/lib/api/mcp";
import { proposeTools } from "@/lib/api/mcp-propose";
import { createKey, revokeKey } from "./keys";
import { confirmProposal, dismissProposal, expireProposals, type OpenProposal, openProposals } from "./proposals";

vi.hoisted(() => void (process.env.BETTER_AUTH_URL = "http://localhost:3003"));

// 017 (US7, SC-006, K24): an AI client only ever proposes, learns nothing from the answers, and a member decides.
const t = randomBytes(3).toString("hex");
const letters = t.replace(/\d/g, (d) => "qwrtzpsdfg"[Number(d)]);
let st: Sales;
let me = "";
let key = "";
let keyId = "";
let ewa = { id: "", name: "", email: "" };
let marek = { id: "", name: "" };
let dealId = "";

async function newKey(scopes: string[]) {
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: me, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const made = await createKey(me, sessionId, { name: `Claude ${t}`, scopes, days: 30 });
  if (!made.ok) throw new Error(made.error);
  const [row] = await db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.createdById, me)).orderBy(sql`${apiKey.createdAt} desc`).limit(1);
  return { key: made.key, id: row.id };
}
async function call(name: string, args: object, bearer = key) {
  const response = await mcp.handle(
    new Request("http://localhost:3003/api/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const { result } = JSON.parse((await response.text()).replace(/^[\s\S]*?^data: /m, ""));
  return JSON.parse(result.content[0].text);
}
/** Proposes and returns what a member then sees. */
async function proposed(name: string, args: object): Promise<OpenProposal> {
  const answer = await call(name, args);
  expect(answer, JSON.stringify(answer)).toEqual({ proposalId: expect.any(String), status: "pending", url: `http://localhost:3003/confirm?p=${answer.proposalId}` });
  return shown(answer.proposalId);
}
/** As its link opens it: first on the page. */
const shown = async (id: string) => (await openProposals(id)).items[0] as OpenProposal;
const confirm = (p: OpenProposal, values: Record<string, string> = {}, target = p.proposal.targetId ?? "") => confirmProposal(me, { id: p.id, version: p.version, values: { ...p.proposal.payload.values, ...values }, target });
const stateOf = async (id: string) => (await db.select({ state: oceanProposal.state, params: oceanProposal.params, by: oceanProposal.decidedById }).from(oceanProposal).where(eq(oceanProposal.id, id)))[0];

beforeAll(async () => {
  st = await sales();
  const member = await createMember(`proposals.${t}@db-test.example`, "Opiekun Propozycji", `db-test-${t}${t}${t}`);
  if (!member.ok) throw new Error(member.error);
  me = member.userId;
  ({ key, id: keyId } = await newKey(["mcp", "write"]));
  const [e] = await db.insert(person).values({ firstName: "Ewa", lastName: `Wnioskowa${letters}`, email: `ewa.${t}@example.com` }).returning({ id: person.id });
  const [m] = await db.insert(person).values({ firstName: "Marek", lastName: `Obcy${letters}`, email: `marek.${t}@example.com` }).returning({ id: person.id });
  [{ id: dealId }] = await db.insert(deal).values({ title: `Szansa ${t}`, amountMinor: 100_00, pipelineId: st.id, stageId: st.lead, ownerId: me, personId: e.id }).returning({ id: deal.id });
  const [pe, pm] = [await call("get_person", { id: e.id }), await call("get_person", { id: m.id })];
  ewa = { id: e.id, name: pe.name, email: pe.email };
  marek = { id: m.id, name: pm.name };
});

describe("proposing", () => {
  it("changes nothing and stores tokens, not values; the member sees the values", async () => {
    const before = await db.$count(note, eq(note.personId, ewa.id));
    const p = await proposed("propose_note", { aboutType: "person", aboutId: ewa.id, text: `Rozmowa z ${ewa.name}: chce ofertę` });
    expect(await db.$count(note, eq(note.personId, ewa.id))).toBe(before);
    expect(JSON.stringify((await stateOf(p.id)).params)).not.toContain(`Wnioskowa${letters}`);
    expect(p.proposal.payload.values.body).toBe(`Rozmowa z Ewa Wnioskowa${letters}: chce ofertę`);
    expect(p).toMatchObject({ client: `Claude ${t}`, gone: false, moved: false, href: `/people/${ewa.id}` });

    expect(await confirm(p, { body: "Poprawione przez człowieka" })).toEqual({ ok: true });
    const [written] = await db.select({ body: note.body, authorId: note.authorId, kind: note.originKind, name: note.originName }).from(note).where(eq(note.personId, ewa.id));
    expect(written).toEqual({ body: "Poprawione przez człowieka", authorId: me, kind: "mcp", name: `Claude ${t}` });
    expect(await stateOf(p.id)).toEqual({ state: "approved", params: {}, by: me });
  });

  it("only with the scope, and only tokens of the record itself; a stranger's and an unknown one get the same answer", async () => {
    const reader = await newKey(["mcp"]);
    expect(await call("propose_note", { aboutType: "person", aboutId: ewa.id, text: "x" }, reader.key)).toEqual({ error: { code: "unknown_tool" } });
    const about = { aboutType: "person", aboutId: ewa.id };
    const foreign = await call("propose_note", { ...about, text: `Zna ją ${marek.name} dobrze` });
    expect(foreign).toEqual({ error: { code: "foreign_token" } });
    expect(await call("propose_note", { ...about, text: "Zna ją [OSOBA_000000] dobrze" })).toEqual(foreign);
    expect(await call("propose_task", { title: `Zadzwoń: ${ewa.name}` })).toMatchObject({ error: { code: "invalid_input" } });
    expect(await call("propose_note", { ...about, aboutId: randomUUID(), text: "x" })).toEqual({ error: { code: "not_found" } });
  });

  it("a doubled person or a taken email looks the same to the client; the member sees who it is", async () => {
    const taken = await proposed("propose_person", { name: "Ktoś Inny", email: `ewa.${t}@example.com` });
    const free = await proposed("propose_person", { name: `Nowa Osoba${letters}`, email: `nowa.${t}@example.com` });
    expect(free.proposal.candidates).toBeNull();
    expect(taken.proposal).toMatchObject({ targetId: null, candidates: { target: { allowNew: true, options: [{ id: ewa.id, label: `Ewa Wnioskowa${letters}` }] } } });
    expect(await confirm(taken, {}, "")).toEqual({ ok: false, error: "invalid", fields: { target: "choose" }, options: [{ id: ewa.id, label: `Ewa Wnioskowa${letters}` }] });
    expect(await confirm(taken, {}, "new")).toEqual({ ok: false, error: "invalid", fields: {}, failed: "email_taken" });
    expect((await stateOf(taken.id)).state).toBe("pending");
    expect(await dismissProposal(me, taken.id)).toBe(true);
    expect(await confirm(taken)).toEqual({ ok: false, error: "proposal_gone" });

    expect(await confirm(free)).toEqual({ ok: true });
    const [made] = await db.select().from(person).where(eq(person.email, `nowa.${t}@example.com`));
    expect(made).toMatchObject({ firstName: "Nowa", lastName: `Osoba${letters}` });
    expect(await db.select({ field: voiceChange.field, source: voiceChange.source, actorId: voiceChange.actorId, name: voiceChange.originName }).from(voiceChange).where(eq(voiceChange.recordId, made.id))).toEqual([{ field: null, source: "mcp", actorId: me, name: `Claude ${t}` }]);
  });
});

describe("what a member confirms is what they saw", () => {
  it("an existing record chosen for a new one keeps its data; only gaps are filled, and a choice is never dropped", async () => {
    const [p] = await db.insert(person).values({ firstName: "Jan", lastName: `Bliźniak${letters}`, email: `jan.${t}@example.com` }).returning({ id: person.id });
    const twin = await proposed("propose_person", { name: `Jan Bliźniak${letters}`, email: `podmiana.${t}@example.com`, phone: "+48 511 512 513" });
    expect(twin.proposal.targetId).toBeNull();
    // The edit makes nobody alike: no new record is made in place of the chosen one.
    expect(await confirm(twin, { firstName: "Zenon" }, p.id)).toMatchObject({ ok: false, fields: { target: "choose" }, options: [] });
    expect(await confirm(twin, {}, p.id)).toEqual({ ok: true });
    expect((await db.select().from(person).where(eq(person.id, p.id)))[0]).toMatchObject({ email: `jan.${t}@example.com`, phone: "+48 511 512 513" });
  });

  it("a text that names somebody cannot be moved to a record they are not part of", async () => {
    const note1 = await proposed("propose_note", { aboutType: "person", aboutId: ewa.id, text: `Umowa z ${ewa.name}` });
    expect(await confirm(note1, { link: `person:${marek.id}` })).toEqual({ ok: false, error: "invalid", fields: { link: "names_someone_else" } });
    expect(await confirm(note1)).toEqual({ ok: true });
    const plain = await proposed("propose_note", { aboutType: "person", aboutId: ewa.id, text: "Bez nazwisk" });
    expect(await confirm(plain, { link: `person:${marek.id}` })).toEqual({ ok: true });
    const d = await proposed("propose_deal", { title: `Umowa ${ewa.name}`, personId: ewa.id });
    expect(await confirm(d, { personId: "" })).toEqual({ ok: false, error: "invalid", fields: { personId: "names_someone_else" } });
  });

  it("nothing is pushed out of sight, and a person's name is no company's", async () => {
    for (const text of [`a${" ".repeat(12)}b`, `a${"\n".repeat(6)}b`, `a${"\r".repeat(3)}b`, `a${" \u2800".repeat(8)}b`]) expect(await call("propose_note", { aboutType: "person", aboutId: ewa.id, text })).toMatchObject({ error: { code: "invalid_input" } });
    expect(await call("propose_person_change", { id: ewa.id, title: `Asystentka ${ewa.name}`, companyId: null })).toEqual({ error: { code: "token_in_title" } });
    const [own] = await db.insert(company).values({ name: `Usługi Wnioskowa${letters}` }).returning({ id: company.id });
    const { name: firm } = await call("get_company", { id: own.id });
    expect(firm).toMatch(/^\[FIRMA_/);
    expect(await call("propose_company_change", { id: own.id, name: `${firm} sp. z o.o.` })).toMatchObject({ error: { code: "invalid_input" } });
    expect(await call("propose_company", { name: ewa.name })).toMatchObject({ error: { code: "invalid_input" } });
    expect(await call("propose_person", { name: ewa.name, email: ewa.name })).toMatchObject({ error: { code: "invalid_input" } });
  });
});

describe("each kind, confirmed", () => {
  it("company, deal and task, with the confirming member as owner and assignee", async () => {
    expect(await confirm(await proposed("propose_company", { name: `Nowa Firma ${t} sp. z o.o.`, city: "Gdynia" }))).toEqual({ ok: true });
    const [c] = await db.select().from(company).where(eq(company.name, `Nowa Firma ${t} sp. z o.o.`));
    expect(c.city).toBe("Gdynia");
    expect(await confirm(await proposed("propose_deal", { title: `Wdrożenie dla ${ewa.name}`, personId: ewa.id, amountMinor: 1_250_50, stageId: st.lead }))).toEqual({ ok: true });
    const [d] = await db.select().from(deal).where(eq(deal.title, `Wdrożenie dla Ewa Wnioskowa${letters}`));
    expect(d).toMatchObject({ ownerId: me, personId: ewa.id, amountMinor: 125_050, currency: "PLN", stageId: st.lead });
    expect(await confirm(await proposed("propose_task", { title: `Zadzwoń ${t}`, dueDate: "2031-05-01", dueTime: "10:30", aboutType: "deal", aboutId: d.id }))).toEqual({ ok: true });
    const [k] = await db.select().from(task).where(eq(task.dealId, d.id));
    expect(k).toMatchObject({ title: `Zadzwoń ${t}`, assigneeId: me, dueDate: "2031-05-01" });
  });

  it("changes of a person, a company and a deal keep what they do not name", async () => {
    expect(await confirm(await proposed("propose_person_change", { id: marek.id, title: "Dyrektor", phone: "+48 600 700 800" }))).toEqual({ ok: true });
    expect((await db.select().from(person).where(eq(person.id, marek.id)))[0]).toMatchObject({ title: "Dyrektor", phone: "+48 600 700 800", email: `marek.${t}@example.com` });
    const [c] = await db.insert(company).values({ name: `Stara ${t}`, city: "Hel", nip: null }).returning({ id: company.id });
    const change = await proposed("propose_company_change", { id: c.id, city: null });
    expect(change.proposal.payload).toMatchObject({ values: { city: "" }, before: { city: "Hel" } });
    expect(await confirm(change)).toEqual({ ok: true });
    expect((await db.select().from(company).where(eq(company.id, c.id)))[0]).toMatchObject({ name: `Stara ${t}`, city: null });
    const move = await proposed("propose_deal_change", { id: dealId, stageId: st.negotiation });
    expect(await confirm(move)).toEqual({ ok: true });
    expect((await db.select().from(deal).where(eq(deal.id, dealId)))[0]).toMatchObject({ stageId: st.negotiation, amountMinor: 100_00 });
    expect(await call("propose_deal_change", { id: dealId, stageId: randomUUID() })).toEqual({ error: { code: "stage_missing" } });
    expect(await call("propose_deal_change", { id: dealId })).toEqual({ error: { code: "nothing_to_change" } });
  });
});

describe("what gets in the way", () => {
  it("a record that changed: marked, and refused when it changes under the open page", async () => {
    const p = await proposed("propose_deal_change", { id: dealId, amountMinor: 200_00 });
    await db.update(deal).set({ amountMinor: 150_00, updatedAt: new Date() }).where(eq(deal.id, dealId));
    expect(await confirm(p)).toEqual({ ok: false, error: "record_changed" });
    const again = await shown(p.id);
    expect(again).toMatchObject({ moved: true, proposal: { payload: { before: { amount: "150" } } } });
    expect(await confirm(again)).toEqual({ ok: true });
  });

  it("two members at once: one writes, the other is told", async () => {
    const p = await proposed("propose_note", { aboutType: "deal", aboutId: dealId, text: `Raz ${t}` });
    const results = await Promise.all([confirm(p), confirm(p)]);
    expect(results).toEqual(expect.arrayContaining([{ ok: true }, { ok: false, error: "proposal_gone" }]));
    expect(await db.$count(note, eq(note.body, `Raz ${t}`))).toBe(1);
  });

  it("a deleted person takes the proposals about them along; one that only names them can no longer be confirmed", async () => {
    const [p] = await db.insert(person).values({ firstName: "Usuwana", lastName: `Os${letters}`, email: `os.${t}@example.com` }).returning({ id: person.id });
    const [d] = await db.insert(deal).values({ title: `Po osobie ${t}`, pipelineId: st.id, stageId: st.lead, ownerId: me, personId: p.id }).returning({ id: deal.id });
    const { name } = await call("get_person", { id: p.id });
    const about = await proposed("propose_note", { aboutType: "person", aboutId: p.id, text: "Notatka" });
    const naming = await proposed("propose_note", { aboutType: "deal", aboutId: d.id, text: `Od ${name}` });
    await deletePerson(p.id);
    expect(await stateOf(about.id)).toBeUndefined();
    expect(await shown(naming.id)).toMatchObject({ gone: true, proposal: { payload: { values: {} } } });
    expect(await confirm(naming)).toEqual({ ok: false, error: "proposal_gone" });
  });

  it("a revoked key and 14 days of silence end them", async () => {
    const other = await newKey(["mcp", "write"]);
    const { proposalId } = await call("propose_note", { aboutType: "deal", aboutId: dealId, text: "Z odwołanego klucza" }, other.key);
    await revokeKey(me, other.id);
    expect(await stateOf(proposalId)).toMatchObject({ state: "expired", params: {} });
    const old = await proposed("propose_note", { aboutType: "deal", aboutId: dealId, text: "Stara" });
    await db.update(oceanProposal).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oceanProposal.id, old.id));
    expect(await confirm(old)).toEqual({ ok: false, error: "proposal_gone" });
    await expireProposals();
    expect(await stateOf(old.id)).toMatchObject({ state: "expired", params: {} });
  });

  it("one key fills at most 100 places", async () => {
    const [{ id }] = await db.select({ id: oceanProposal.id }).from(oceanProposal).limit(1);
    expect(id).toBeTruthy();
    const waiting = await db.$count(oceanProposal, sql`${oceanProposal.sourceId} = ${keyId} and ${oceanProposal.state} = 'pending'`);
    const filler = await db.insert(oceanProposal).values(Array.from({ length: 100 - waiting }, () => ({ source: "mcp" as const, sourceId: keyId, sourceName: "x", kind: "add_note" as const, params: {}, expiresAt: new Date(Date.now() + 60_000) }))).returning({ id: oceanProposal.id });
    expect(await call("propose_company", { name: "Setna pierwsza" })).toEqual({ error: { code: "too_many_pending" } });
    await db.delete(oceanProposal).where(inArray(oceanProposal.id, filler.map((r) => r.id)));
  });
});

it("every tool that proposes has been tried here", () => {
  expect(proposeTools.map((tool) => tool.name).sort()).toEqual(["propose_company", "propose_company_change", "propose_deal", "propose_deal_change", "propose_note", "propose_person", "propose_person_change", "propose_task"]);
});
