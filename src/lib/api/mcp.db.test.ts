import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { apiKey, company, deal, note, oceanProposal, person, piiToken, piiTokenRef, session, task, voiceChange } from "@/db/schema";
import { createKey } from "@/lib/connect/keys";
import { cleanupTokens, decodeTokens, tokens } from "@/lib/connect/tokens";
import { db } from "@/lib/db";
import { unknownSignals } from "@/lib/insights/schema";
import { deletePerson } from "@/lib/people";
import { findTokens, piiHmac } from "@/lib/ocean/pii";
import { saveReceived } from "@/lib/received";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";
import { mcp, tools } from "./mcp";

vi.hoisted(() => void (process.env.BETTER_AUTH_URL = "http://localhost:3003"));

// SC-005, K21: no known personal value in any answer, in fields and texts, whoever's screen shows them.
const t = randomBytes(3).toString("hex");
const letters = t.replace(/\d/g, (d) => "qwrtzpsdfg"[Number(d)]);
const SURNAME = `Wrońsk${letters}`;
const COLLEAGUE = `Zięb${letters}`;
const MEMBER = `Opiekun${letters}`;
const EMAIL = `ewa.${t}@example.com`;
const PHONE = "+48 601 202 303";
const NIP = `5${String(randomBytes(4).readUInt32BE()).padStart(10, "0").slice(-9)}`;
const PESEL = "44051401359";
const IBAN = "PL61109010140000071219812874";
/** What must never leave, as patterns over a whole answer. */
const SECRETS = new RegExp([SURNAME, SURNAME.normalize("NFD"), COLLEAGUE, MEMBER, EMAIL, `ewa.${t}`, "601[ -]?20", NIP, PESEL, "1090 ?1014", "Lipow", "obcy@", "Rejestrowy", "Nieznajom", "sekret"].join("|"), "iu");
let st: Sales;
let me = "";
let key = "";
const ids = { person: "", colleague: "", company: "", deal: "", task: "" };

const newKey = async (scopes: string[]) => {
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: me, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  const made = await createKey(me, sessionId, { name: `AI ${t}`, scopes, days: 30 });
  if (!made.ok) throw new Error(made.error);
  return made.key;
};
const post = (body: unknown, bearer = key, headers: Record<string, string> = {}) =>
  mcp.handle(new Request("http://localhost:3003/api/mcp", { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) }));
async function call(name: string, args: object = {}, bearer = key) {
  const response = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, bearer);
  // One answer, as JSON or as one server-sent event.
  const { result } = JSON.parse((await response.text()).replace(/^[\s\S]*?^data: /m, ""));
  return { failed: Boolean(result.isError), raw: result.content[0].text as string, value: JSON.parse(result.content[0].text) };
}
const good = async (name: string, args: object = {}) => {
  const answer = await call(name, args);
  if (answer.failed) throw new Error(`${name}: ${answer.raw}`);
  return answer;
};

beforeAll(async () => {
  st = await sales();
  const member = await createMember(`mcp.${t}@db-test.example`, `Anna ${MEMBER}`, `db-test-${t}${t}${t}`);
  if (!member.ok) throw new Error(member.error);
  me = member.userId;
  key = await newKey(["mcp"]);
  const custom = { [randomUUID()]: "sekret" };
  [{ id: ids.company }] = await db.insert(company).values({ name: `Usługi ${SURNAME}`, city: "Gdynia", phone: PHONE, nip: NIP, registeredAddress: "ul. Lipowa 7, 81-001 Gdynia", legalName: `Jan Rejestrowy${letters}`, website: `https://${SURNAME.toLowerCase()}.pl`, description: `Firma pani ${SURNAME}, w rejestrze Rejestrowy${letters}, NIP ${NIP}`, custom }).returning({ id: company.id });
  [{ id: ids.person }] = await db.insert(person).values({ firstName: "Ewa", lastName: SURNAME, email: EMAIL, phone: PHONE, title: `Szefowa (${SURNAME})`, companyId: ids.company, custom }).returning({ id: person.id });
  [{ id: ids.colleague }] = await db.insert(person).values({ firstName: "Marek", lastName: COLLEAGUE, companyId: ids.company }).returning({ id: person.id });
  [{ id: ids.deal }] = await db.insert(deal).values({ title: `Wdrożenie ${SURNAME}`, amountMinor: 125_000, pipelineId: st.id, stageId: st.negotiation, ownerId: me, personId: ids.person, companyId: ids.company, lostReason: `${COLLEAGUE} odmówił`, custom }).returning({ id: deal.id });
  [{ id: ids.task }] = await db.insert(task).values({ title: `Zadzwoń do ${SURNAME}, 601202303`, assigneeId: me, dealId: ids.deal, custom }).returning({ id: task.id });
  const written = `Rozmowa z ${SURNAME}em i ${COLLEAGUE}ą. Mail ${EMAIL}, tel. 601-202-303, PESEL ${PESEL}, konto ${IBAN}, spotkanie na Lipowej 7. ${MEMBER}`;
  await db.insert(note).values([{ dealId: ids.deal, authorId: me, body: written }, { personId: ids.person, authorId: me, body: written }, { companyId: ids.company, authorId: me, body: written }]);
  const app = { memberId: null, origin: { kind: "connection" as const, id: randomUUID(), name: "MailOcean" } };
  await saveReceived(db, app, ids.person, { type: "email", dealId: ids.deal, sentBy: MEMBER, subject: `Od ${SURNAME}`, from: "Jan Nieznajomy <obcy@example.com>", receivedAt: "2026-12-20T10:00:00Z", verified: false, truncated: false }, { body: `${written} [OSOBA_ABC123] Pozdrawiam, J. Nieznajomy` });
  await saveReceived(db, app, ids.person, { type: "ad_lead", dealId: ids.deal, sentBy: null, createdAt: "2026-12-20T10:00:00Z", platform: null, organic: false, form: null, campaign: null, adset: null, ad: null, company: null, answers: [{ question: "Jak się nazywasz?", answer: "sekret Nieznajomy" }] });
  // Two received conversations: AI may read the second only.
  const talk = { type: "recording" as const, dealId: ids.deal, sentBy: null, fileName: SURNAME, declared: "audio/mpeg", sizeBytes: 1, sha256: "0".repeat(64), transcriptFile: null, summary: null, askedAt: "2026-12-20T10:00:00Z", dayBytes: 1, state: "ready" as const, error: null };
  await saveReceived(db, app, ids.person, talk, { body: "rozmowa bez zgody" });
  await saveReceived(db, app, ids.person, { ...talk, aiAllowedAt: "2026-12-20T10:00:00Z" }, { body: `rozmowa za zgodą: ${written}` });
  const claim = (text: string) => ({ text, cites: [] });
  // The phone lies across the place where a cut to 300 or 500 characters would fall.
  const long = (at: number) => claim(`${"x ".repeat(at / 2 - 3)} 601 202 303`);
  await db.insert(note).values({ dealId: ids.deal, kind: "analysis", insight: { summary: [claim(`${SURNAME} chce ofertę`), long(300), long(500)], signals: unknownSignals(), risks: [claim(`${COLLEAGUE} zwleka`)], nextSteps: [], sources: [], omitted: 0, dropped: 0, trigger: "manual", model: "m", at: "2026-12-20T10:00:00Z" } });
});

describe("what an AI client sees", () => {
  it("no tool returns a personal value, and every answer is still useful", async () => {
    const calls: [string, object][] = [
      ["find_people", { email: EMAIL }], ["find_people", { name: `ewa ${SURNAME}` }], ["find_people", { phone: "601202303" }],
      ["find_companies", { name: `Usługi ${SURNAME}` }],
      ["get_person", { id: ids.person }], ["get_company", { id: ids.company }], ["get_deal", { id: ids.deal }], ["get_task", { id: ids.task }],
      ["list_deals", { companyId: ids.company }], ["list_deals", { ownerId: me }], ["list_tasks", { assigneeId: me }], ["list_tasks", { aboutType: "deal", aboutId: ids.deal }],
      ...(["person", "company", "deal"] as const).flatMap((type): [string, object][] => [["get_timeline", { type, id: ids[type] }], ["meeting_brief", { type, id: ids[type] }]]),
      ["get_insights", { type: "deal", id: ids.deal }], ["list_members", {}], ["list_pipelines", {}],
    ];
    for (const [name, args] of calls) {
      const { raw } = await good(name, args);
      // The caller's own argument is not echoed either.
      expect(raw, `${name} ${Object.keys(args)}`).not.toMatch(SECRETS);
      if (!name.startsWith("list_pipelines")) expect(raw, name).toMatch(/\[(OSOBA|FIRMA)_/);
    }
    expect(new Set(calls.map(([name]) => name))).toEqual(new Set(tools.map((tool) => tool.name)));
  });

  it("the same person has the same token everywhere, a member can decode it, a stranger's look-alike is disarmed", async () => {
    const [{ value: p }, { value: d }, timeline] = [await good("get_person", { id: ids.person }), await good("get_deal", { id: ids.deal }), await good("get_timeline", { type: "deal", id: ids.deal })];
    expect(d.contact.name).toBe(p.name);
    expect(d.title).toBe(`Wdrożenie ${p.name}`);
    expect(timeline.raw).toContain(p.name);
    expect(timeline.raw).toContain("(OSOBA_ABC123]");
    expect(timeline.raw).toContain("rozmowa za zgodą");
    expect(timeline.raw).not.toContain("rozmowa bez zgody");
    expect(timeline.value.items.map((e: { kind: string; external: boolean }) => [e.kind, e.external])).toEqual(expect.arrayContaining([["email", true], ["ad_lead", true], ["note", false]]));
    expect(await decodeTokens(`Zadzwoń do ${p.name}: ${p.email}, [OSOBA_000000]`)).toEqual({ text: `Zadzwoń do Ewa ${SURNAME}: ${EMAIL}, [OSOBA_000000]`, unknown: 1 });
    // A token works as a tool argument.
    expect((await good("find_people", { email: p.email })).value.items.map((i: { id: string }) => i.id)).toEqual([ids.person]);
  });

  it("parts of personal data find nothing; a legal entity is found by a word of its name", async () => {
    for (const args of [{ name: SURNAME }, { name: "Ewa" }, { email: `ewa.${t}` }, { phone: "202303" }]) expect((await good("find_people", args)).value.items, JSON.stringify(args)).toEqual([]);
    expect(await call("find_people", { name: "a", email: "b" })).toMatchObject({ failed: true, value: { error: { code: "give_exactly_one" } } });
    const [legal] = await db.insert(company).values({ name: `Alfabet${letters} Sp. z o.o.` }).returning({ id: company.id });
    const [family] = await db.insert(company).values({ name: `Młyn ${COLLEAGUE} Sp. z o.o.` }).returning({ id: company.id });
    await db.insert(person).values({ firstName: "Jan", lastName: COLLEAGUE, companyId: family.id });
    expect((await good("find_companies", { words: `alfabet${letters}` })).value.items).toContainEqual({ id: legal.id, name: `Alfabet${letters} Sp. z o.o.` });
    // A member may run a company too.
    const [ours] = await db.insert(company).values({ name: `Biuro ${MEMBER} S.A.` }).returning({ id: company.id });
    expect((await good("get_company", { id: ours.id })).raw).not.toMatch(SECRETS);
    expect((await good("find_companies", { words: MEMBER.slice(0, 5) })).value.items).not.toContainEqual(expect.objectContaining({ id: ours.id }));
    // Its owner's name in the company's name is a token, and searching for a part of it gives nothing away.
    // A guess beside a right word finds the same as a guess at a name nobody has.
    const byWords = async (words: string) => (await good("find_companies", { words })).value.items.map((i: { id: string }) => i.id);
    expect(await byWords("młyn")).toContain(family.id);
    for (const guess of [COLLEAGUE, COLLEAGUE.slice(0, 4), `Młyn ${COLLEAGUE.slice(0, 4)}`, "Młyn Xyz"]) expect(await byWords(guess), guess).not.toContain(family.id);
    // A token finds only by the whole name.
    const { value: colleague } = await good("get_person", { id: ids.colleague });
    expect((await good("find_companies", { name: colleague.name })).value.items).toEqual([]);
    expect(await call("find_companies", { words: colleague.name })).toMatchObject({ failed: true });
    expect((await good("get_company", { id: family.id })).raw).not.toMatch(SECRETS);
  });

  it("errors are codes without values", async () => {
    const wrong: [string, object, string][] = [
      ["get_person", { id: randomUUID() }, "not_found"],
      ["get_person", { id: SURNAME }, "invalid_input"],
      ["get_person", { id: ids.person, [SURNAME]: 1 }, "invalid_input"],
      ["get_timeline", { type: "deal", id: ids.deal, cursor: "x" }, "invalid_cursor"],
      ["find_people", { email: "[EMAIL_000000]" }, "unknown_token"],
      ["list_deals", { ownerId: `${me} ${SURNAME}` }, "invalid_input"],
      ["delete_person", { id: ids.person }, "unknown_tool"],
    ];
    for (const [name, args, code] of wrong) {
      const answer = await call(name, args);
      expect([answer.failed, answer.value.error.code], name).toEqual([true, code]);
      expect(answer.raw).not.toMatch(SECRETS);
    }
  });

  it("counts and totals cover every deal in a stage (SC-008)", async () => {
    const { value } = await good("list_deals", { stageId: st.negotiation, companyId: ids.company });
    expect(value).toMatchObject({ count: 1, totals: [{ currency: "PLN", amountMinor: 125_000 }], items: [{ id: ids.deal, stage: "Negocjacje" }] });
    expect((await good("list_pipelines")).raw).toContain(st.negotiation);
  });
});

it("hides the same names whatever the case of the id", async () => {
  for (const [name, id] of [["get_person", ids.person], ["get_company", ids.company], ["get_deal", ids.deal]] as const) {
    expect((await good(name, { id: id.toUpperCase() })).raw, name).toBe((await good(name, { id })).raw);
  }
});

describe("who gets in", () => {
  it("only a key for AI clients, never an API key, a revoked one or a page of another site", async () => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect((await post(list)).status).toBe(200);
    expect((await post(list, await newKey(["read", "write"]))).status).toBe(401);
    expect((await post(list, key, { origin: "https://evil.example" })).status).toBe(403);
    const gone = await newKey(["mcp", "write"]);
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.last4, gone.slice(-4)));
    expect((await post(list, gone)).status).toBe(401);
    expect((await mcp.handle(new Request("http://localhost:3003/api/mcp", { headers: { authorization: `Bearer ${key}` } }))).status).toBe(405);
  });
});

describe("tokens", () => {
  it("only encrypted values are stored, and deleting a person deletes their tokens", async () => {
    const [p] = await db.insert(person).values({ firstName: "Usuwana", lastName: `Os${letters}`, email: `os.${t}@example.com` }).returning({ id: person.id });
    // Somebody else's note names their address too: that token is made for the other person.
    await db.insert(note).values({ personId: ids.colleague, authorId: me, body: `Pisz też na os.${t}@example.com` });
    await good("get_timeline", { type: "person", id: ids.colleague });
    const { raw } = await good("get_person", { id: p.id });
    const found = findTokens(raw);
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(await db.select().from(piiToken).where(inArray(piiToken.token, found)))).not.toMatch(new RegExp(`Os${letters}|os\\.${t}`));
    expect(await deletePerson(p.id)).toBe(true);
    expect(await db.$count(piiToken, inArray(piiToken.token, found))).toBe(0);
    expect(await db.$count(piiTokenRef, eq(piiTokenRef.subject, p.id))).toBe(0);
    expect(await decodeTokens(found[0])).toEqual({ text: found[0], unknown: 1 });
  });

  it("a deletion also takes a token whose fingerprint an older version counted in another way", async () => {
    const phone = "600 100 200, po 17";
    const [p] = await db.insert(person).values({ firstName: "Ola", lastName: `Dawna${letters}`, phone }).returning({ id: person.id });
    // Every digit, the hour too: found by the person it is linked to, not by its value.
    const [token, hmac] = [`[TELEFON_${randomBytes(3).toString("hex").toUpperCase().replace(/[01]/g, "A")}]`, createHmac("sha256", tokens.hmacKey).update("TELEFON\u000060010020017").digest("hex")];
    expect(hmac).not.toBe(piiHmac(tokens.hmacKey, "TELEFON", phone));
    await db.insert(piiToken).values({ token, kind: "TELEFON", valueHmac: hmac, valueEnc: encryptSecret(phone, `pii_token:${token}:value`) });
    await db.insert(piiTokenRef).values({ token, subject: p.id });
    expect(await deletePerson(p.id)).toBe(true);
    expect(await db.$count(piiToken, eq(piiToken.token, token))).toBe(0);
  });

  it("an earlier name in an old note is the same person's token (a rename)", async () => {
    const [p] = await db.insert(person).values({ firstName: "Julia", lastName: `Nowa${letters}` }).returning({ id: person.id });
    await db.insert(voiceChange).values({ recordType: "person", recordId: p.id, field: "lastName", before: `Dawniej${letters}`, after: `Nowa${letters}`, source: "inline", actorId: me });
    await db.insert(note).values({ personId: p.id, authorId: me, body: `Pani Julia Dawniej${letters} prosi o kontakt` });
    const { raw } = await good("get_timeline", { type: "person", id: p.id });
    expect(raw).not.toContain(`Dawniej${letters}`);
    // Also as somebody's colleague.
    const [firm] = await db.insert(company).values({ name: `Zmiana ${t} sp. z o.o.` }).returning({ id: company.id });
    await db.update(person).set({ companyId: firm.id }).where(eq(person.id, p.id));
    await db.insert(note).values({ companyId: firm.id, authorId: me, body: `Dzwoniła Dawniej${letters}` });
    expect((await good("get_timeline", { type: "company", id: firm.id })).raw).not.toContain(`Dawniej${letters}`);
    // The member who wrote it has a token too.
    expect(await db.$count(piiTokenRef, and(inArray(piiTokenRef.token, findTokens(raw)), eq(piiTokenRef.subject, p.id)))).toBeGreaterThan(0);
  });

  it("a value nobody is linked to goes after a month, everybody's stays", async () => {
    await db.insert(note).values({ companyId: null, dealId: (await db.insert(deal).values({ title: `Bez osoby ${t}`, pipelineId: st.id, stageId: st.lead }).returning({ id: deal.id }))[0].id, authorId: me, body: `Kontakt: sierota.${t}@example.com` });
    const [{ id }] = await db.select({ id: deal.id }).from(deal).where(eq(deal.title, `Bez osoby ${t}`));
    const [orphan] = findTokens((await good("get_timeline", { type: "deal", id })).raw).filter((x) => x.startsWith("[EMAIL"));
    const [owned] = findTokens((await good("get_person", { id: ids.person })).raw);
    const kept = () => db.$count(piiToken, inArray(piiToken.token, [orphan, owned]));
    await cleanupTokens(new Date(Date.now() + 29 * 86_400_000));
    expect(await kept()).toBe(2);
    const [{ id: waiting }] = await db.insert(oceanProposal).values({ source: "mcp", sourceId: randomUUID(), sourceName: "x", kind: "create_person", params: { values: { name: "Ala", email: orphan } }, expiresAt: new Date(Date.now() + 86_400_000) }).returning({ id: oceanProposal.id });
    await cleanupTokens(new Date(Date.now() + 31 * 86_400_000));
    expect(await kept()).toBe(2);
    await db.delete(oceanProposal).where(eq(oceanProposal.id, waiting));
    await cleanupTokens(new Date(Date.now() + 31 * 86_400_000));
    expect(await kept()).toBe(1);
    expect(await decodeTokens(orphan)).toEqual({ text: orphan, unknown: 1 });
  });

  it("answers about the same people at once share tokens and do not deadlock", async () => {
    await db.delete(piiToken).where(inArray(piiToken.token, db.select({ token: piiTokenRef.token }).from(piiTokenRef).where(inArray(piiTokenRef.subject, [ids.person, ids.company, ids.colleague]))));
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => good(i % 2 ? "get_deal" : "get_timeline", i % 2 ? { id: ids.deal } : { type: "person", id: ids.person })));
    const names = new Set(answers.flatMap((a, i) => (i % 2 ? [a.value.contact.name] : [])));
    expect(names.size).toBe(1);
  });

  it("the longest answers stay fast: many people, long notes", async () => {
    const [big] = await db.insert(company).values({ name: `Duża ${t} S.A.` }).returning({ id: company.id });
    await db.insert(person).values(Array.from({ length: 300 }, (_, i) => ({ firstName: `Imię${letters}`, lastName: `Nazwisko${"abcdefghij"[i % 10]}${"klmnoprstuwzabcdefghijklmnoprst"[Math.floor(i / 10)]}ska`, email: `p${i}.${t}@example.com`, phone: `+48 700 100 ${100 + i}`, companyId: big.id })));
    await db.insert(note).values(Array.from({ length: 20 }, (_, i) => ({ companyId: big.id, body: `${i} ${"Spotkanie z Nazwiskoaką w sprawie oferty, 12:30, kwota 1500 zł. ".repeat(1500)}`.replace(/^/, Array.from({ length: 10 }, (_, k) => `kontakt${i}x${k}.${t}@example.com `).join("")) })));
    const started = performance.now();
    await good("get_timeline", { type: "company", id: big.id, limit: 20 });
    expect(performance.now() - started).toBeLessThan(5_000);
    // Thousands of addresses among 600 names: refused at once, not worked on for seconds.
    let n = 0;
    await db.insert(note).values(Array.from({ length: 10 }, () => ({ companyId: big.id, body: Array.from({ length: 900 }, () => `${(n++).toString(36)}@`).join(" ") })));
    const flooded = performance.now();
    expect(await call("get_timeline", { type: "company", id: big.id, limit: 10 })).toMatchObject({ failed: true, value: { error: { code: "result_too_large" } } });
    expect(performance.now() - flooded).toBeLessThan(5_000);
  });
});
