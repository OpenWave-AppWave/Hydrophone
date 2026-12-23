import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { company, customField, deal, person, pipelineStage, task, voiceChange } from "@/db/schema";
import { createCompany, deleteCompany, updateCompany } from "@/lib/companies";
import { dealInput, taskInput } from "@/lib/crm-input";
import { archiveField, createField, type FieldInput, saveCustomField } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { createDeal } from "@/lib/deals";
import { currentValues } from "@/lib/extraction/context";
import { type FieldInput as SaveInput, saveField, saveForm, UNDO_MS, undoField } from "@/lib/inline-edit";
import { createPerson, deletePerson, updatePerson } from "@/lib/people";
import { addStage, createPipeline, deleteStage } from "@/lib/pipelines";
import { encryptSecret } from "@/lib/secrets";
import { createTask } from "@/lib/tasks";
import { createMember, deactivateMember } from "@/lib/team";
import { forged } from "@/test/forge";
import { type Sales, sales } from "@/test/sales";

vi.stubEnv("ENCRYPTION_KEYS", process.env.ENCRYPTION_KEYS ?? `k1:${Buffer.alloc(32, 7).toString("base64")}`);
const t = randomBytes(3).toString("hex");
let me = "";
let other = "";
let st: Sales;

async function member(label: string) {
  const created = await createMember(`inline.${label}.${t}@db-test.example`, `Inline ${label}`, `db-test-${randomBytes(8).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  return created.userId;
}
const newCompany = (fields: Partial<{ name: string; city: string | null; nip: string | null; description: string | null }> = {}) => createCompany(me, { name: `Firma ${t}`, website: null, phone: null, city: null, ...fields });
async function newPerson(fields: Record<string, string | null> = {}) {
  const result = await createPerson(me, { firstName: "Jan", lastName: `Inline ${t}`, email: null, phone: null, title: null, companyId: null, ...fields });
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function newDeal(fields: Record<string, string> = {}) {
  const result = await createDeal(me, dealInput.parse({ title: `Szansa ${t}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: me, companyId: "", personId: "", expectedClose: "", lostReason: "", ...fields }));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function newTask(fields: Record<string, string> = {}) {
  const result = await createTask(me, taskInput.parse({ title: `Zadanie ${t}`, dueDate: "", dueTime: "", assigneeId: me, personId: "", companyId: "", dealId: "", ...fields }));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function newField(fields: Partial<FieldInput>) {
  const result = await createField(me, { entity: "person", label: `Inline ${t} ${randomBytes(3).toString("hex")}`, type: "text", options: [], aiFill: false, aiHint: null, ...fields });
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
/** A checksum-valid NIP no other company of the shared database holds (likely). */
function randomNip(): string {
  const digits = [...randomBytes(9)].map((b) => b % 10);
  const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((total, w, i) => total + w * digits[i], 0) % 11;
  return sum === 10 ? randomNip() : `${digits.join("")}${sum}`;
}
const form = async (type: SaveInput["type"], id: string) => (await currentValues(db, type, id))!.form;
const raw = async (type: SaveInput["type"], id: string) => (await currentValues(db, type, id))!.raw;
const history = (id: string) => db.select().from(voiceChange).where(eq(voiceChange.recordId, id));
/** Saves `value` against what is stored now (the page's loaded value). */
async function save(type: SaveInput["type"], id: string, field: string, value: Record<string, string>, by = me) {
  const loaded = await form(type, id);
  return saveField(by, { type, id, field, loaded: Object.fromEntries(Object.keys(value).map((k) => [k, loaded[k] ?? ""])), value });
}

beforeAll(async () => {
  me = await member("me");
  other = await member("other");
  st = await sales();
});

afterAll(async () => {
  await db.delete(customField).where(like(customField.label, `Inline ${t} %`));
  await db.$client.end();
});

describe("migration 0019", () => {
  it("voice_change accepts the inline source, refuses others and a conversation on an inline row", async () => {
    const recordId = randomUUID();
    await db.insert(voiceChange).values({ recordType: "person", recordId, field: "phone", source: "inline", actorId: me });
    await expect(db.insert(voiceChange).values({ recordType: "person", recordId, field: "phone", source: "other" as "inline" })).rejects.toThrow();
    await expect(db.insert(voiceChange).values({ recordType: "person", recordId, field: "phone", source: "inline", confirmedVia: "tap" })).rejects.toThrow();
    await db.delete(voiceChange).where(eq(voiceChange.recordId, recordId));
  });
});

describe("saveCustomField", () => {
  it("writes one key, keeps the others (archived too), null removes it", async () => {
    const id = await newPerson();
    const [a, b] = [await newField({ type: "money" }), await newField({ type: "text" })];
    const gone = randomUUID();
    await db.update(person).set({ custom: { [b]: "keep", [gone]: "archived" } }).where(eq(person.id, id));
    expect(await saveCustomField(db, "person", id, a, { minor: 100, currency: "EUR" })).toBe(true);
    expect((await raw("person", id)).custom).toEqual({ [a]: { minor: 100, currency: "EUR" }, [b]: "keep", [gone]: "archived" });
    expect(await saveCustomField(db, "person", id, b, null)).toBe(true);
    expect((await raw("person", id)).custom).toEqual({ [a]: { minor: 100, currency: "EUR" }, [gone]: "archived" });
  });

  it("writes nothing to a field archived meanwhile or of another record type", async () => {
    const id = await newPerson();
    const archived = await newField({ type: "text" });
    const company = await newField({ type: "text", entity: "company" });
    await archiveField(archived, me);
    expect(await saveCustomField(db, "person", id, archived, "late")).toBe(false);
    expect(await saveCustomField(db, "person", id, company, "foreign")).toBe(false);
    expect((await raw("person", id)).custom).toEqual({});
  });
});

describe("saveField", () => {
  it("person phone: writes, one inline row with the actor, canonical values and an Undo token", async () => {
    const id = await newPerson({ phone: "+48 600 100 200" });
    const result = await save("person", id, "phone", { phone: " +48 601 222 333 " });
    expect(result).toMatchObject({ ok: true, values: { phone: "+48 601 222 333" }, undo: expect.any(String) });
    expect(await history(id)).toEqual([expect.objectContaining({ field: "phone", before: "+48 600 100 200", after: "+48 601 222 333", actorId: me, source: "inline", noteId: null, conversationId: null })]);
  });

  it("name and amount write a row per changed column; equal values write nothing (SC-003)", async () => {
    const id = await newPerson();
    expect(await save("person", id, "name", { firstName: "Anna", lastName: "Nowak" })).toMatchObject({ ok: true });
    expect((await history(id)).map((r) => r.field).sort()).toEqual(["firstName", "lastName"]);
    expect(await save("person", id, "name", { firstName: " Anna", lastName: "Nowak " })).toEqual({ ok: true, values: { firstName: "Anna", lastName: "Nowak" }, undo: null });
    expect(await history(id)).toHaveLength(2);

    const dealId = await newDeal();
    expect(await save("deal", dealId, "amount", { amount: "40 000,50", currency: "EUR" })).toMatchObject({ ok: true, values: { amount: "40000.50", currency: "EUR" } });
    expect(await history(dealId)).toEqual(expect.arrayContaining([expect.objectContaining({ field: "amountMinor", before: null, after: 4_000_050 }), expect.objectContaining({ field: "currency", before: "PLN", after: "EUR" })]));
  });

  it("company website is normalised; acme.pl equals a stored https://acme.pl (SE-3)", async () => {
    const id = await newCompany();
    expect(await save("company", id, "website", { website: "acme.pl" })).toMatchObject({ ok: true, values: { website: "https://acme.pl" } });
    expect(await save("company", id, "website", { website: "acme.pl" })).toMatchObject({ ok: true, undo: null });
    expect(await save("company", id, "website", { website: "javascript:alert(1)" })).toEqual({ ok: false, error: "invalid_website", key: "website" });
    expect(await history(id)).toHaveLength(1);
  });

  it("stale: refused with the current values, nothing written; another field never conflicts (FR-013, FR-015)", async () => {
    const id = await newCompany({ city: "Gdańsk" });
    const loaded = await form("company", id);
    await updateCompany(id, { name: `Firma ${t}`, website: null, phone: "500", city: "Sopot" });
    const stale = await saveField(other, { type: "company", id, field: "city", loaded: { city: loaded.city }, value: { city: "Gdynia" } });
    expect(stale).toMatchObject({ ok: false, error: "stale", current: { values: { city: "Sopot" } } });
    expect((await raw("company", id)).city).toBe("Sopot");
    expect(await history(id)).toEqual([]);
    // The colleague's same value is no conflict, and a save against the new loaded value goes through.
    expect(await saveField(other, { type: "company", id, field: "city", loaded: { city: loaded.city }, value: { city: "Sopot" } })).toMatchObject({ ok: true, undo: null });
    expect(await saveField(other, { type: "company", id, field: "website", loaded: { website: "" }, value: { website: "a.pl" } })).toMatchObject({ ok: true });
    expect(await saveField(other, { type: "company", id, field: "city", loaded: { city: "Sopot" }, value: { city: "Gdynia" } })).toMatchObject({ ok: true });
  });

  it("keys outside the unit and forbidden fields are refused (AC-1, AC-2)", async () => {
    const id = await newCompany({ nip: null });
    const base = { type: "company" as const, id };
    expect(await saveField(me, { ...base, field: "city", loaded: { city: "", nip: "" }, value: { city: "X", nip: "7251234561" } })).toEqual({ ok: false, error: "not_editable" });
    expect(await saveField(me, { ...base, field: "city", loaded: {}, value: { city: "X" } })).toEqual({ ok: false, error: "not_editable" });
    expect(await saveField(me, { ...base, field: "nip", loaded: { nip: "" }, value: { nip: "7251234561" } })).toEqual({ ok: false, error: "not_editable" });
    expect(await saveField(me, { ...base, field: "__proto__", loaded: {}, value: {} })).toEqual({ ok: false, error: "not_editable" });
    // A company id sent as a person is not found (AC-3).
    expect(await save("company", id, "city", { city: "X" }).then(() => saveField(me, { type: "person", id, field: "phone", loaded: { phone: "" }, value: { phone: "1" } }))).toEqual({ ok: false, error: "not_found" });
    expect((await raw("company", id)).nip).toBeNull();
  });

  it("company: a name save leaves NIP and registry facts; a description change drops its research sources", async () => {
    const nip = randomNip();
    const id = await newCompany({ nip, description: "Web summary" });
    await db.update(company).set({ regon: "123456789", legalName: "ACME SP. Z O.O.", descriptionSources: [{ url: "https://acme.pl", title: "Acme" }] }).where(eq(company.id, id));
    expect(await save("company", id, "name", { name: `Acme ${t}` })).toMatchObject({ ok: true });
    const [kept] = await db.select().from(company).where(eq(company.id, id));
    expect(kept).toMatchObject({ nip, regon: "123456789", legalName: "ACME SP. Z O.O.", descriptionSources: [{ url: "https://acme.pl", title: "Acme" }] });
    expect(await save("company", id, "description", { description: "Ours\nnow" })).toMatchObject({ ok: true });
    const [after] = await db.select().from(company).where(eq(company.id, id));
    expect(after).toMatchObject({ description: "Ours\nnow", descriptionSources: null, regon: "123456789" });
  });

  it("deal links, owner and lost reason follow the Edit page's rules", async () => {
    const acme = await newCompany();
    const beta = await newCompany();
    const jan = await newPerson({ companyId: acme });
    const id = await newDeal({ companyId: acme, personId: jan });
    expect(await save("deal", id, "companyId", { companyId: beta })).toEqual({ ok: false, error: "person_not_in_company", key: "companyId" });
    expect(await save("deal", await newDeal(), "companyId", { companyId: randomUUID() })).toMatchObject({ ok: false, error: "company_missing" });
    expect(await save("deal", id, "lostReason", { lostReason: "Cena" })).toEqual({ ok: false, error: "not_editable" });
    const gone = await member(`gone-${randomBytes(2).toString("hex")}`);
    await deactivateMember(me, gone);
    expect(await save("deal", id, "ownerId", { ownerId: gone })).toEqual({ ok: false, error: "owner_inactive", key: "ownerId" });
    expect(await save("deal", id, "ownerId", { ownerId: other })).toMatchObject({ ok: true });
    await db.update(deal).set({ stageId: st.lost }).where(eq(deal.id, id));
    expect(await save("deal", id, "lostReason", { lostReason: "Cena" })).toMatchObject({ ok: true, values: { lostReason: "Cena" } });
    expect(await history(id)).toHaveLength(2);
  });

  it("deal saves and a stage deletion run concurrently without a deadlock (SE-4)", async () => {
    const pipeline = await createPipeline(me, `Inline ${t} ${randomBytes(2).toString("hex")}`, { open: "A", won: "W", lost: "L" });
    if (!pipeline.ok) throw new Error(pipeline.error);
    const extra = await addStage(pipeline.id, "B", me);
    if (!extra.ok) throw new Error(extra.error);
    const ids = await Promise.all([1, 2, 3].map(() => newDeal({ pipelineId: pipeline.id, stageId: extra.id })));
    const [target] = await db.select({ id: pipelineStage.id }).from(pipelineStage).where(and(eq(pipelineStage.pipelineId, pipeline.id), eq(pipelineStage.name, "A")));
        const results = await Promise.all([...ids.map((d) => save("deal", d, "title", { title: `Nowa ${t}` })), deleteStage(extra.id, target.id, me)]);
    expect(results.at(-1)).toMatchObject({ ok: true });
    for (const r of results.slice(0, -1)) expect(["ok", "stale"]).toContain(r.ok ? "ok" : (r as { error: string }).error);
  });

  it("task: due date and time, links, assignee", async () => {
    const id = await newTask();
    expect(await save("task", id, "due", { dueDate: "", dueTime: "09:00" })).toEqual({ ok: false, error: "time_without_date", key: "dueTime" });
    expect(await save("task", id, "due", { dueDate: "2027-01-31", dueTime: "09:00" })).toMatchObject({ ok: true, values: { dueDate: "2027-01-31", dueTime: "09:00" } });
    expect(await save("task", id, "due", { dueDate: "2027-01-31", dueTime: "09:00" })).toMatchObject({ ok: true, undo: null });
    const acme = await newCompany();
    const jan = await newPerson();
    expect(await save("task", id, "record", { personId: jan, companyId: acme, dealId: "" })).toEqual({ ok: false, error: "not_found", key: "personId" });
    expect(await save("task", id, "record", { personId: "", companyId: acme, dealId: "" })).toMatchObject({ ok: true });
    const gone = await member(`gone-${randomBytes(2).toString("hex")}`);
    await deactivateMember(me, gone);
    expect(await save("task", id, "assigneeId", { assigneeId: gone })).toEqual({ ok: false, error: "assignee_inactive", key: "assigneeId" });
    expect((await history(id)).map((r) => r.field).sort()).toEqual(["companyId", "dueDate", "dueTime"]);
  });

  it("custom fields: one key, archived values kept, options of the field only, cap, archived field refused", async () => {
    const select = await newField({ type: "select", options: [{ label: "Targi" }, { label: "Web" }] });
    const text = await newField({ type: "text" });
    const archived = await newField({ type: "text" });
    const [def] = await db.select().from(customField).where(eq(customField.id, select));
    const id = await newPerson();
    await db.update(person).set({ custom: { [archived]: "old", [text]: "keep" } }).where(eq(person.id, id));
    await archiveField(archived, me);
    expect(await save("person", id, `cf:${select}`, { [`cf:${select}`]: def.options[0].id })).toMatchObject({ ok: true });
    expect((await raw("person", id)).custom).toEqual({ [archived]: "old", [text]: "keep", [select]: def.options[0].id });
    expect(await save("person", id, `cf:${select}`, { [`cf:${select}`]: randomUUID() })).toEqual({ ok: false, error: "invalid_option", key: `cf:${select}` });
    expect(await save("person", id, `cf:${archived}`, { [`cf:${archived}`]: "x" })).toEqual({ ok: false, error: "not_editable" });
    expect(await save("person", id, `cf:${text}`, { [`cf:${text}`]: "" })).toMatchObject({ ok: true });
    expect((await raw("person", id)).custom).toEqual({ [archived]: "old", [select]: def.options[0].id });
    // The 60 000-byte document cap counts the archived values too.
    await db.update(person).set({ custom: { [archived]: "x".repeat(59_000), [select]: def.options[0].id } }).where(eq(person.id, id));
    expect(await save("person", id, `cf:${text}`, { [`cf:${text}`]: "y".repeat(1_500) })).toEqual({ ok: false, error: "too_long", key: `cf:${text}` });
    expect((await history(id)).map((r) => r.field)).toEqual(expect.arrayContaining([`cf:${select}`, `cf:${text}`]));
  });

  it("record_invalid when another stored value fails today's schema; nothing changes", async () => {
    const id = await newPerson();
    await db.update(person).set({ email: `not-an-email-${t}` }).where(eq(person.id, id));
    expect(await save("person", id, "phone", { phone: "1" })).toEqual({ ok: false, error: "record_invalid" });
    expect((await raw("person", id)).phone).toBeNull();
  });

  it("email_taken names the other person", async () => {
    const owner = await newPerson({ email: `taken.${t}@acme.pl` });
    const id = await newPerson();
    expect(await save("person", id, "email", { email: `Taken.${t}@acme.pl` })).toEqual({ ok: false, error: "email_taken", key: "email", existing: { id: owner, name: `Jan Inline ${t}` } });
  });

  it("deleting the record removes its inline rows", async () => {
    const id = await newPerson();
    await save("person", id, "phone", { phone: "1" });
    await deletePerson(id);
    expect(await history(id)).toEqual([]);
    const companyId = await newCompany();
    await save("company", companyId, "city", { city: "Gdynia" });
    await deleteCompany(companyId);
    expect(await history(companyId)).toEqual([]);
  });
});

describe("saveForm", () => {
  it("refuses a form opened before somebody else's change, and leaves history of what it wrote", async () => {
    const id = await newCompany({ city: "Gdańsk" });
    const version = async () => (await db.select({ at: company.updatedAt }).from(company).where(eq(company.id, id)))[0].at.toISOString();
    const opened = await version();
    const values = { name: `Firma ${t}`, website: null, phone: "500 1", city: "Sopot" };
    const save = (at: unknown, ok = true) => saveForm(me, "company", id, at, async (tx) => ((await updateCompany(id, values, tx)) && ok ? { ok: true } : { ok: false, error: "x" }) as { ok: boolean });
    await updateCompany(id, { ...values, phone: "500 2", city: "Gdynia" });
    for (const stale of [opened, null, ""]) expect(await save(stale)).toEqual({ ok: false, error: "record_newer" });
    expect(await form("company", id)).toMatchObject({ city: "Gdynia", phone: "500 2" });
    expect(await save(await version())).toEqual({ ok: true });
    expect((await history(id)).map((h) => [h.field, h.before, h.after, h.actorId, h.source]).sort()).toEqual([["city", "Gdynia", "Sopot", me, "inline"], ["phone", "500 2", "500 1", me, "inline"]]);
    expect(await saveForm(me, "company", randomUUID(), opened, async () => ({ ok: true }))).toEqual({ ok: false, error: "not_found" });
  });

  it("two saves of one form at once: one wins", async () => {
    const id = await newPerson();
    const [{ at }] = await db.select({ at: person.updatedAt }).from(person).where(eq(person.id, id));
    const save = (title: string) => saveForm(me, "person", id, at.toISOString(), (tx) => updatePerson(id, { firstName: "Jan", lastName: null, email: null, phone: null, title, companyId: null }, tx));
    expect((await Promise.all([save("A"), save("B")])).map((r) => r.ok).sort()).toEqual([false, true]);
  });
});

describe("undoField", () => {
  async function saved() {
    const id = await newPerson({ phone: "100" });
    const result = await save("person", id, "phone", { phone: "200" });
    if (!result.ok || !result.undo) throw new Error("not saved");
    return { id, undo: result.undo };
  }

  it("restores the value and deletes exactly its rows; a second use is changed", async () => {
    const { id, undo } = await saved();
    await db.insert(voiceChange).values([{ recordType: "person", recordId: id, field: "phone", source: "note", actorId: me }, { recordType: "person", recordId: id, field: "phone", source: "assistant", actorId: me, conversationId: null }]);
    expect(await undoField(me, undo)).toEqual({ ok: true, values: { phone: "100" } });
    expect((await raw("person", id)).phone).toBe("100");
    expect((await history(id)).map((r) => r.source).sort()).toEqual(["assistant", "note"]);
    expect(await undoField(me, undo)).toEqual({ ok: false, error: "changed" });
  });

  it("refused after a later change, for another member, tampered, too late or too early (AC-7)", async () => {
    const later = await saved();
    await updatePerson(later.id, { firstName: "Jan", lastName: `Inline ${t}`, email: null, phone: "300", title: null, companyId: null });
    expect(await undoField(me, later.undo)).toEqual({ ok: false, error: "changed" });
    expect((await raw("person", later.id)).phone).toBe("300");
    expect(await history(later.id)).toHaveLength(1);

    const { id, undo } = await saved();
    expect(await undoField(other, undo)).toEqual({ ok: false, error: "invalid" });
    expect(await undoField(me, forged(undo))).toEqual({ ok: false, error: "invalid" });
    expect(await undoField(me, encryptSecret("{}", "deal:undo"))).toEqual({ ok: false, error: "invalid" });
    expect(await undoField(me, undo, Date.now() + UNDO_MS + 1)).toEqual({ ok: false, error: "expired" });
    expect(await undoField(me, undo, Date.now() - 60_000)).toEqual({ ok: false, error: "expired" });
    expect((await raw("person", id)).phone).toBe("200");
  });

  it("a change back to the old value meanwhile is not undone: changed, its rows stay", async () => {
    const { id, undo } = await saved();
    expect(await save("person", id, "phone", { phone: "100" })).toMatchObject({ ok: true });
    expect(await undoField(me, undo)).toEqual({ ok: false, error: "changed" });
    expect((await raw("person", id)).phone).toBe("100");
    expect(await history(id)).toHaveLength(2);
  });

  it("its history rows gone after the write: rolled back, the value stays", async () => {
    const { id, undo } = await saved();
    await db.delete(voiceChange).where(eq(voiceChange.recordId, id));
    expect(await undoField(me, undo)).toEqual({ ok: false, error: "changed" });
    expect((await raw("person", id)).phone).toBe("200");
  });

  it("Undo and the record's deletion at once finish without a deadlock", async () => {
    for (let i = 0; i < 3; i++) {
      const { id, undo } = await saved();
      const [undone, deleted] = await Promise.all([undoField(me, undo), deletePerson(id)]);
      expect(deleted).toBe(true);
      expect([true, "changed", "not_found"]).toContain(undone.ok || undone.error);
      expect(await history(id)).toEqual([]);
    }
  });

  it("a token naming rows of another record or source deletes nothing (AC-12)", async () => {
    const { id } = await saved();
    const victim = await newPerson();
    const [row] = await db.insert(voiceChange).values({ recordType: "person", recordId: victim, field: "phone", source: "inline", actorId: me }).returning({ id: voiceChange.id });
    const forged = encryptSecret(JSON.stringify({ m: me, t: "person", r: id, u: "phone", b: { phone: "100" }, a: { phone: "200" }, c: [row.id], at: Date.now() }), "inline:undo");
    expect(await undoField(me, forged)).toEqual({ ok: false, error: "changed" });
    expect(await db.select().from(voiceChange).where(inArray(voiceChange.id, [row.id]))).toHaveLength(1);
  });

  it("a contact whose company changed meanwhile cannot come back (A6)", async () => {
    const acme = await newCompany();
    const beta = await newCompany();
    const jan = await newPerson({ companyId: acme });
    const id = await newDeal({ companyId: acme, personId: jan });
    const removed = await save("deal", id, "personId", { personId: "" });
    if (!removed.ok || !removed.undo) throw new Error("not saved");
    await updatePerson(jan, { firstName: "Jan", lastName: `Inline ${t}`, email: null, phone: null, title: null, companyId: beta });
    expect(await undoField(me, removed.undo)).toEqual({ ok: false, error: "person_not_in_company" });
    expect((await raw("deal", id)).personId).toBeNull();
    expect(await db.select().from(voiceChange).where(and(eq(voiceChange.recordId, id), eq(voiceChange.source, "inline")))).toHaveLength(1);
  });

  it("task due Undo restores date and time", async () => {
    const id = await newTask({ dueDate: "2027-01-01", dueTime: "08:00" });
    const result = await save("task", id, "due", { dueDate: "", dueTime: "" });
    if (!result.ok || !result.undo) throw new Error("not saved");
    expect(await undoField(me, result.undo)).toEqual({ ok: true, values: { dueDate: "2027-01-01", dueTime: "08:00" } });
    const [row] = await db.select({ dueDate: task.dueDate, dueTime: task.dueTime }).from(task).where(eq(task.id, id));
    expect(row).toEqual({ dueDate: "2027-01-01", dueTime: "08:00:00" });
  });
});
