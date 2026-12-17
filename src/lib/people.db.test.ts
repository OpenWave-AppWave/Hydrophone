import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { note, person } from "@/db/schema";
import { createCompany, deleteCompany, getCompany, listCompanies } from "@/lib/companies";
import { personInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { addNote } from "@/lib/notes";
import { createPerson, deletePerson, getPerson, listPeople, updatePerson } from "@/lib/people";
import { createMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
let actor = "";
const input = (fields: Record<string, string>) => personInput.parse({ firstName: "", lastName: "", email: "", phone: "", title: "", companyId: "", ...fields });
async function newPerson(fields: Record<string, string>) {
  const result = await createPerson(actor, input(fields));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}

beforeAll(async () => {
  const result = await createMember(`crm.${tag()}@db-test.example`, "CRM tester", `db-test-${tag()}${tag()}`);
  if (!result.ok) throw new Error(result.error);
  actor = result.userId;
});

afterAll(async () => {
  await db.$client.end();
});

describe("listPeople", () => {
  it("finds people by part of the name, email or company, case-insensitively with Polish letters", async () => {
    const t = tag();
    const companyId = await createCompany(actor, { name: `Żuraw ${t}`, website: null, phone: null, city: null });
    const lukasz = await newPerson({ firstName: "Łukasz", lastName: `Nowak${t}`, email: `lukasz.${t}@firma.pl` });
    const other = await newPerson({ firstName: "Anna", lastName: t, companyId });
    const ids = async (q: string) => (await listPeople({ q })).rows.map((r) => r.id);
    expect(await ids(`łukasz nowak${t}`)).toEqual([lukasz]);
    expect(await ids(`NOWAK${t}`)).toEqual([lukasz]);
    expect(await ids(`lukasz.${t}@`)).toEqual([lukasz]);
    expect(await ids(`żuraw ${t}`)).toEqual([other]);
    const list = await listPeople({ q: t });
    expect(list.total).toBe(2);
    // Newest change first.
    expect(list.rows.map((r) => r.id)).toEqual([other, lukasz]);
    expect(list.rows[0].companyName).toBe(`Żuraw ${t}`);
  });

  it("matches LIKE wildcards literally", async () => {
    const t = tag();
    const percent = await newPerson({ firstName: "Proc", lastName: `${t}%x` });
    await newPerson({ firstName: "Proc", lastName: `${t}ax` });
    expect((await listPeople({ q: `${t}%` })).rows.map((r) => r.id)).toEqual([percent]);
    expect((await listPeople({ q: `${t}_x` })).total).toBe(0);
  });

  it("pages by 50", async () => {
    const t = tag();
    await db.insert(person).values(Array.from({ length: 51 }, (_, i) => ({ firstName: `Page${t}`, lastName: String(i), createdById: actor })));
    const first = await listPeople({ q: `Page${t}` });
    const second = await listPeople({ q: `Page${t}`, page: 2 });
    expect([first.rows.length, second.rows.length, first.pages, first.total]).toEqual([50, 1, 2, 51]);
  });
});

describe("email uniqueness", () => {
  it("refuses an email that differs only in case and spaces and names the owner", async () => {
    const t = tag();
    const owner = await newPerson({ firstName: "A", email: `a.${t}@firma.pl` });
    expect(await createPerson(actor, input({ firstName: "B", email: ` A.${t}@Firma.pl ` }))).toEqual({ ok: false, error: "email_taken", personId: owner, name: "A" });
    const second = await newPerson({ firstName: "C" });
    expect(await updatePerson(second, input({ firstName: "C", email: `a.${t}@firma.pl` }))).toEqual({ ok: false, error: "email_taken", personId: owner, name: "A" });
    expect(await updatePerson(owner, input({ firstName: "A2", email: `a.${t}@firma.pl` }))).toEqual({ ok: true, id: owner });
  });

  it("allows many people without an email", async () => {
    await newPerson({ firstName: "No email" });
    await newPerson({ firstName: "No email" });
  });
});

describe("deleting", () => {
  it("refuses a company that no longer exists", async () => {
    const companyId = await createCompany(actor, { name: "Gone", website: null, phone: null, city: null });
    await deleteCompany(companyId);
    expect(await createPerson(actor, input({ firstName: "X", companyId }))).toEqual({ ok: false, error: "company_missing" });
  });

  it("deleting a company keeps its people without a company and removes its notes", async () => {
    const companyId = await createCompany(actor, { name: `Acme ${tag()}`, website: null, phone: null, city: null });
    const people = [await newPerson({ firstName: "P1", companyId }), await newPerson({ firstName: "P2", companyId }), await newPerson({ firstName: "P3", companyId })];
    expect((await getCompany(companyId))?.people).toHaveLength(3);
    expect((await listCompanies({ q: (await getCompany(companyId))?.name })).rows[0].people).toBe(3);
    await addNote(actor, { companyId }, "company note");
    expect(await deleteCompany(companyId)).toBe(true);
    for (const id of people) expect((await getPerson(id))?.companyId).toBeNull();
    expect(await db.select().from(note).where(eq(note.companyId, companyId))).toEqual([]);
    expect(await getCompany(companyId)).toBeNull();
  });

  it("deleting a person removes their notes", async () => {
    const id = await newPerson({ firstName: "Noted" });
    await addNote(actor, { personId: id }, "first");
    expect(await deletePerson(id)).toBe(true);
    expect(await db.select().from(note).where(eq(note.personId, id))).toEqual([]);
    expect(await deletePerson(id)).toBe(false);
  });
});
