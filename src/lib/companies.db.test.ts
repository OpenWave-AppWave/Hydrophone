import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { company, companyResearch } from "@/db/schema";
import { addNip, createCompany, deleteCompany, getCompany, nipTaken, updateCompany, writeRegistry } from "@/lib/companies";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";
import { randomNip } from "@/test/nip";

const t = randomBytes(3).toString("hex");
let actor = "";
const base = { name: `Rejestr ${t}`, website: null, phone: null, city: null };
const row = async (id: string) => (await db.select().from(company).where(eq(company.id, id)))[0];

beforeAll(async () => {
  const member = await createMember(`companies.${t}@db-test.example`, "Registry", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
});

afterAll(async () => {
  await db.delete(company).where(eq(company.createdById, actor));
  await db.$client.end();
});

describe("NIP (013)", () => {
  it("is unique: a duplicate is refused and names the company that has it", async () => {
    const nip = randomNip();
    const first = await createCompany(actor, { ...base, nip });
    const error = await createCompany(actor, { ...base, name: `Druga ${t}`, nip }).catch((e: unknown) => e);
    expect(await nipTaken(error, nip)).toEqual({ error: "nip_taken", owner: { id: first, name: base.name } });
    const other = await createCompany(actor, { ...base, name: `Trzecia ${t}` });
    const update = await updateCompany(other, { ...base, nip }).catch((e: unknown) => e);
    expect(await nipTaken(update, nip)).toMatchObject({ error: "nip_taken" });
    await expect(nipTaken(new Error("other"), nip)).rejects.toThrow("other");
    // The check constraint refuses anything but ten digits.
    await expect(db.update(company).set({ nip: "12345" }).where(eq(company.id, other))).rejects.toThrow();
  });

  it("a changed NIP empties the facts of the old one; the same NIP keeps them", async () => {
    const nip = randomNip();
    const id = await createCompany(actor, { ...base, nip });
    await writeRegistry(db, id, nip, { facts: { legalName: "OLD", vatStatus: "active", regon: "000000001" }, answered: ["vat"] });
    await updateCompany(id, { ...base, nip });
    expect(await row(id)).toMatchObject({ legalName: "OLD", vatStatus: "active", registrySources: ["vat"] });
    await updateCompany(id, { ...base, nip: randomNip() });
    expect(await row(id)).toMatchObject({ legalName: null, vatStatus: null, regon: null, registrySources: null, registryCheckedAt: null });
  });
});

describe("writeRegistry", () => {
  it("writes only the answering registries' columns; city and website only when empty; never the name", async () => {
    const nip = randomNip();
    const id = await createCompany(actor, { ...base, city: "Sopot", nip });
    await writeRegistry(db, id, nip, { facts: { legalName: "ACME SPÓŁKA", vatStatus: "active", legalForm: "SPÓŁKA", pkd: "62.01.Z X", registryRequestId: "r1" }, answered: ["vat", "krs"] });
    const at = new Date("2026-12-18T10:00:00Z");
    await writeRegistry(db, id, nip, { facts: { legalName: "ACME GUS", registeredAddress: "DŁUGA 5, 80-001 GDAŃSK", city: "Gdańsk", website: "https://www.acme-fake.pl" }, answered: ["gus"] }, at);
    expect(await row(id)).toMatchObject({
      name: base.name,
      legalName: "ACME GUS",
      vatStatus: "active",
      legalForm: "SPÓŁKA",
      pkd: "62.01.Z X",
      registryRequestId: "r1",
      registeredAddress: "DŁUGA 5, 80-001 GDAŃSK",
      city: "Sopot",
      website: "https://www.acme-fake.pl",
      registrySources: ["gus"],
      registryCheckedAt: at,
    });
    // Nothing answered: nothing written.
    expect(await writeRegistry(db, id, nip, { facts: {}, answered: [] })).toBe(false);
    expect((await row(id)).registryCheckedAt).toEqual(at);
  });

  it("writes nothing when the NIP changed while the registries were asked", async () => {
    const asked = randomNip();
    const id = await createCompany(actor, { ...base, nip: asked });
    // A member saved another NIP meanwhile: the answer for the old one is dropped.
    await updateCompany(id, { ...base, nip: randomNip() });
    expect(await writeRegistry(db, id, asked, { facts: { legalName: "OLD NIP'S NAME" }, answered: ["vat"] })).toBe(false);
    expect(await row(id)).toMatchObject({ legalName: null, registryCheckedAt: null });
  });
});

describe("addNip", () => {
  it("sets a NIP only on a company that still has none", async () => {
    const id = await createCompany(actor, base);
    const first = randomNip();
    expect(await addNip(id, first)).toBe(true);
    // A second panel open since before: refused, the first NIP stays.
    expect(await addNip(id, randomNip())).toBe(false);
    expect((await row(id)).nip).toBe(first);
  });
});

describe("description (FR-011)", () => {
  it("a changed description loses its web sources; an unchanged one keeps them", async () => {
    const id = await createCompany(actor, { ...base, description: "Robi oprogramowanie." });
    const sources = [{ url: "https://acme.example/", title: "Acme" }];
    await db.update(company).set({ descriptionSources: sources }).where(eq(company.id, id));
    await updateCompany(id, { ...base, city: "Gdynia", description: "Robi oprogramowanie." });
    expect((await getCompany(id))?.descriptionSources).toEqual(sources);
    await updateCompany(id, { ...base, description: "Robi oprogramowanie i sprzęt." });
    expect(await getCompany(id)).toMatchObject({ description: "Robi oprogramowanie i sprzęt.", descriptionSources: null });
  });
});

describe("company research rows", () => {
  it("go with the company", async () => {
    const id = await createCompany(actor, base);
    await db.insert(companyResearch).values({ companyId: id, domain: "acme.example", locale: "pl", requestedById: actor });
    expect(await deleteCompany(id)).toBe(true);
    expect(await db.$count(companyResearch, eq(companyResearch.companyId, id))).toBe(0);
  });
});
