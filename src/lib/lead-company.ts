import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { company, deal, note, person } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { mailDomain, ownDomain } from "@/lib/domains";
import { setCompany } from "@/lib/inline-edit";
import { lockStage } from "@/lib/pipelines";
import type { Tx } from "@/lib/team";

/** 018: the company of a lead, made or linked right on the person's or deal's page. */
export type LeadSubject = { type: "person" | "deal"; id: string };
export type SimilarCompany = { id: string; name: string };

/** Companies we may already have it as: the same website's domain or the same name. */
export function similarCompanies(website: string | null, name: string | null): Promise<SimilarCompany[]> {
  const domain = ownDomain(website);
  const same = [
    ...(domain ? [sql`regexp_replace(lower(${company.website}), '^https?://(www\\.)?([^/:?#]*).*$', '\\2') = ${domain}`] : []),
    ...(name?.trim() ? [sql`lower(${company.name}) = lower(${name.trim()})`] : []),
  ];
  return same.length ? db.select({ id: company.id, name: company.name }).from(company).where(or(...same)).orderBy(asc(company.createdAt)).limit(3) : Promise.resolve([]);
}

const openWithout = and(isNull(deal.companyId), isNull(deal.closedAt));

/** What the form starts with, or the contact's company, which a deal's company has to be. Null: it has one, or is gone. */
export async function leadCompany({ type, id }: LeadSubject) {
  const of = { personId: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email, theirs: person.companyId, companyName: company.name };
  const [row] =
    type === "person"
      ? await db.select(of).from(person).leftJoin(company, eq(company.id, person.companyId)).where(and(eq(person.id, id), isNull(person.companyId)))
      : await db.select(of).from(deal).leftJoin(person, eq(person.id, deal.personId)).leftJoin(company, eq(company.id, person.companyId)).where(and(eq(deal.id, id), isNull(deal.companyId)));
  if (!row) return null;
  if (row.theirs) return { contactCompany: { id: row.theirs, name: row.companyName! } };
  const withDeal = sql<boolean>`${note.received}->>'dealId' = ${id}`;
  const [[sent], deals] = await Promise.all([
    db
      .select({ name: sql<string>`${note.received}->>'company'` })
      .from(note)
      .where(and(or(row.personId ? eq(note.personId, row.personId) : undefined, withDeal), sql`${note.received}->>'company' <> ''`))
      .orderBy(desc(withDeal), desc(note.createdAt))
      .limit(1),
    row.personId ? db.$count(deal, and(eq(deal.personId, row.personId), openWithout, type === "deal" ? sql`${deal.id} <> ${id}` : undefined)) : 0,
  ]);
  const name = sent?.name ?? "";
  const website = mailDomain(row.email) ?? "";
  return { person: row.personId && fullName({ firstName: row.firstName!, lastName: row.lastName }), deals, name, website, similar: await similarCompanies(website && `https://${website}`, name) };
}

/** The record got another company, or is gone: the caller's transaction rolls back. */
export class LinkRefused extends Error {}

/**
 * Links the company to the person (a deal's contact: they have to be in its company), the deal, and the person's other
 * open deals without one; each with its history. A deal of theirs that cannot be saved is left as it is.
 */
export async function linkCompany(tx: Tx, memberId: string, { type, id }: LeadSubject, companyId: string) {
  const [of] = type === "deal" ? await tx.select({ personId: deal.personId }).from(deal).where(eq(deal.id, id)) : [{ personId: id }];
  if (!of) throw new LinkRefused();
  const theirs = or(type === "deal" ? eq(deal.id, id) : undefined, of.personId ? and(eq(deal.personId, of.personId), openWithout) : undefined);
  // Stages, deals, then the person: the order in which every other save takes them.
  const found = await tx.select({ id: deal.id, stageId: deal.stageId }).from(deal).where(theirs);
  for (const stageId of [...new Set(found.map((d) => d.stageId))].sort()) await lockStage(tx, stageId);
  const deals = found.length ? await tx.select({ id: deal.id }).from(deal).where(and(inArray(deal.id, found.map((d) => d.id)), theirs)).orderBy(deal.id).for("update") : [];
  if (of.personId && !(await setCompany(tx, memberId, "person", of.personId, companyId)).ok) throw new LinkRefused();
  for (const d of deals) if (!(await setCompany(tx, memberId, "deal", d.id, companyId)).ok && d.id === id) throw new LinkRefused();
}
