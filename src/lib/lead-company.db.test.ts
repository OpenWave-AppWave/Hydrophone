import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { company, deal, person, voiceChange } from "@/db/schema";
import { createCompany } from "@/lib/companies";
import { dealInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal } from "@/lib/deals";
import { leadCompany, type LeadSubject, linkCompany, LinkRefused, similarCompanies } from "@/lib/lead-company";
import type { Actor } from "@/lib/origin";
import { createPerson } from "@/lib/people";
import { saveReceived } from "@/lib/received";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";

const app: Exclude<Actor, string> = { memberId: null, origin: { kind: "connection", id: randomUUID(), name: "MailOcean" } };
let st: Sales;
let me: string;
beforeAll(async () => {
  st = await sales();
  const made = await createMember(`lead.${tag()}@db-test.example`, "Lead", `db-test-${tag()}${tag()}`);
  if (!made.ok) throw new Error(made.error);
  me = made.userId;
});

const tag = () => randomBytes(4).toString("hex");
const someone = async (email: string | null, companyId: string | null = null) => {
  const made = await createPerson(me, { firstName: "Jan", lastName: "Kowalski", email, phone: null, title: null, companyId });
  if (!made.ok) throw new Error(made.error);
  return made.id;
};
const aDeal = async (personId: string | null, { companyId = "", won = false } = {}) => {
  const made = await createDeal(me, dealInput.parse({ title: "Szansa", amount: "", currency: "PLN", pipelineId: st.id, stageId: won ? st.won : st.lead, ownerId: "", companyId, personId: personId ?? "", expectedClose: "", lostReason: "" }));
  if (!made.ok) throw new Error(made.error);
  return made.id;
};
const aCompany = (name: string, website: string | null = null) => createCompany(me, { name, website, phone: null, city: null });
const link = (subject: LeadSubject, companyId: string) => db.transaction((tx) => linkCompany(tx, me, subject, companyId));
const companyOf = async (dealId: string) => (await db.select({ id: deal.companyId }).from(deal).where(eq(deal.id, dealId)))[0].id;
const companyOfPerson = async (id: string) => (await db.select({ id: person.companyId }).from(person).where(eq(person.id, id)))[0].id;

it("a person's new company goes to them and to their open deals without one, each with its history", async () => {
  const t = tag();
  const jan = await someone(`jan@acme-${t}.pl`);
  const [open, won, elsewhere] = [await aDeal(jan), await aDeal(jan, { won: true }), await aDeal(await someone(null))];
  await saveReceived(db, app, jan, { type: "email", dealId: open, sentBy: null, company: `ACME ${t}`, subject: "x", from: "x", receivedAt: new Date().toISOString(), verified: true, truncated: false });
  expect(await leadCompany({ type: "person", id: jan })).toEqual({ person: "Jan Kowalski", deals: 1, name: `ACME ${t}`, website: `acme-${t}.pl`, similar: [] });
  const id = await aCompany("ACME");
  await link({ type: "person", id: jan }, id);
  expect([await companyOfPerson(jan), await companyOf(open), await companyOf(won), await companyOf(elsewhere)]).toEqual([id, id, null, null]);
  for (const recordId of [jan, open]) expect(await db.select({ after: voiceChange.after, by: voiceChange.actorId }).from(voiceChange).where(and(eq(voiceChange.recordId, recordId), eq(voiceChange.field, "companyId")))).toEqual([{ after: id, by: me }]);
  expect(await leadCompany({ type: "person", id: jan })).toBeNull();
});

it("at a deal, its contact gets the company too, and so do their other open deals", async () => {
  const jan = await someone(null);
  const [here, other, alone] = [await aDeal(jan, { won: true }), await aDeal(jan), await aDeal(null)];
  expect(await leadCompany({ type: "deal", id: here })).toMatchObject({ person: "Jan Kowalski", deals: 1, name: "", website: "" });
  expect(await leadCompany({ type: "deal", id: alone })).toMatchObject({ person: null, deals: 0 });
  const id = await aCompany("Firma");
  await link({ type: "deal", id: here }, id);
  await link({ type: "deal", id: alone }, id);
  expect([await companyOfPerson(jan), await companyOf(here), await companyOf(other), await companyOf(alone)]).toEqual([id, id, id, id]);
});

it("a contact who has a company: the deal is offered that one, and takes no other", async () => {
  const [theirs, another] = [await aCompany("Ich"), await aCompany("Inna")];
  const jan = await someone(null, theirs);
  const id = await aDeal(jan);
  expect(await leadCompany({ type: "deal", id })).toEqual({ contactCompany: { id: theirs, name: "Ich" } });
  await expect(link({ type: "deal", id }, another)).rejects.toThrow(LinkRefused);
  expect(await companyOf(id)).toBeNull();
  // Their other deals are not mentioned there, so they stay.
  const other = await aDeal(jan);
  await link({ type: "deal", id }, theirs);
  expect([await companyOf(id), await companyOf(other)]).toEqual([theirs, null]);
});

it("a company somebody else chose meanwhile stays, and the new one is not made", async () => {
  const [jan, theirs] = [await someone(null), await aCompany("Szybsza")];
  await link({ type: "person", id: jan }, theirs);
  const name = `Spóźniona ${tag()}`;
  await expect(db.transaction(async (tx) => linkCompany(tx, me, { type: "person", id: jan }, await createCompany(me, { name, website: null, phone: null, city: null }, tx)))).rejects.toThrow(LinkRefused);
  expect(await companyOfPerson(jan)).toBe(theirs);
  expect(await db.$count(company, eq(company.name, name))).toBe(0);
  for (const type of ["person", "deal"] as const) await expect(link({ type, id: randomUUID() }, theirs)).rejects.toThrow(LinkRefused);
});

it("finds a company we have by its domain or name; free mail and shared sites say nothing", async () => {
  const t = tag();
  const id = await aCompany(`Żółw ${t}`, `https://WWW.zolw-${t}.pl/kontakt?x=1`);
  const found = async (website: string | null, name: string | null) => (await similarCompanies(website, name)).map((c) => c.id);
  expect(await found(`http://zolw-${t}.pl`, null)).toEqual([id]);
  expect(await found(null, ` żółw ${t} `)).toEqual([id]);
  const polish = await aCompany(`Ź ${t}`, `https://żółw-${t}.pl`);
  expect(await found(`https://www.żółw-${t}.pl/o-nas`, null)).toEqual([polish]);
  expect(await found(`https://sklep.zolw-${t}.pl`, `Żółw`)).toEqual([]);
  await aCompany(`Profil ${t}`, "https://www.facebook.com/profil");
  expect(await found("https://facebook.com/inny", null)).toEqual([]);
  expect(await leadCompany({ type: "person", id: await someone(`${t}@gmail.com`) })).toMatchObject({ website: "" });
});

it("a deal deleted or given another contact while this waits for it takes no company with it", async () => {
  for (const change of ["delete", "contact"]) {
    const jan = await someone(null);
    const id = await aDeal(jan);
    const companyId = await aCompany("Firma");
    let waiting: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select({ id: deal.id }).from(deal).where(eq(deal.id, id)).for("update");
      waiting = link({ type: "deal", id }, companyId).then(() => "linked", (error) => error);
      await new Promise((done) => setTimeout(done, 300));
      if (change === "delete") await tx.delete(deal).where(eq(deal.id, id));
      else await tx.update(deal).set({ personId: null }).where(eq(deal.id, id));
    });
    expect(await waiting!).toBeInstanceOf(LinkRefused);
    expect(await companyOfPerson(jan)).toBeNull();
  }
});
