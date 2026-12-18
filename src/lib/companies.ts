import { and, asc, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { company, person, voiceChange } from "@/db/schema";
import type { CompanyInput } from "@/lib/crm-input";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { type ListOptions, PAGE_SIZE } from "@/lib/people";
import type { Subject } from "@/lib/queue";
import { deleteWithVoiceFiles } from "@/lib/notes";
import { deleteDoneTasks } from "@/lib/tasks";
import type { Conn } from "@/lib/team";

// Names the outer table explicitly: Drizzle renders `${company.id}` unqualified, which `person.company_id`'s table would capture.
export const peopleCount = sql<number>`(select count(*)::int from ${person} p where p.company_id = "company"."id")`;

/** By the view's `orderBy` (default: newest changes first); `q` matches any part of the name, website, phone or city. */
export async function listCompanies({ q, page = 1, where: view, orderBy }: ListOptions) {
  const pattern = q && escapeLike(q);
  const where = and(pattern ? or(ilike(company.name, pattern), ilike(company.website, pattern), ilike(company.phone, pattern), ilike(company.city, pattern)) : undefined, view);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({ id: company.id, name: company.name, website: company.website, phone: company.phone, city: company.city, people: peopleCount, custom: company.custom, createdAt: company.createdAt, updatedAt: company.updatedAt })
      .from(company)
      .where(where)
      .orderBy(...(orderBy ?? [desc(company.updatedAt), desc(company.id)]))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(company).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** The company with the people linked to it. */
export async function getCompany(id: string) {
  const [row] = await db
    .select({ id: company.id, name: company.name, website: company.website, phone: company.phone, city: company.city, custom: company.custom, updatedAt: company.updatedAt })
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

/** For the person form's company select. shortcut: every company in one native select; a search field once there are thousands. */
export function companyOptions() {
  return db.select({ id: company.id, name: company.name }).from(company).orderBy(asc(sql`lower(${company.name})`));
}

/** `custom`: the form's custom values; without it the stored ones stay untouched. */
export async function createCompany(actorId: string, input: CompanyInput, conn: Conn = db, custom?: CustomValues): Promise<string> {
  if (custom) {
    return conn.transaction(async (tx) => {
      const id = await createCompany(actorId, input, tx);
      await saveCustom(tx, "company", id, custom);
      return id;
    });
  }
  const [row] = await conn.insert(company).values({ ...input, createdById: actorId }).returning({ id: company.id });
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
  const rows = await conn.update(company).set({ ...input, updatedAt: new Date() }).where(eq(company.id, id)).returning({ id: company.id });
  return rows.length > 0;
}

/** Final; its people and open tasks stay without a company, its notes and done tasks are deleted. `purged` collects the analyses that cited the company's notes (012), for the caller to queue. */
export function deleteCompany(id: string, purged?: Subject[]) {
  return deleteWithVoiceFiles({ companyId: id }, async (tx) => {
    await deleteDoneTasks(tx, { companyId: id });
    const rows = await tx.delete(company).where(eq(company.id, id)).returning({ id: company.id });
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    return rows.length > 0;
  }, purged);
}
