import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { AI_NOTE_KINDS, company, companyResearch, deal, dealStageChange, note, person, pipeline, pipelineStage, task, user } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { db, withoutQueryValues } from "@/lib/db";
import { matching, score } from "@/lib/extraction/context";
import { readInsight } from "@/lib/insights/schema";
import { dayWindow } from "@/lib/live/queries";
import { nameSql } from "@/lib/people";
import { addDays, warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 017 (FR-034): the CRM's read queries for callers that are not pages: the assistant's tools (which add refs and cards),
 * the REST API and the MCP server. Fixed queries with bound parameters; plain data with ids, never refs or links.
 * Conversation notes are kinds `note` and `voice`; 012's `analysis` notes are read only through `insightOf`.
 */
export const LIMIT = 10;
const TEXT = 300;
const CONVERSATION = ["note", "voice"] as const;

export const cut = (text: string | null | undefined, max = TEXT) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : (text ?? ""));

export type Parent = { type: "person" | "company" | "deal"; id: string };
type Linked = { type: "person" | "company" | "deal"; id: string; label: string };
const parentColumn = { person: "personId", company: "companyId", deal: "dealId" } as const;

// --- search ---

export const SEARCH_TYPES = ["person", "company", "deal", "task"] as const;
type SearchType = (typeof SEARCH_TYPES)[number];

/** Records whose names start like the words given (Polish inflection: "Nowakowi" finds Nowak), best match first. */
export async function searchCrm(text: string, types: readonly SearchType[] = SEARCH_TYPES, limit = 5) {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 10);
  if (!words.length) return [];
  const rows = 50;
  const [people, companies, deals, tasks] = await withoutQueryValues(
    Promise.all([
      types.includes("person")
        ? db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName, title: person.title, company: company.name }).from(person).leftJoin(company, eq(company.id, person.companyId)).where(matching(nameSql, words)).orderBy(desc(person.updatedAt)).limit(rows)
        : [],
      types.includes("company") ? db.select({ id: company.id, name: company.name, city: company.city }).from(company).where(matching(company.name, words)).orderBy(desc(company.updatedAt)).limit(rows) : [],
      types.includes("deal")
        ? db
            .select({ id: deal.id, title: deal.title, stage: pipelineStage.name, amountMinor: deal.amountMinor, currency: deal.currency })
            .from(deal)
            .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
            .where(matching(sql`${deal.title}`, words))
            .orderBy(desc(deal.updatedAt))
            .limit(rows)
        : [],
      types.includes("task") ? db.select({ id: task.id, title: task.title, due: task.dueDate }).from(task).where(and(isNull(task.doneAt), matching(sql`${task.title}`, words))).orderBy(desc(task.updatedAt)).limit(rows) : [],
    ]),
  );
  return [
    ...people.map((p) => ({ type: "person" as const, id: p.id, label: fullName(p), title: p.title, company: p.company })),
    ...companies.map((c) => ({ type: "company" as const, id: c.id, label: c.name, city: c.city })),
    ...deals.map((d) => ({ type: "deal" as const, id: d.id, label: d.title, stage: d.stage, amountMinor: d.amountMinor, currency: d.currency })),
    ...tasks.map((t) => ({ type: "task" as const, id: t.id, label: t.title, due: t.due })),
  ]
    .map((record) => ({ record, s: score(record.label, words) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((r) => r.record);
}

// --- one record ---

export async function openCounts(parent: Parent) {
  const taskColumn = task[parentColumn[parent.type]];
  const [[tasks], [deals]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(task).where(and(eq(taskColumn, parent.id), isNull(task.doneAt))),
    parent.type === "deal"
      ? [{ n: 0 }]
      : db
          .select({ n: sql<number>`count(*)::int` })
          .from(deal)
          .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
          .where(and(eq(parent.type === "person" ? deal.personId : deal.companyId, parent.id), eq(pipelineStage.kind, "open"))),
  ]);
  return { openTasks: tasks.n, openDeals: deals.n };
}

/** The newest conversation note on the record: date, author, kind and its text. */
export async function lastNote(parent: Parent) {
  const [row] = await db
    .select({ at: note.createdAt, author: user.name, kind: note.kind, body: note.body })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .where(and(eq(note[parentColumn[parent.type]], parent.id), inArray(note.kind, CONVERSATION)))
    .orderBy(desc(note.createdAt))
    .limit(1);
  return row ?? null;
}

/** The counts and last contact day the record facts share. */
async function activity(parent: Parent) {
  const [counts, last] = await Promise.all([openCounts(parent), lastNote(parent)]);
  return { ...counts, lastContact: last?.at.toISOString().slice(0, 10) ?? null };
}

export async function personFacts(id: string) {
  const [p] = await db
    .select({ firstName: person.firstName, lastName: person.lastName, title: person.title, email: person.email, phone: person.phone, companyId: person.companyId, company: company.name })
    .from(person)
    .leftJoin(company, eq(company.id, person.companyId))
    .where(eq(person.id, id));
  return p ? { ...p, name: fullName(p), ...(await activity({ type: "person", id })) } : null;
}

export async function companyFacts(id: string) {
  const [c] = await db.select({ name: company.name, nip: company.nip, city: company.city, website: company.website }).from(company).where(eq(company.id, id));
  return c ? { ...c, ...(await activity({ type: "company", id })) } : null;
}

/** A deal with the stages it can move to: the active ones of its pipeline. */
export async function dealFacts(id: string) {
  const [d] = await db
    .select({ title: deal.title, pipelineId: deal.pipelineId, pipeline: pipeline.name, stageId: deal.stageId, stage: pipelineStage.name, kind: pipelineStage.kind, amountMinor: deal.amountMinor, currency: deal.currency, expectedClose: deal.expectedClose, lostReason: deal.lostReason, ownerId: deal.ownerId, owner: user.name, companyId: deal.companyId, company: company.name, personId: deal.personId, firstName: person.firstName, lastName: person.lastName })
    .from(deal)
    .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .where(eq(deal.id, id));
  if (!d) return null;
  const [stages, counts] = await Promise.all([
    db.select({ id: pipelineStage.id, name: pipelineStage.name, kind: pipelineStage.kind }).from(pipelineStage).where(and(eq(pipelineStage.pipelineId, d.pipelineId), isNull(pipelineStage.archivedAt))).orderBy(sql`case ${pipelineStage.kind} when 'open' then 0 when 'won' then 1 else 2 end`, asc(pipelineStage.position)),
    activity({ type: "deal", id }),
  ]);
  const { firstName, lastName, ...rest } = d;
  return { ...rest, contact: d.personId ? fullName({ firstName: firstName ?? "", lastName }) : null, stages, ...counts };
}

export async function taskFacts(id: string) {
  const [t] = await db
    .select({ title: task.title, due: task.dueDate, time: task.dueTime, doneAt: task.doneAt, assigneeId: task.assigneeId, assignee: user.name, personId: task.personId, companyId: task.companyId, dealId: task.dealId })
    .from(task)
    .leftJoin(user, eq(user.id, task.assigneeId))
    .where(eq(task.id, id));
  if (!t) return null;
  const { personId, companyId, dealId, ...rest } = t;
  return { ...rest, time: t.time?.slice(0, 5) ?? null, about: await linkedRecord({ personId, companyId, dealId }) };
}

/** The record something is linked to, with its name. */
export async function linkedRecord(t: { personId: string | null; companyId: string | null; dealId: string | null }): Promise<Linked | null> {
  if (t.dealId) {
    const [d] = await db.select({ title: deal.title }).from(deal).where(eq(deal.id, t.dealId));
    return d ? { type: "deal", id: t.dealId, label: d.title } : null;
  }
  if (t.personId) {
    const [p] = await db.select({ firstName: person.firstName, lastName: person.lastName }).from(person).where(eq(person.id, t.personId));
    return p ? { type: "person", id: t.personId, label: fullName(p) } : null;
  }
  if (t.companyId) {
    const [c] = await db.select({ name: company.name }).from(company).where(eq(company.id, t.companyId));
    return c ? { type: "company", id: t.companyId, label: c.name } : null;
  }
  return null;
}

// --- lists ---

/** The newest or soonest closing deals of `where`, with the count and totals per currency (never summed across them). */
export async function dealRows(where: SQL | undefined, order: "close" | "recent" = "recent", limit = LIMIT) {
  const [rows, sums] = await withoutQueryValues(
    Promise.all([
      db
        .select({ id: deal.id, title: deal.title, stage: pipelineStage.name, amountMinor: deal.amountMinor, currency: deal.currency, expectedClose: deal.expectedClose, personId: deal.personId, companyId: deal.companyId })
        .from(deal)
        .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
        .where(where)
        .orderBy(...(order === "close" ? [sql`${deal.expectedClose} asc nulls last`, desc(deal.updatedAt)] : [desc(deal.updatedAt)]))
        .limit(limit),
      db
        .select({ currency: deal.currency, count: sql<number>`count(*)::int`, amountMinor: sql<string>`coalesce(sum(${deal.amountMinor}), 0)` })
        .from(deal)
        .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
        .where(where)
        .groupBy(deal.currency)
        .orderBy(deal.currency)
        .limit(LIMIT),
    ]),
  );
  return {
    count: sums.reduce((n, s) => n + s.count, 0),
    totals: sums.filter((s) => Number(s.amountMinor) > 0).map((s) => ({ currency: s.currency, amountMinor: Number(s.amountMinor) })),
    rows,
  };
}

export const TASK_WINDOWS = ["today", "tomorrow", "this_week", "overdue", "all_open"] as const;
export type TaskWindow = (typeof TASK_WINDOWS)[number];

/** Open tasks, of a member or linked to a record when given, due in a window (Warsaw days), by due date. */
export async function taskRows(of: { assigneeId?: string; about?: Parent }, window: TaskWindow, now: Date, limit = LIMIT) {
  const [from, to] = window === "overdue" ? [null, addDays(warsawToday(now), -1)] : window === "all_open" ? [null, null] : dayWindow(window, now);
  const where = and(
    isNull(task.doneAt),
    of.about && eq(task[parentColumn[of.about.type]], of.about.id),
    of.assigneeId ? eq(task.assigneeId, of.assigneeId) : undefined,
    from ? gte(task.dueDate, from) : undefined,
    to ? lte(task.dueDate, to) : undefined,
  );
  const about = sql<string | null>`coalesce(${deal.title}, ${company.name}, nullif(${nameSql}, ''))`;
  const [rows, [{ count }]] = await withoutQueryValues(
    Promise.all([
      db
        .select({ id: task.id, title: task.title, due: task.dueDate, time: task.dueTime, about, personId: task.personId, companyId: task.companyId, dealId: task.dealId, assigneeId: task.assigneeId, assignee: user.name })
        .from(task)
        .leftJoin(user, eq(user.id, task.assigneeId))
        .leftJoin(deal, eq(deal.id, task.dealId))
        .leftJoin(company, eq(company.id, task.companyId))
        .leftJoin(person, eq(person.id, task.personId))
        .where(where)
        .orderBy(sql`${task.dueDate} asc nulls last`, sql`${task.dueTime} asc nulls last`, asc(task.createdAt))
        .limit(limit),
      db.select({ count: sql<number>`count(*)::int` }).from(task).where(where),
    ]),
  );
  return { count, rows: rows.map((t) => ({ ...t, time: t.time?.slice(0, 5) ?? null })) };
}

/** Notes, completed tasks and, for a deal, stage changes, newest first; only the kinds AI may read. */
export async function timelineRows(parent: Parent, limit = LIMIT) {
  const [notes, moves] = await Promise.all([
    db
      .select({ at: note.createdAt, author: user.name, kind: note.kind, body: note.body })
      .from(note)
      .leftJoin(user, eq(user.id, note.authorId))
      .where(and(eq(note[parentColumn[parent.type]], parent.id), inArray(note.kind, AI_NOTE_KINDS)))
      .orderBy(desc(note.createdAt))
      .limit(limit),
    parent.type === "deal"
      ? db
          .select({ at: dealStageChange.createdAt, author: user.name, to: pipelineStage.name })
          .from(dealStageChange)
          .innerJoin(pipelineStage, eq(pipelineStage.id, dealStageChange.toStageId))
          .leftJoin(user, eq(user.id, dealStageChange.actorId))
          .where(eq(dealStageChange.dealId, parent.id))
          .orderBy(desc(dealStageChange.createdAt))
          .limit(limit)
      : [],
  ]);
  return [...notes.map((n) => ({ at: n.at, author: n.author, kind: n.kind, text: n.body })), ...moves.map((m) => ({ at: m.at, author: m.author, kind: "stage" as const, text: m.to }))]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, limit);
}

/** A company's people, for a brief. */
export const contactsOf = (companyId: string, limit = 5) =>
  db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName, title: person.title }).from(person).where(eq(person.companyId, companyId)).orderBy(asc(person.lastName)).limit(limit);

/** The member's open deals whose newest conversation note is older than `days`, or that have none: oldest first. */
export function quietDeals(ownerId: string, now: Date, days: number, limit = 5) {
  const last = sql<Date | null>`(select max(n.created_at) from note n where n.deal_id = ${deal.id} and n.kind in ('note', 'voice'))`;
  const since = new Date(warsawMidnight(warsawToday(now)).getTime() - days * 86_400_000);
  return db
    .select({ id: deal.id, title: deal.title, last })
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .where(and(eq(pipelineStage.kind, "open"), eq(deal.ownerId, ownerId), or(sql`${last} is null`, lt(last, since))))
    .orderBy(sql`${last} asc nulls first`, asc(deal.createdAt))
    .limit(limit);
}

// --- stored AI output and company facts ---

/** The 012 analysis as stored: status, date, summary, next steps and risks (≤ 1 500 characters), never transcripts. */
export async function insightOf(subject: { type: "deal" | "person"; id: string }, texts?: "whole") {
  const [row] = await db
    .select({ status: note.extractionStatus, insight: note.insight })
    .from(note)
    .where(and(eq(note.kind, "analysis"), subject.type === "deal" ? eq(note.dealId, subject.id) : eq(note.personId, subject.id)));
  if (!row) return null;
  const insight = readInsight(row.insight);
  let budget = 1_500;
  const take = (list: string[]) =>
    // MCP masks whole texts and cuts them after: half a phone number would not be recognised.
    texts === "whole" ? list : list.slice(0, LIMIT).flatMap((t) => {
      const text = cut(t, Math.min(TEXT, budget));
      budget -= text.length;
      return budget > 0 ? [text] : [];
    });
  return { status: row.status, at: insight?.at ?? null, summary: take(insight?.summary.map((c) => c.text) ?? []), nextSteps: take(insight?.nextSteps.map((s) => s.title) ?? []), risks: take(insight?.risks.map((c) => c.text) ?? []) };
}

/** The confirmed 013 description of the company, with the date it was confirmed (applied research only). */
export async function companyDescription(companyId: string) {
  const [[c], [research]] = await Promise.all([
    db.select({ description: company.description }).from(company).where(eq(company.id, companyId)),
    db.select({ at: companyResearch.resolvedAt }).from(companyResearch).where(and(eq(companyResearch.companyId, companyId), eq(companyResearch.status, "applied"))).orderBy(desc(companyResearch.resolvedAt)).limit(1),
  ]);
  return c?.description ? { text: cut(c.description, 1_000), at: research?.at?.toISOString().slice(0, 10) ?? null } : null;
}

/** Registry facts and the confirmed description. */
export async function companyProfile(id: string) {
  const [[c], description] = await Promise.all([
    db.select({ name: company.name, nip: company.nip, vatStatus: company.vatStatus, address: company.registeredAddress, city: company.city, website: company.website }).from(company).where(eq(company.id, id)),
    companyDescription(id),
  ]);
  return c ? { ...c, description } : null;
}
