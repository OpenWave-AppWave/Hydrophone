import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { accountEvent, apiKey, company, customField, deal, note, oceanInbox, person, session, voiceChange } from "@/db/schema";
import { cleanupInbox } from "@/lib/connect/inbox";
import { createKey, listKeys, revokeKey } from "@/lib/connect/keys";
import { createApiKey } from "@/lib/ocean/api-key";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import { db } from "@/lib/db";
import { deletePerson, updatePerson } from "@/lib/people";
import { saveReceived } from "@/lib/received";
import { createMember, deactivateMember, setTemporaryPassword } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";
import { api } from "./routes";

const t = `a${randomBytes(3).toString("hex")}`;
let me = "";
let full = "";
let bare = "";
let st: Sales;

const ok = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};
const newMember = async (name: string) => ok(await createMember(`${name}.${randomBytes(4).toString("hex")}@db-test.example`, name, `db-test-${randomBytes(8).toString("hex")}`)).userId;
const signIn = async (userId: string) => (await db.insert(session).values({ id: randomUUID(), token: randomUUID(), userId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() }).returning({ id: session.id }))[0].id;
type Scope = "read" | "pii:read" | "write";
const newKey = async (member: string, ...scopes: Scope[]) => ok(await createKey(member, await signIn(member), { name: `Klucz ${t}`, scopes: ["read", ...scopes], days: 30 })).key;
/** Every field an answer may have, as the tests read them. */
type Body = { id: string; version: string; items: Record<string, unknown>[]; nextCursor: string | null; error?: { code: string; message: string } };
type Answer = { status: number; body: Body };
async function call(key: string, method: string, path: string, body?: unknown, idempotencyKey: string = randomUUID()): Promise<Answer> {
  const response = await api.handle(
    new Request(`http://localhost/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, ...(method === "POST" && { "idempotency-key": idempotencyKey }) }, ...(body !== undefined && { body: JSON.stringify(body) }) }),
  );
  return { status: response.status, body: await response.json() };
}
const created = async (path: string, body: unknown) => {
  const answer = await call(full, "POST", path, body);
  if (answer.status !== 201) throw new Error(JSON.stringify(answer));
  return answer.body;
};
const historyOf = (recordId: string) => db.select().from(voiceChange).where(eq(voiceChange.recordId, recordId));

beforeAll(async () => {
  me = await newMember("api");
  st = await sales();
  full = await newKey(me, "pii:read", "write");
  bare = await newKey(me);
});

describe("keys", () => {
  it("only the hash is stored; a wrong, revoked or expired key and another app's key are refused alike", async () => {
    const member = await newMember("keys");
    const key = await newKey(member);
    const row = (await listKeys()).find((k) => k.last4 === key.slice(-4))!;
    expect(JSON.stringify(await db.select().from(apiKey).where(eq(apiKey.id, row.id)))).not.toContain(key);
    expect((await call(key, "GET", "/pipelines")).status).toBe(200);
    expect((await listKeys()).find((k) => k.id === row.id)!.lastUsedAt).toBeInstanceOf(Date);
    for (const wrong of [`${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`, key.replace("hydrophone", "mailocean"), "x"]) expect((await call(wrong, "GET", "/pipelines")).status).toBe(401);
    await db.update(apiKey).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(apiKey.id, row.id));
    expect((await call(key, "GET", "/pipelines")).status).toBe(401);
    await db.update(apiKey).set({ expiresAt: null }).where(eq(apiKey.id, row.id));
    ok(await revokeKey(me, row.id));
    expect(await call(key, "GET", "/pipelines")).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
    expect(await revokeKey(me, row.id)).toEqual({ ok: false, error: "key_missing" });
  });

  it("stop with the member: deactivated, or given a temporary password", async () => {
    for (const stop of [(id: string) => deactivateMember(me, id), (id: string) => setTemporaryPassword(me, id)]) {
      const member = await newMember("leaver");
      const key = await newKey(member);
      ok(await stop(member));
      expect((await call(key, "GET", "/pipelines")).status).toBe(401);
      expect((await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, me))).some((e) => e.type === "api_key_revoked" && e.detail!.endsWith(key.slice(-4)))).toBe(true);
    }
  });

  it("a key for an AI client does not open the REST API, and the two kinds never mix (K20)", async () => {
    const { key, hash, last4 } = createApiKey("hydrophone");
    const row = { name: `AI ${t}`, hash, last4, createdById: me };
    await db.insert(apiKey).values({ ...row, scopes: ["mcp", "write"] });
    expect((await call(key, "GET", "/pipelines")).status).toBe(401);
    for (const scopes of [["mcp", "read"], ["mcp", "pii:read"], ["write"], ["read", "admin"], []]) await expect(db.insert(apiKey).values({ ...row, hash: randomUUID(), scopes })).rejects.toThrow();
  });

  it("need the scope of the route", async () => {
    expect(await call(bare, "POST", "/people", { firstName: "X" })).toMatchObject({ status: 403, body: { error: { code: "missing_scope" } } });
    const mine = await signIn(me);
    for (const scopes of [["write"], ["read", "mcp"]]) expect(await createKey(me, mine, { name: "x", scopes, days: null })).toMatchObject({ ok: false });
    // A session that ended meanwhile (a password reset) makes no key.
    expect(await createKey(me, randomUUID(), { name: "x", scopes: ["read"], days: null })).toEqual({ ok: false, error: "unauthorized" });
  });
});

describe("reading", () => {
  it("personal fields and free text need pii:read", async () => {
    const { id } = await created("/people", { firstName: "Łucja", lastName: `Tajna${t}`, email: `tajna.${t}@example.com`, phone: "+48 600 100 200", title: `Szefowa${t}` });
    await created("/notes", { personId: id, text: `Poufne ${t}` });
    expect((await call(full, "GET", `/people/${id}`)).body).toMatchObject({ firstName: "Łucja", email: `tajna.${t}@example.com`, custom: [] });
    const seen = [await call(bare, "GET", `/people/${id}`), await call(bare, "GET", `/people/${id}/timeline`), await call(bare, "GET", "/members")];
    expect(seen.map((s) => s.status)).toEqual([200, 200, 200]);
    expect(JSON.stringify(seen)).not.toMatch(/Łucja|Tajna|tajna|600 100 200|Szefowa|Poufne|@|Name"|email|phone|title|text|custom/);
  });

  it("a cursor walks records changed in the same microsecond, each once, and updatedSince starts later", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await created("/companies", { name: `Strona ${t} ${i}` })).id);
    await db.execute(sql`update company set updated_at = '2031-01-01T00:00:00.123456' where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { body } = await call(full, "GET", `/companies?limit=2&updatedSince=2031-01-01T00:00:00Z${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...body.items.map((i) => String(i.id)));
      expect(body.items.every((i) => i.version === "2031-01-01T00:00:00.123456")).toBe(true);
      cursor = body.nextCursor;
    } while (cursor);
    await db.delete(company).where(sql`updated_at > '2031-01-01'`);
    expect(seen).toEqual([...ids].sort());
  });

  it("a long text is cut in a list and whole when asked for alone", async () => {
    const { id } = await created("/people", { firstName: "Długa" });
    const body = "ż".repeat(300_000);
    await db.insert(note).values({ personId: id, body });
    const read = async (limit: number) => ((await call(full, "GET", `/people/${id}/timeline?limit=${limit}`)).body.items as { text: string; textTruncated: boolean }[])[0];
    expect(await read(1)).toMatchObject({ text: body, textTruncated: false });
    const cut = await read(100);
    expect([cut.text.length, cut.textTruncated]).toEqual([20_000, true]);
  });

  it("a deal's timeline joins notes, stage changes and received entries, newest first, across pages", async () => {
    const personId = (await created("/people", { firstName: "Oś", lastName: t })).id;
    const { id, version } = await created("/deals", { title: `Oś ${t}`, stageId: st.lead, personId });
    await call(full, "PATCH", `/deals/${id}`, { version, stageId: st.proposal });
    await created("/notes", { dealId: id, text: "Notatka" });
    await saveReceived(db, { memberId: null, origin: { kind: "connection", id: randomUUID(), name: "MailOcean" } }, personId, { type: "email", dealId: id, sentBy: "Anna", subject: "Temat", from: "obcy@example.com", receivedAt: "2026-12-20T10:00:00Z", verified: false, truncated: false }, { body: "Treść" });
    await db.insert(note).values({ dealId: id, kind: "analysis" });
    const first = (await call(full, "GET", `/deals/${id}/timeline?limit=3`)).body;
    const second = (await call(full, "GET", `/deals/${id}/timeline?limit=3&cursor=${first.nextCursor}`)).body;
    expect([...first.items, ...second.items].map((e) => e.kind)).toEqual(["email", "note", "stage", "stage"]);
    expect(first.items[0]).toMatchObject({ external: true, subject: "Temat", from: "obcy@example.com", text: "Treść", origin: { kind: "connection", name: "MailOcean" } });
    expect(first.items[1]).toMatchObject({ external: false, text: "Notatka", authorId: null, origin: { kind: "api_key", name: `Klucz ${t}` } });
    expect(second.nextCursor).toBeNull();
  });

  it("filters are strict; unknown records are 404", async () => {
    for (const query of ["limit=0", "limit=101", "cursor=abc", "colour=red", "updatedSince=yesterday", "limit=1&limit=2"]) expect((await call(full, "GET", `/people?${query}`)).status, query).toBe(400);
    for (const path of [`/people/${randomUUID()}`, `/deals/${randomUUID()}/timeline`, "/people/not-an-id"]) expect((await call(full, "GET", path)).status, path).toBe(404);
    const { id } = await created("/deals", { title: `Filtr ${t}`, stageId: st.won });
    const ids = async (query: string) => (await call(full, "GET", `/deals?limit=100&updatedSince=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}&${query}`)).body.items.map((i) => i.id);
    expect(await ids("state=won")).toContain(id);
    expect(await ids("state=open")).not.toContain(id);
  });
});

describe("writing", () => {
  it("creates like the form does, with the key in the history and no member", async () => {
    const { id, version } = await created("/deals", { title: `  Nowa ${t} `, amountMinor: 125_050, currency: "EUR" });
    expect((await call(full, "GET", `/deals/${id}`)).body).toMatchObject({ id, version, title: `Nowa ${t}`, amountMinor: 125_050, currency: "EUR", state: "open", ownerId: null });
    expect(await historyOf(id)).toMatchObject([{ field: null, source: "api", actorId: null, originKind: "api_key", originName: `Klucz ${t}` }]);
    expect((await db.select({ by: deal.createdById }).from(deal).where(eq(deal.id, id)))[0].by).toBeNull();
    expect(await call(full, "POST", "/people", { firstName: "X", email: "nie-adres" })).toMatchObject({ status: 422, body: { error: { code: "invalid_email" } } });
    expect(await call(full, "POST", "/people", { firstName: " " })).toMatchObject({ status: 422, body: { error: { code: "required" } } });
    expect(await call(full, "POST", "/people", { firstName: "X\0" })).toMatchObject({ status: 400 });
    expect(await call(full, "POST", "/people", { firstName: "X", createdById: me })).toMatchObject({ status: 400, body: { error: { code: "invalid_body" } } });
  });

  it("the same Idempotency-Key answers the first result; another body under it is refused; two at once make one", async () => {
    const key = `raz.${t}@example.com`;
    const source = (await listKeys()).find((k) => k.last4 === full.slice(-4))!.id;
    const stored = (id: string) => fingerprint(derivedKeys("ocean_inbox")[0], [source, id]);
    const body = { firstName: "Raz", lastName: `Idem${t}` };
    const answers = await Promise.all([call(full, "POST", "/people", body, key), call(full, "POST", "/people", body, key)]);
    expect(answers.map((a) => a.status)).toEqual([201, 201]);
    expect(answers[0].body).toEqual(answers[1].body);
    expect(await db.$count(person, eq(person.lastName, `Idem${t}`))).toBe(1);
    expect(await call(full, "POST", "/people", { ...body, title: "Inna" }, key)).toMatchObject({ status: 422, body: { error: { code: "idempotency_key_reused" } } });
    // What is stored holds no personal data, and a refused request can be sent again under the same key.
    expect(JSON.stringify(await db.select().from(oceanInbox).where(eq(oceanInbox.eventId, stored(key))))).not.toMatch(/Idem|raz\./);
    expect(await db.$count(oceanInbox, eq(oceanInbox.eventId, stored(key)))).toBe(1);
    const retry = randomUUID();
    expect((await call(full, "POST", "/notes", { text: "x", dealId: randomUUID() }, retry)).status).toBe(422);
    expect(await db.$count(oceanInbox, eq(oceanInbox.eventId, stored(retry)))).toBe(0);
    await db.update(oceanInbox).set({ receivedAt: new Date(Date.now() - 91 * 86_400_000) }).where(eq(oceanInbox.eventId, stored(key)));
    await cleanupInbox();
    expect(await db.$count(oceanInbox, eq(oceanInbox.eventId, stored(key)))).toBe(0);
  });

  it("an update changes only what was sent, needs the version read, and records each field", async () => {
    const { id, version } = await created("/people", { firstName: "Jan", lastName: `Zmiana${t}`, phone: "600 100", title: "Prezes" });
    const changed = await call(full, "PATCH", `/people/${id}`, { version, phone: null, title: "Dyrektor" });
    expect(changed.status).toBe(200);
    expect((await call(full, "GET", `/people/${id}`)).body).toMatchObject({ firstName: "Jan", phone: null, title: "Dyrektor", version: changed.body.version });
    expect((await historyOf(id)).filter((r) => r.field).map((r) => [r.field, r.before, r.after]).sort()).toEqual([["phone", "600 100", null], ["title", "Prezes", "Dyrektor"]]);
    expect(await call(full, "PATCH", `/people/${id}`, { version, title: "Spóźniona" })).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    // Another member's save meanwhile counts too.
    const now = (await call(full, "GET", `/people/${id}`)).body;
    ok(await updatePerson(id, { firstName: "Janina", lastName: null, email: null, phone: null, title: null, companyId: null }));
    expect((await call(full, "PATCH", `/people/${id}`, { version: now.version, title: "x" })).status).toBe(409);
    expect((await call(full, "PATCH", `/people/${randomUUID()}`, { version, title: "x" })).status).toBe(404);
  });

  it("many writes at once do not wait for each other's connections", async () => {
    const people = await Promise.all(Array.from({ length: 15 }, (_, i) => created("/people", { firstName: `Tłum ${i}` })));
    const started = Date.now();
    const answers = await Promise.all(people.map((p) => call(full, "PATCH", `/people/${p.id}`, { version: p.version, title: "x", custom: [] })));
    expect(answers.map((a) => a.status)).toEqual(Array(15).fill(200));
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("input Postgres cannot store is a 4xx", async () => {
    for (const body of [{ title: "x", assigneeId: "\0" }, { title: "x", dueDate: "0000-01-01" }, { title: "\ud800" }]) expect((await call(full, "POST", "/tasks", body)).status).toBe(400);
    expect((await call(full, "GET", "/tasks?assigneeId=%00")).status).toBe(400);
    expect((await call(full, "GET", `/tasks?cursor=${Buffer.from(JSON.stringify({ at: "0000-01-01T00:00:00.000000", id: randomUUID() })).toString("base64url")}`)).status).toBe(400);
  });

  it("custom values merge; an unknown field is refused", async () => {
    const [one, two] = await db.insert(customField).values([{ entity: "company", label: `Jeden ${t}`, type: "text", position: 32_001 }, { entity: "company", label: `Kwota ${t}`, type: "money", position: 32_002 }]).returning({ id: customField.id });
    try {
      const { id, version } = await created("/companies", { name: `Własne ${t}`, custom: [{ fieldId: one.id, value: "a" }] });
      expect((await call(full, "PATCH", `/companies/${id}`, { version, custom: [{ fieldId: two.id, value: "12.50", currency: "EUR" }] })).status).toBe(200);
      expect((await call(full, "GET", `/companies/${id}`)).body).toMatchObject({ custom: [{ fieldId: one.id, value: "a", currency: null }, { fieldId: two.id, value: "12.50", currency: "EUR" }] });
      expect(await call(full, "POST", "/companies", { name: "x", custom: [{ fieldId: randomUUID(), value: "a" }] })).toMatchObject({ status: 422, body: { error: { code: "custom_field_unknown" } } });
    } finally {
      await db.delete(customField).where(eq(customField.label, `Jeden ${t}`));
      await db.delete(customField).where(eq(customField.label, `Kwota ${t}`));
    }
  });

  it("names the record that holds a taken email or NIP; a set NIP is a member's to change", async () => {
    const email = `zajety.${t}@example.com`;
    const first = await created("/people", { firstName: "A", email });
    const taken = await call(full, "POST", "/people", { firstName: "B", email });
    expect(taken).toMatchObject({ status: 409, body: { error: { code: "email_taken" } } });
    expect(taken.body.error!.message).toContain(first.id);
    // A key that may not see emails learns nothing about whose it is.
    const blind = await call(await newKey(me, "write"), "POST", "/people", { firstName: "B", email });
    expect([blind.status, blind.body.error!.message.includes(first.id)]).toEqual([409, false]);
    // A valid NIP nobody else uses: nine digits and their check digit.
    let nip = "";
    while (!nip) {
      const digits = String(100_000_000 + (randomBytes(4).readUInt32BE() % 900_000_000));
      const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((s, w, i) => s + w * Number(digits[i]), 0) % 11;
      if (sum < 10) nip = digits + sum;
    }
    const firm = await created("/companies", { name: `NIP ${t}` });
    const set = await call(full, "PATCH", `/companies/${firm.id}`, { version: firm.version, nip });
    expect(set.status).toBe(200);
    expect(await call(full, "POST", "/companies", { name: "Druga", nip: `PL ${nip.slice(0, 3)}-${nip.slice(3)}` })).toMatchObject({ status: 409, body: { error: { code: "nip_taken" } } });
    expect(await call(full, "PATCH", `/companies/${firm.id}`, { version: set.body.version, nip: null })).toMatchObject({ status: 422, body: { error: { code: "nip_locked" } } });
  });

  it("a key without pii:read gets the same answer whether it guessed an email or a NIP or not", async () => {
    const blind = await newKey(me, "write");
    const email = `zgadnij.${t}@example.com`;
    const [owner, other] = [await created("/people", { firstName: "A", email }), await created("/people", { firstName: "B" })];
    const answers = await Promise.all([owner, other].map((p) => call(blind, "PATCH", `/people/${p.id}`, { version: p.version, email, companyId: randomUUID() })));
    expect(answers.map((a) => [a.status, a.body.error!.code])).toEqual([[422, "pii_read_required"], [422, "pii_read_required"]]);
    const [firm] = await db.insert(company).values({ name: `Zgadnij ${t}`, nip: `${randomBytes(4).readUInt32BE()}`.padStart(10, "0") }).returning({ id: company.id, nip: company.nip });
    const { version } = (await call(full, "GET", `/companies/${firm.id}`)).body;
    for (const guess of [firm.nip, "7251234561"]) expect((await call(blind, "PATCH", `/companies/${firm.id}`, { version, nip: guess, custom: [{ fieldId: randomUUID(), value: "x" }] })).body.error!.code).toBe("nip_locked");
  });

  it("a deleted person takes the stored answers about them along", async () => {
    const key = randomUUID();
    const { id } = (await call(full, "POST", "/people", { firstName: "Usunięta" }, key)).body as { id: string };
    const noteId = (await created("/notes", { personId: id, text: "x" })).id;
    const about = sql`${oceanInbox.result}->>'id' in (${id}, ${noteId})`;
    expect(await db.$count(oceanInbox, about)).toBe(2);
    expect(await deletePerson(id)).toBe(true);
    expect(await db.$count(oceanInbox, about)).toBe(0);
    // A client that repeats the request late does not make the person again.
    expect(await call(full, "POST", "/people", { firstName: "Usunięta" }, key)).toMatchObject({ status: 409, body: { error: { code: "erased_here" } } });
    expect(await db.$count(person, eq(person.firstName, "Usunięta"))).toBe(0);
  });

  it("deals move by stage id and tasks swap links and complete", async () => {
    const { id, version } = await created("/deals", { title: `Ruch ${t}`, stageId: st.lead });
    expect((await call(full, "PATCH", `/deals/${id}`, { version, stageId: st.lost, lostReason: "Cena" })).status).toBe(200);
    expect((await call(full, "GET", `/deals/${id}`)).body).toMatchObject({ state: "lost", lostReason: "Cena", closedAt: expect.any(String) });
    expect(await call(full, "POST", "/deals", { title: "x", lostReason: "Cena" })).toMatchObject({ status: 422, body: { error: { code: "lost_reason_only_when_lost" } } });
    expect(await call(full, "POST", "/deals", { title: "x", stageId: randomUUID() })).toMatchObject({ status: 422, body: { error: { code: "stage_missing" } } });
    const personId = (await created("/people", { firstName: "Zad" })).id;
    expect(await call(full, "POST", "/tasks", { title: "x", personId, dealId: id })).toMatchObject({ status: 422, body: { error: { code: "one_link_only" } } });
    const task = await created("/tasks", { title: `Zadanie ${t}`, personId, dueDate: "2027-01-05", dueTime: "09:30" });
    const moved = await call(full, "PATCH", `/tasks/${task.id}`, { version: task.version, dealId: id, done: true });
    expect(moved.status).toBe(200);
    expect((await call(full, "GET", `/tasks/${task.id}`)).body).toMatchObject({ dealId: id, personId: null, dueTime: "09:30", doneAt: expect.any(String) });
    expect(await call(full, "PATCH", `/tasks/${task.id}`, { version: moved.body.version, done: false })).toMatchObject({ status: 400 });
  });
});
