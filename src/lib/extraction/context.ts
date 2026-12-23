import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { company, deal, person, pipelineStage, task } from "@/db/schema";
import type { CustomFieldDef, StageKind } from "@/lib/crm-constants";
import { fullName } from "@/lib/crm-input";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import type { Candidates, Option, Payload, RecordType } from "@/lib/extraction/schema";
import { amountInput } from "@/lib/money";
import { activePipelines } from "@/lib/pipelines";
import type { Conn, Tx } from "@/lib/team";

/**
 * The CRM context sent with a transcript (SR-002): the note's own record, records whose names the transcript mentions
 * and the open deals of those, at most 50, each under a short alias. Only names, company names and open deal titles,
 * stages and amounts; a person's email or phone only when the transcript itself contains it. 008: the active stages
 * under aliases (S1…), with their pipeline's name and kind (at most 20 × 30, SR-005).
 */
export const MAX_RECORDS = 50;
// Per type and query: enough to rank, never the whole table.
const MATCH_ROWS = 200;
const MAX_STEMS = 300;

export type ContextRecord = {
  alias: string;
  type: RecordType;
  id: string;
  label: string;
  companyId?: string | null;
  personId?: string | null;
  email?: string;
  phone?: string;
  stageId?: string;
  pipelineId?: string;
  amountMinor?: number | null;
  currency?: string;
};
export type ContextStage = { alias: string; id: string; pipelineId: string; pipelineName: string; name: string; kind: StageKind };
export type ExtractionContext = { records: ContextRecord[]; home: string | null; stages: ContextStage[] };
export type NoteParentIds = { personId: string | null; companyId: string | null; dealId: string | null };

// Capitalised words that are rarely names: sentence starts, days and months.
const STOPWORDS = new Set(
  (
    "dzień dobry dobra dobrze nic nie tak jest był była było byli mam mamy muszę trzeba też ale oraz potem więc jutro dzisiaj wczoraj " +
    "teraz pan pani panem panią państwo ten ta to ja my wy on ona oni one jak czy gdy kiedy gdzie co kto który która które " +
    "dzwonił dzwoniła rozmawiałem rozmawiałam spotkałem spotkałam wysłać wyślę zadzwonić zadzwonię proszę " +
    "poniedziałek wtorek środa czwartek piątek sobota niedziela styczeń luty marzec kwiecień maj czerwiec lipiec sierpień wrzesień październik listopad grudzień " +
    "the and but then this that today tomorrow yesterday called talked monday tuesday wednesday thursday friday saturday sunday"
  ).split(" "),
);

/**
 * The names a transcript mentions (SR-002: only these are looked up): capitalised words of three letters or more,
 * lower-cased. Each is searched by its first three letters (two for three-letter words), because Polish names inflect
 * ("Markiem" → Marek, "Pawłem" → Paweł, "Ewą" → Ewa); `score` then ranks by how much of the word a name shares.
 */
export function stems(transcript: string) {
  const out = new Set<string>();
  for (const word of transcript.match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    const lower = word.toLowerCase();
    if (/^\p{Lu}/u.test(word) && !STOPWORDS.has(lower)) out.add(lower);
    if (out.size === MAX_STEMS) break;
  }
  return [...out];
}

const prefixOf = (word: string) => word.slice(0, word.length === 3 ? 2 : 3);
const shared = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
};
const escape = (text: string) => text.replace(/[\\%_]/g, "\\$&");
// A name matches when one of its words starts like a mentioned word.
export const matching = (column: SQL | typeof company.name, list: string[]) =>
  or(...[...new Set(list.map(prefixOf))].flatMap((p) => [ilike(column, `${escape(p)}%`), ilike(column, `% ${escape(p)}%`)]));
/** How well a name fits the mentioned words: per word, the longest start it shares with a word of the name. */
export function score(name: string, list: string[]) {
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return list.reduce((sum, s) => {
    const best = Math.max(0, ...words.map((w) => shared(s, w)));
    return sum + (best >= prefixOf(s).length ? best : 0);
  }, 0);
}

const nameSql = sql<string>`concat_ws(' ', ${person.firstName}, ${person.lastName})`;
const personColumns = { id: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone, companyId: person.companyId };
const dealColumns = { id: deal.id, title: deal.title, pipelineId: deal.pipelineId, stageId: deal.stageId, amountMinor: deal.amountMinor, currency: deal.currency, companyId: deal.companyId, personId: deal.personId };
type PersonRow = { id: string; firstName: string; lastName: string | null; email: string | null; phone: string | null; companyId: string | null };
type DealRow = { id: string; title: string; pipelineId: string; stageId: string; amountMinor: number | null; currency: string; companyId: string | null; personId: string | null };
const OPEN = eq(pipelineStage.kind, "open");

export async function buildContext(transcript: string, parent: NoteParentIds): Promise<ExtractionContext> {
  const list = stems(transcript);
  const lower = transcript.toLowerCase();
  // Each number said on its own ("600-700-800", "+48 600 700 800"), so digits of separate numbers never join up.
  const numbers = (transcript.match(/\+?\d[\d\s().-]*\d/g) ?? []).map((run) => run.replace(/\D/g, ""));
  type Seed = Omit<ContextRecord, "alias">;
  const toPerson = (p: PersonRow): Seed => {
    // The national number (last nine digits): spoken without the country code.
    const phone = p.phone?.replace(/\D/g, "").slice(-9);
    return {
      type: "person",
      id: p.id,
      label: fullName(p),
      companyId: p.companyId,
      ...(p.email && lower.includes(p.email) && { email: p.email }),
      ...(p.phone && phone && phone.length >= 7 && numbers.some((n) => n.includes(phone)) && { phone: p.phone }),
    };
  };
  const toCompany = (c: { id: string; name: string }): Seed => ({ type: "company", id: c.id, label: c.name });
  const toDeal = (d: DealRow): Seed => ({ type: "deal", id: d.id, label: d.title, pipelineId: d.pipelineId, stageId: d.stageId, amountMinor: d.amountMinor, currency: d.currency, companyId: d.companyId, personId: d.personId });
  // Recently changed records first when a common name matches more rows than are ranked.
  const people = (where: SQL | undefined) => db.select(personColumns).from(person).where(where).orderBy(desc(person.updatedAt)).limit(MATCH_ROWS);
  const companies = (where: SQL | undefined) => db.select({ id: company.id, name: company.name }).from(company).where(where).orderBy(desc(company.updatedAt)).limit(MATCH_ROWS);
  const deals = (where: SQL | undefined) =>
    db.select(dealColumns).from(deal).innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId)).where(where).orderBy(desc(deal.updatedAt)).limit(MATCH_ROWS);

  // The note's own record first, then the name matches, best first.
  const [own, matched, pipelines] = await Promise.all([
    Promise.all([
      parent.dealId ? deals(eq(deal.id, parent.dealId)).then((rows) => rows.map(toDeal)) : [],
      parent.personId ? people(eq(person.id, parent.personId)).then((rows) => rows.map(toPerson)) : [],
      parent.companyId ? companies(eq(company.id, parent.companyId)).then((rows) => rows.map(toCompany)) : [],
    ]),
    list.length
      ? Promise.all([people(matching(nameSql, list)), companies(matching(company.name, list)), deals(and(OPEN, matching(sql`${deal.title}`, list)))])
      : [[], [], []],
    activePipelines(),
  ]);
  // Matches that belong to the note's company (its people, its deals) come before namesakes elsewhere.
  const homeCompany = parent.companyId ?? own.flat().find((s) => s.companyId)?.companyId;
  const ranked = [...matched[0].map(toPerson), ...matched[1].map(toCompany), ...matched[2].map(toDeal)]
    .map((seed) => ({ seed, s: score(seed.label, list) + (homeCompany && seed.companyId === homeCompany ? 1 : 0) }))
    .sort((a, b) => b.s - a.s)
    .map((r) => r.seed);
  const seeds = [...own.flat(), ...ranked].slice(0, MAX_RECORDS);

  // Each followed by its company and the open deals of it (and of a person's company).
  const companyIds = [...new Set(seeds.flatMap((s) => (s.type === "company" ? [s.id] : s.companyId ? [s.companyId] : [])))];
  const personIds = seeds.filter((s) => s.type === "person").map((s) => s.id);
  const [linkedCompanies, linkedDeals] = await Promise.all([
    companyIds.length ? companies(inArray(company.id, companyIds)).then((rows) => rows.map(toCompany)) : [],
    companyIds.length || personIds.length
      ? deals(and(OPEN, or(companyIds.length ? inArray(deal.companyId, companyIds) : undefined, personIds.length ? inArray(deal.personId, personIds) : undefined))).then((rows) => rows.map(toDeal))
      : [],
  ]);
  const picked = new Map<string, Seed>();
  const add = (record: Seed | undefined) => {
    if (record && picked.size < MAX_RECORDS && !picked.has(record.id)) picked.set(record.id, record);
  };
  for (const seed of seeds) {
    add(seed);
    const companyId = seed.type === "company" ? seed.id : seed.companyId;
    if (seed.type !== "company") add(linkedCompanies.find((c) => c.id === companyId));
    if (seed.type !== "deal") for (const d of linkedDeals) if ((companyId && d.companyId === companyId) || d.personId === seed.id) add(d);
  }
  const home = parent.dealId ?? parent.personId ?? parent.companyId;

  const counters = { person: 0, company: 0, deal: 0 };
  const prefix = { person: "P", company: "C", deal: "D" };
  const records = [...picked.values()].map((r) => ({ ...r, alias: `${prefix[r.type]}${++counters[r.type]}` }));
  const stages = pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, pipelineId: p.id, pipelineName: p.name, name: s.name, kind: s.kind })));
  return { records, home: records.find((r) => r.id === home)?.alias ?? null, stages: stages.map((s, i) => ({ ...s, alias: `S${i + 1}` })) };
}

/** 016: a record type with an Edit form (`currentValues`, inline fields). */
export type FormType = RecordType | "task";
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/**
 * The Edit form's strings for a stored row (custom fields as `cf:<id>`, `.` decimals, `HH:MM` times): the one
 * canonical form that record pages, list cells and the inline save compare (016 SE-2).
 */
export function formValues(type: FormType, raw: Record<string, unknown>, fields: CustomFieldDef[]): Record<string, string> {
  const custom = customFormValues(fields, (raw.custom ?? {}) as Record<string, unknown>);
  if (type === "person") return { firstName: str(raw.firstName), lastName: str(raw.lastName), email: str(raw.email), phone: str(raw.phone), title: str(raw.title), companyId: str(raw.companyId), ...custom };
  if (type === "company") return { name: str(raw.name), website: str(raw.website), phone: str(raw.phone), city: str(raw.city), nip: str(raw.nip), description: str(raw.description), ...custom };
  if (type === "task") {
    return { title: str(raw.title), dueDate: str(raw.dueDate), dueTime: str(raw.dueTime).slice(0, 5), assigneeId: str(raw.assigneeId), personId: str(raw.personId), companyId: str(raw.companyId), dealId: str(raw.dealId), ...custom };
  }
  return {
    title: str(raw.title),
    amount: amountInput((raw.amountMinor ?? null) as number | null),
    currency: str(raw.currency),
    pipelineId: str(raw.pipelineId),
    stageId: str(raw.stageId),
    ownerId: str(raw.ownerId),
    companyId: str(raw.companyId),
    personId: str(raw.personId),
    expectedClose: str(raw.expectedClose),
    lostReason: str(raw.lostReason),
    ...custom,
  };
}

/**
 * A record's current values as the manual form holds them (strings, custom fields as `cf:<id>`) and as stored (`raw`,
 * custom values in `raw.custom`); `lock` takes a row lock for a confirm. Null when the record is gone.
 */
export async function currentValues(conn: Conn, type: FormType, id: string, lock = false): Promise<{ raw: Record<string, unknown>; form: Record<string, string> } | null> {
  const query =
    type === "person"
      ? conn.select({ ...personColumns, title: person.title, custom: person.custom }).from(person).where(eq(person.id, id))
      : type === "company"
        ? // 013: NIP and description are not voice fields; carried along so an update keeps them (FR-015).
          conn
            .select({ id: company.id, name: company.name, website: company.website, phone: company.phone, city: company.city, nip: company.nip, description: company.description, custom: company.custom })
            .from(company)
            .where(eq(company.id, id))
        : type === "task"
          ? conn
              .select({ id: task.id, title: task.title, dueDate: task.dueDate, dueTime: task.dueTime, doneAt: task.doneAt, assigneeId: task.assigneeId, personId: task.personId, companyId: task.companyId, dealId: task.dealId, custom: task.custom })
              .from(task)
              .where(eq(task.id, id))
          : conn
              .select({ ...dealColumns, ownerId: deal.ownerId, expectedClose: deal.expectedClose, closedAt: deal.closedAt, lostReason: deal.lostReason, custom: deal.custom })
              .from(deal)
              .where(eq(deal.id, id));
  const [raw] = (await (lock ? query.for("update") : query)) as Record<string, unknown>[];
  if (!raw) return null;
  return { raw, form: formValues(type, raw, await activeFields(type, conn)) };
}

/** The columns that differ between two `raw` values of a record, custom ones as `cf:<id>`: its history rows. */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  const flat = ({ custom, ...columns }: Record<string, unknown>) => ({ ...columns, ...Object.fromEntries(Object.entries(custom as Record<string, unknown>).map(([id, value]) => [`cf:${id}`, value])) }) as Record<string, unknown>;
  const [was, now] = [flat(before), flat(after)];
  return [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .map((field) => ({ field, before: was[field] ?? null, after: now[field] ?? null }))
    .filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
}

/** Whether every record the proposals name is still there, share-locked: a person deleted while the model answered must not come back in them. */
export async function recordsRemain(tx: Tx, proposals: { targetId: string | null; payload: unknown; candidates: unknown }[]) {
  const named = proposals.flatMap((p) => [p.targetId ?? "", ...Object.keys((p.payload as Payload).labels ?? {}), ...Object.values((p.candidates ?? {}) as Candidates).flatMap((c) => c.options.map((o) => o.id))]);
  const ids = [...new Set(named.map((ref) => ref.split(":").at(-1)!))].filter((id) => z.uuid().safeParse(id).success);
  let left = ids.length;
  for (const table of [person, company, deal]) if (left) left -= (await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids)).orderBy(table.id).for("key share")).length;
  return left === 0;
}

/** Existing people with the same email or full name, or companies with the same name (case-insensitive): never a silent duplicate. */
export async function duplicates(type: "person" | "company", values: Record<string, string>): Promise<{ options: Option[]; exact: string | null }> {
  if (type === "company") {
    const rows = await db.select({ id: company.id, label: company.name }).from(company).where(sql`lower(${company.name}) = lower(${values.name.trim()})`).limit(10);
    return { options: rows, exact: rows.length === 1 ? rows[0].id : null };
  }
  const email = values.email?.trim().toLowerCase();
  const name = [values.firstName, values.lastName].map((s) => s?.trim()).filter(Boolean).join(" ");
  const rows = await db
    .select({ id: person.id, firstName: person.firstName, lastName: person.lastName, email: person.email })
    .from(person)
    .where(or(email ? eq(person.email, email) : undefined, sql`lower(${nameSql}) = lower(${name})`))
    .limit(10);
  const byEmail = email ? rows.find((r) => r.email === email) : undefined;
  return { options: rows.map((r) => ({ id: r.id, label: fullName(r) })), exact: byEmail?.id ?? (rows.length === 1 ? rows[0].id : null) };
}
