import { and, asc, count, desc, eq, ilike, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { company, person, type RegistrySource, voiceChange } from "@/db/schema";
import type { CompanyInput } from "@/lib/crm-input";
import { eraseTokens } from "@/lib/connect/tokens";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { logoDue, logoHash } from "@/lib/logo/store";
import { type Actor, memberOf } from "@/lib/origin";
import { type ListOptions, PAGE_SIZE } from "@/lib/people";
import type { Subject } from "@/lib/queue";
import { deleteWithVoiceFiles, forgetInProposals } from "@/lib/notes";
import { deleteDoneTasks } from "@/lib/tasks";
import type { Facts } from "@/lib/registry/lookup";
import { type Conn, isUniqueViolation } from "@/lib/team";

// Names the outer table explicitly: Drizzle renders `${company.id}` unqualified, which `person.company_id`'s table would capture.
export const peopleCount = sql<number>`(select count(*)::int from ${person} p where p.company_id = "company"."id")`;

/** By the view's `orderBy` (default: newest changes first); `q` matches any part of the name, website, phone or city. */
export async function listCompanies({ q, page = 1, where: view, orderBy }: ListOptions) {
  const pattern = q && escapeLike(q);
  const where = and(pattern ? or(ilike(company.name, pattern), ilike(company.website, pattern), ilike(company.phone, pattern), ilike(company.city, pattern)) : undefined, view);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({ id: company.id, name: company.name, logo: logoHash, website: company.website, phone: company.phone, city: company.city, people: peopleCount, ...registryColumns, description: company.description, custom: company.custom, createdAt: company.createdAt, updatedAt: company.updatedAt })
      .from(company)
      .where(where)
      .orderBy(...(orderBy ?? [desc(company.updatedAt), desc(company.id)]))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(company).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** 013: the registry facts (registry/lookup.ts); a NIP change empties them, they belong to the old number. */
const registryColumns = {
  nip: company.nip,
  regon: company.regon,
  krs: company.krs,
  legalName: company.legalName,
  legalForm: company.legalForm,
  pkd: company.pkd,
  registeredAddress: company.registeredAddress,
  vatStatus: company.vatStatus,
  registrySources: company.registrySources,
  registryRequestId: company.registryRequestId,
  registryCheckedAt: company.registryCheckedAt,
};

/** The company with the people linked to it. */
export async function getCompany(id: string) {
  const [row] = await db
    .select({
      id: company.id,
      name: company.name,
      website: company.website,
      phone: company.phone,
      city: company.city,
      ...registryColumns,
      description: company.description,
      descriptionSources: company.descriptionSources,
      logo: logoHash,
      logoDue,
      custom: company.custom,
      updatedAt: company.updatedAt,
    })
    .from(company)
    .where(eq(company.id, id));
  if (!row) return null;
  const people = await db
    .select({ id: person.id, firstName: person.firstName, lastName: person.lastName, title: person.title, email: person.email })
    .from(person)
    .where(eq(person.companyId, id))
    .orderBy(asc(sql`lower(${person.firstName})`), asc(person.id));
  return { ...row, people };
}

/** A company's name (null when it does not exist), for a form opened with that company picked. */
export async function companyName(id: string) {
  const [row] = await db.select({ name: company.name }).from(company).where(eq(company.id, id));
  return row?.name ?? null;
}

/** `custom`: the form's custom values; without it the stored ones stay untouched. */
export async function createCompany(actor: Actor, input: CompanyInput, conn: Conn = db, custom?: CustomValues): Promise<string> {
  if (custom) {
    return conn.transaction(async (tx) => {
      const id = await createCompany(actor, input, tx);
      await saveCustom(tx, "company", id, custom);
      return id;
    });
  }
  const [row] = await conn.insert(company).values({ ...input, createdById: memberOf(actor) }).returning({ id: company.id });
  return row.id;
}

/** False when the company no longer exists. */
export async function updateCompany(id: string, input: CompanyInput, conn: Conn = db, custom?: CustomValues): Promise<boolean> {
  if (custom) {
    return conn.transaction(async (tx) => {
      if (!(await updateCompany(id, input, tx))) return false;
      await saveCustom(tx, "company", id, custom);
      return true;
    });
  }
  const set: Record<string, unknown> = { ...input, updatedAt: new Date() };
  // A changed description is no longer the confirmed web summary (FR-011); facts of another NIP do not apply.
  if (input.description !== undefined) set.descriptionSources = keepUnless(company.description, input.description, company.descriptionSources);
  if (input.nip !== undefined) for (const [key, column] of Object.entries(registryColumns)) if (key !== "nip") set[key] = keepUnless(company.nip, input.nip, column);
  const rows = await conn.update(company).set(set).where(eq(company.id, id)).returning({ id: company.id });
  return rows.length > 0;
}

const keepUnless = (column: AnyPgColumn, value: string | null, kept: AnyPgColumn): SQL => sql`case when ${column} is not distinct from ${value}::text then ${kept} else null end`;

/**
 * The company that has this NIP when `error` is the NIP's unique violation (FR-002: `nip_taken` with a link);
 * rethrows anything else.
 */
export async function nipTaken(error: unknown, nip: string | null | undefined) {
  if (!isUniqueViolation(error) || !nip) throw error;
  const owner = await nipOwner(nip);
  return owner ? ({ error: "nip_taken", owner } as const) : ({ error: "not_found" } as const);
}

/** The company that has this NIP, other than `exceptId` (the one being edited). */
export async function nipOwner(nip: string, exceptId?: string) {
  const [owner] = await db
    .select({ id: company.id, name: company.name })
    .from(company)
    .where(and(eq(company.nip, nip), exceptId ? ne(company.id, exceptId) : undefined));
  return owner;
}

/** The company's NIP (null: none yet), undefined when the company does not exist. */
export async function companyNip(id: string) {
  const [row] = await db.select({ nip: company.nip }).from(company).where(eq(company.id, id));
  return row?.nip;
}

/**
 * Sets the NIP of a company that has none (the research panel's field); false when it got one (or was deleted)
 * meanwhile. A taken NIP throws the unique violation.
 */
export async function addNip(id: string, nip: string) {
  const rows = await db.update(company).set({ nip, updatedAt: new Date() }).where(and(eq(company.id, id), isNull(company.nip))).returning({ id: company.id });
  return rows.length > 0;
}

/**
 * Writes what the registries answered about `nip` (FR-004/005): only the columns in `facts` (those of answering
 * registries), the check time and sources; city and website only when empty; the name never. Nothing when the
 * company's NIP changed while the registries were asked (the facts belong to the old one).
 */
export async function writeRegistry(conn: Conn, id: string, nip: string, { facts, answered }: { facts: Facts; answered: RegistrySource[] }, at = new Date()) {
  if (!answered.length) return false;
  const { city, website, ...columns } = facts;
  const rows = await conn
    .update(company)
    .set({
      ...columns,
      registrySources: answered,
      registryCheckedAt: at,
      ...(city !== undefined && { city: sql`coalesce(${company.city}, ${city})` }),
      ...(website !== undefined && { website: sql`coalesce(${company.website}, ${website})` }),
      updatedAt: new Date(),
    })
    .where(and(eq(company.id, id), eq(company.nip, nip)))
    .returning({ id: company.id });
  return rows.length > 0;
}

/** Final; its people and open tasks stay without a company, its notes and done tasks are deleted. `purged` collects the analyses that cited the company's notes (012), for the caller to queue. */
export function deleteCompany(id: string, purged?: Subject[]) {
  return deleteWithVoiceFiles({ companyId: id }, async (tx) => {
    await deleteDoneTasks(tx, { companyId: id });
    const rows = await tx.delete(company).where(eq(company.id, id)).returning({ name: company.name, legalName: company.legalName, phone: company.phone, address: company.registeredAddress, nip: company.nip, regon: company.regon });
    for (const c of rows) await eraseTokens(tx, [["FIRMA", c.name], ["OSOBA", c.legalName], ["TELEFON", c.phone], ["ADRES", c.address], ["ID", c.nip], ["ID", c.regon]]);
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    await forgetInProposals(tx, id);
    return rows.length > 0;
  }, purged);
}
