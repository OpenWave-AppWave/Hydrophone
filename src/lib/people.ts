import { and, asc, count, desc, eq, ilike, inArray, isNull, or, type SQL, sql, TransactionRollbackError } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { company, deal, externalRef, person, savedView, task, voiceChange } from "@/db/schema";
import { fullName, type PersonInput } from "@/lib/crm-input";
import { eraseTokens } from "@/lib/connect/tokens";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { logoHash } from "@/lib/logo/store";
import { type Actor, memberOf } from "@/lib/origin";
import { type Conn, isForeignKeyViolation, isUniqueViolation, type Tx } from "@/lib/team";
import type { Subject } from "@/lib/queue";
import { deleteWithVoiceFiles, forgetInProposals } from "@/lib/notes";
import { deleteDoneTasks } from "@/lib/tasks";

export const PAGE_SIZE = 50;

export type SaveResult = { ok: true; id: string } | { ok: false; error: "email_taken"; personId: string; name: string } | { ok: false; error: "company_missing" | "not_found" };

export const nameSql = sql`concat_ws(' ', ${person.firstName}, ${person.lastName})`;

/** A list page's query: the search, the page, and the view's compiled filter and order (009, `lib/views/compile.ts`). */
export type ListOptions = { q?: string; page?: number; where?: SQL; orderBy?: SQL[] };

/** By the view's `orderBy` (default: newest changes first); `q` matches any part of the name, email, phone, title or company name. */
export async function listPeople({ q, page = 1, where: view, orderBy }: ListOptions) {
  const pattern = q && escapeLike(q);
  const where = and(
    pattern ? or(ilike(nameSql, pattern), ilike(person.email, pattern), ilike(person.phone, pattern), ilike(person.title, pattern), ilike(company.name, pattern)) : undefined,
    view,
  );
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: person.id,
        firstName: person.firstName,
        lastName: person.lastName,
        email: person.email,
        phone: person.phone,
        title: person.title,
        companyId: person.companyId,
        companyName: company.name,
        custom: person.custom,
        createdAt: person.createdAt,
        updatedAt: person.updatedAt,
      })
      .from(person)
      .leftJoin(company, eq(company.id, person.companyId))
      .where(where)
      .orderBy(...(orderBy ?? [desc(person.updatedAt), desc(person.id)]))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(person).leftJoin(company, eq(company.id, person.companyId)).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

export async function getPerson(id: string) {
  const [row] = await db
    .select({
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      email: person.email,
      phone: person.phone,
      title: person.title,
      companyId: person.companyId,
      companyName: company.name,
      companyLogo: logoHash,
      custom: person.custom,
      updatedAt: person.updatedAt,
    })
    .from(person)
    .leftJoin(company, eq(company.id, person.companyId))
    .where(eq(person.id, id));
  return row ?? null;
}

// The unique index and the company foreign key decide, so two saves at once cannot slip past a check.
async function saveError(error: unknown, email: string | null, conn: Conn): Promise<SaveResult> {
  if (isUniqueViolation(error) && email) {
    const [owner] = await conn.select({ id: person.id, firstName: person.firstName, lastName: person.lastName }).from(person).where(eq(person.email, email));
    // The owner was deleted between the violation and this lookup.
    return owner ? { ok: false, error: "email_taken", personId: owner.id, name: fullName(owner) } : { ok: false, error: "not_found" };
  }
  if (isForeignKeyViolation(error)) return { ok: false, error: "company_missing" };
  throw error;
}

// In a savepoint: a refused write leaves the caller's transaction usable. `custom`: the form's custom values; without
// it the stored ones stay untouched.
export async function createPerson(actor: Actor, input: PersonInput, conn: Conn = db, custom?: CustomValues): Promise<SaveResult> {
  try {
    const [row] = await conn.transaction(async (tx) => {
      const rows = await tx.insert(person).values({ ...input, createdById: memberOf(actor) }).returning({ id: person.id });
      if (custom) await saveCustom(tx, "person", rows[0].id, custom);
      return rows;
    });
    return { ok: true, id: row.id };
  } catch (error) {
    return saveError(error, input.email, conn);
  }
}

export async function updatePerson(id: string, input: PersonInput, conn: Conn = db, custom?: CustomValues): Promise<SaveResult> {
  try {
    const [row] = await conn.transaction(async (tx) => {
      const rows = await tx.update(person).set({ ...input, updatedAt: new Date() }).where(eq(person.id, id)).returning({ id: person.id });
      if (rows.length && custom) await saveCustom(tx, "person", id, custom);
      return rows;
    });
    return row ? { ok: true, id: row.id } : { ok: false, error: "not_found" };
  } catch (error) {
    return saveError(error, input.email, conn);
  }
}

/** What stands in a deal's title where a deleted person's name was; both languages see it. */
const ERASED_NAME = "Usunięta osoba";
/** 017: what the links of a sent lead keep until its person goes: the name on the person's, the title on the deal's. */
export type SentAs = { name?: string; title?: string };

/** Whether `text` holds this phone number, however its digits are grouped and with or without the country code. */
const holdsPhone = (text: string, phone: string | null) => {
  const digits = phone?.replace(/\D/g, "").slice(-9) ?? "";
  return digits.length >= 7 && text.replace(/\D/g, "").includes(digits);
};

/** `title` without `names` as whole words, the longest first. */
function without(title: string, names: (string | null | undefined)[]) {
  const words = names.filter((n): n is string => Boolean(n && n.length > 1)).sort((a, b) => b.length - a.length);
  if (!words.length) return title;
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return title.replace(whole, ERASED_NAME).replaceAll(`${ERASED_NAME} ${ERASED_NAME}`, ERASED_NAME).slice(0, 200);
}

type Held = { firstName: string; lastName: string | null; email: string | null; phone: string | null };

/**
 * K25: a deal another app sent is named after its person, so their name leaves its title with them: the name they have
 * here and the one they were sent with, which may differ. Called before the person goes, while the links still know.
 */
async function forgetInTitles(tx: Tx, personId: string, held: Held) {
  const sent = alias(externalRef, "sent_deal");
  const links = await tx
    .select({ dealId: deal.id, title: deal.title, as: sql<SentAs | null>`${externalRef.status}`, sentDeal: sql<SentAs | null>`${sent.status}` })
    .from(externalRef)
    .innerJoin(sent, and(eq(sent.connectionId, externalRef.connectionId), eq(sent.remoteId, externalRef.remoteId), eq(sent.localType, "deal")))
    .innerJoin(deal, eq(deal.id, sent.localId))
    .where(and(eq(externalRef.localType, "person"), eq(externalRef.localId, personId)))
    .orderBy(deal.id)
    .for("no key update", { of: deal });
  for (const { dealId, title, as, sentDeal } of links) {
    const [first, ...rest] = (as?.name ?? "").split(" ");
    let next = without(title, [held.email, fullName(held), held.lastName, held.lastName?.split(" ").at(-1), as?.name, rest.join(" "), rest.at(-1)]);
    if (next === title && title === sentDeal?.title) {
      // As it came, so what looks like their first name is theirs. A name cut off at the limit, or of one letter, is not
      // found at all: then the whole title goes. A title a member gave loses full and last names only.
      next = without(title, [held.firstName, first]);
      if (next === title && (title.length >= 199 || [held.firstName, first].some((n) => n?.length === 1))) next = ERASED_NAME;
    }
    if (holdsPhone(next, held.phone)) next = ERASED_NAME;
    if (next !== title) await tx.update(deal).set({ title: next, updatedAt: new Date() }).where(eq(deal.id, dealId));
    await tx.delete(voiceChange).where(and(eq(voiceChange.recordId, dealId), eq(voiceChange.field, "title")));
    await tx.update(externalRef).set({ status: sql`nullif(${externalRef.status} - 'title', '{}')` }).where(and(eq(externalRef.localType, "deal"), eq(externalRef.localId, dealId)));
  }
}

/** Saved views that look for the person: the filter goes, and their name leaves the view's own name. */
async function forgetInViews(tx: Tx, held: Held) {
  // A first name alone is a common word, and so is a last name others here have: neither tells of this person.
  const others = held.lastName && (await tx.select({ id: person.id }).from(person).where(eq(sql`lower(${person.lastName})`, held.lastName.toLowerCase())).limit(1)).length;
  const names = held.lastName ? [fullName(held), others ? null : held.lastName] : [];
  for (const view of await tx.select({ id: savedView.id, name: savedView.name, entity: savedView.entity, config: savedView.config }).from(savedView).orderBy(savedView.id).for("update")) {
    const filters = view.config.filters.filter(({ field, value }) => typeof value !== "string" || (without(value, [held.email, ...(view.entity === "person" && field === "name" ? names : names.slice(0, 1))]) === value && !holdsPhone(value, held.phone)));
    // Two views of a list cannot have one name.
    const name = without(view.name, [held.email, ...names]) === view.name && !holdsPhone(view.name, held.phone) ? view.name : `${ERASED_NAME} (${view.id.slice(0, 8)})`;
    if (name !== view.name || filters.length < view.config.filters.length) await tx.update(savedView).set({ name, config: { ...view.config, filters }, updatedAt: new Date() }).where(eq(savedView.id, view.id));
  }
}

const STAYS_SHOWN = 20;
/** Titles of the open tasks and deals a person's deletion leaves behind, for its dialog; `more`: how many are not listed. */
export async function staysWithout(personId: string) {
  const open = and(eq(task.personId, personId), isNull(task.doneAt));
  const theirs = eq(deal.personId, personId);
  const [rows, tasks, deals] = await Promise.all([
    db.select({ title: task.title }).from(task).where(open).unionAll(db.select({ title: deal.title }).from(deal).where(theirs)).limit(STAYS_SHOWN),
    db.$count(task, open),
    db.$count(deal, theirs),
  ]);
  return { titles: rows.map((r) => r.title), more: tasks + deals - rows.length };
}
export type Stays = Awaited<ReturnType<typeof staysWithout>>;

/** Final; the person's notes and done tasks go with them, open tasks stay unlinked. `purged` collects the analyses that cited the person's notes (012), for the caller to queue. `allowed`: asked under the person's lock; false leaves them. */
export function deletePerson(id: string, purged?: Subject[], allowed?: (tx: Tx) => Promise<boolean>) {
  return deleteWithVoiceFiles({ personId: id }, async (tx) => {
    await deleteDoneTasks(tx, { personId: id });
    const [held] = await tx.select({ firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone }).from(person).where(eq(person.id, id)).for("update");
    if (allowed && !(await allowed(tx))) tx.rollback();
    if (held) await forgetInTitles(tx, id, held);
    // Titles a member corrected before deleting the person: the dialog shows only the ones they have now.
    for (const table of [task, deal]) await tx.delete(voiceChange).where(and(eq(voiceChange.field, "title"), inArray(voiceChange.recordId, tx.select({ id: table.id }).from(table).where(eq(table.personId, id)))));
    const rows = await tx.delete(person).where(eq(person.id, id)).returning({ firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone });
    for (const p of rows) await eraseTokens(tx, [["OSOBA", fullName(p)], ["EMAIL", p.email], ["TELEFON", p.phone]]);
    // What voice notes changed on the person (before/after values) goes with them.
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    await forgetInProposals(tx, id);
    if (held) await forgetInViews(tx, held);
    return rows.length > 0;
  }, purged).catch((error: unknown) => {
    if (error instanceof TransactionRollbackError) return false;
    throw error;
  });
}

/**
 * The deal form's contact search: at most `limit` people whose name contains `q` (names starting with it first), only
 * `companyId`'s people when given, each with their company.
 */
export function searchPeople(q: string, companyId: string | null, limit = 20) {
  const pattern = escapeLike(q);
  const match = ilike(nameSql, pattern);
  return db
    .select({ id: person.id, label: sql<string>`${nameSql}`, companyId: person.companyId, companyName: company.name })
    .from(person)
    .leftJoin(company, eq(company.id, person.companyId))
    .where(companyId ? and(match, eq(person.companyId, companyId)) : match)
    .orderBy(sql`(${nameSql}) ilike ${pattern.slice(1)} desc`, asc(sql`lower(${nameSql})`), asc(person.id))
    .limit(limit);
}
