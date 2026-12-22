import { and, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { company, deal, externalRef, person, user, voiceChange } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { company as companyName, isLegalEntity, pii, safe, type Subject } from "@/lib/ocean/pii";

/** What a text or a row is about; all ids may be missing. */
export type Link = { personId?: string | null; companyId?: string | null; dealId?: string | null };
// shortcut: names of the 300 last changed people of a company and of 300 members are looked for; raise when a company has more.
const MAX_PEOPLE = 300;

/** The records of these people and companies, without the team: whose tokens a proposal about them may use (K24). */
export const recordIds = (subjects: Subject[]) => [...new Set(subjects.map((s) => s.id))].filter((id) => !id.startsWith("member:"));

/**
 * 017 (K18, K21): whose data may stand in a text, by the record the text was written about, never by the screen that shows
 * it: a person and their colleagues, a deal's contact and the people of its company, a company's people, the company itself
 * and the team, whose members run companies and sign notes too. The reading tools and the proposals must use exactly this list. Loads what `links` need in one go.
 */
export async function peopleAround(links: Link[]) {
  const ids = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => Boolean(v)))];
  const dealIds = ids(links.map((l) => l.dealId));
  const deals = new Map((dealIds.length ? await db.select({ id: deal.id, personId: deal.personId, companyId: deal.companyId }).from(deal).where(inArray(deal.id, dealIds)) : []).map((d) => [d.id, d]));
  const columns = { id: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone, companyId: person.companyId };
  const named = ids([...links.map((l) => l.personId), ...[...deals.values()].map((d) => d.personId)]);
  const own = named.length ? await db.select(columns).from(person).where(inArray(person.id, named)) : [];
  const firmIds = ids([...links.map((l) => l.companyId), ...[...deals.values()].map((d) => d.companyId), ...own.map((p) => p.companyId)]);
  const ranked = db
    .select({ ...columns, rank: sql<number>`row_number() over (partition by ${person.companyId} order by ${person.updatedAt} desc)`.as("rank") })
    .from(person)
    .where(inArray(person.companyId, firmIds))
    .as("ranked");
  const [firms, colleagues] = firmIds.length
    ? await Promise.all([
        db.select({ id: company.id, name: company.name, legalName: company.legalName, krs: company.krs, phone: company.phone, address: company.registeredAddress, nip: company.nip, regon: company.regon }).from(company).where(inArray(company.id, firmIds)),
        db.select().from(ranked).where(lte(ranked.rank, MAX_PEOPLE)).orderBy(ranked.rank),
      ])
    : [[], []];
  // Names their leads were sent with: a deal's title may hold one the person does not have here.
  const contacts = [...new Set([...own, ...colleagues].map((p) => p.id))];
  const sentAs = contacts.length ? await db.select({ id: externalRef.localId, name: sql<string | null>`${externalRef.status}->>'name'` }).from(externalRef).where(and(eq(externalRef.localType, "person"), inArray(externalRef.localId, contacts), isNotNull(externalRef.status))) : [];
  // Notes from before a rename still say the earlier one, where the history knows it.
  const earlier = contacts.length ? await db.select({ id: voiceChange.recordId, field: voiceChange.field, before: sql<string>`${voiceChange.before} #>> '{}'` }).from(voiceChange).where(and(eq(voiceChange.recordType, "person"), inArray(voiceChange.recordId, contacts), inArray(voiceChange.field, ["firstName", "lastName"]), isNotNull(voiceChange.before))) : [];
  const members: Subject[] = (await db.select({ id: user.id, name: user.name }).from(user).orderBy(desc(user.createdAt)).limit(MAX_PEOPLE)).map((m) => ({ id: `member:${m.id}`, name: m.name }));

  const people = new Map([...own, ...colleagues].map((p) => [p.id, p]));
  const companies = new Map(firms.map((c) => [c.id, c]));
  const team = new Map<string, string[]>();
  for (const p of colleagues) if (p.companyId) team.set(p.companyId, [...(team.get(p.companyId) ?? []), p.id]);

  const personSubject = (id: string): Subject[] => {
    const p = people.get(id);
    if (!p) return [];
    const others = [...sentAs.filter((s) => s.id === id).map((s) => s.name), ...earlier.filter((c) => c.id === id).map((c) => fullName(c.field === "lastName" ? { firstName: p.firstName, lastName: c.before } : { firstName: c.before, lastName: p.lastName }))];
    return [{ id, name: fullName(p), email: p.email, phone: p.phone }, ...[...new Set(others)].flatMap((name) => (name && name !== fullName(p) ? [{ id, name }] : []))];
  };
  const companySubject = (id: string): Subject[] => {
    const c = companies.get(id);
    if (!c) return [];
    const numbers = [c.nip, c.regon].filter((n): n is string => Boolean(n));
    // A sole trader's registered name is their own; a legal entity's is no secret.
    const legal = isLegalEntity(c.name, c.krs) || Boolean(c.legalName && isLegalEntity(c.legalName));
    return [{ id, name: legal ? null : c.legalName, company: c.krs ? null : c.name, phone: c.phone, address: c.address, ids: numbers }];
  };
  const placeOf = (link: Link) => {
    const d = link.dealId ? deals.get(link.dealId) : undefined;
    const personId = link.personId ?? d?.personId ?? null;
    return { personId, companyId: link.companyId ?? d?.companyId ?? (personId ? (people.get(personId)?.companyId ?? null) : null) };
  };
  const subjects = (link: Link): Subject[] => {
    const { personId, companyId } = placeOf(link);
    const others = companyId ? (team.get(companyId) ?? []).filter((id) => id !== personId) : [];
    return [...(personId ? personSubject(personId) : []), ...(companyId ? companySubject(companyId) : []), ...others.flatMap(personSubject), ...members];
  };
  return {
    subjects,
    /** `{ id, name }` of a person or company for an answer, the name as a token (a company's unless surely a legal entity). */
    person: (id: string | null) => (id && people.has(id) ? { id: safe(id), name: pii("OSOBA", fullName(people.get(id)!), id) } : null),
    company: (id: string | null) => {
      const c = id ? companies.get(id) : undefined;
      return c ? { id: safe(c.id), name: companyName(c.name, subjects({ companyId: c.id }), c.krs) } : null;
    },
    placeOf,
  };
}
