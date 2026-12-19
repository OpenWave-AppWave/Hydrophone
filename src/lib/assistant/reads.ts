import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { company, companyResearch, deal, dealStageChange, note, person, pipeline, pipelineStage, task, user } from "@/db/schema";
import { defineTool, hrefFor, type ToolCtx, type ToolResult } from "@/lib/assistant/define";
import type { AssistantCard } from "@/lib/assistant/events";
import { type RefEntry, type RefType, refArg, refOf, resolve } from "@/lib/assistant/refs";
import { fullName } from "@/lib/crm-input";
import { db, withoutQueryValues } from "@/lib/db";
import { matching, score } from "@/lib/extraction/context";
import { readInsight } from "@/lib/insights/schema";
import { dayWindow, periodWindow } from "@/lib/live/queries";
import { nameSql } from "@/lib/people";
import { addDays, warsawToday } from "@/lib/warsaw";

/**
 * 014 (FR-015, SR-003, SR-010): the read tools. Fixed Drizzle queries with bound parameters, at most 10 rows listed,
 * what any member sees in the UI; "mine" is always `ctx.memberId`. Each returns compact data with refs for the model
 * and a card for the panel (built here from the same rows, never from model text). Conversation notes are kinds `note`
 * and `voice`; 012's `analysis` notes are read only through `sales_insights`.
 */
export const LIMIT = 10;
const TEXT = 300;
const CONVERSATION = ["note", "voice"] as const;

export const cut = (text: string | null | undefined, max = TEXT) => (text && text.length > max ? `${text.slice(0, max - 1)}…` : (text ?? ""));
export const money = (minor: number | null, currency: string) => (minor === null ? null : `${(minor / 100).toFixed(2)} ${currency}`);
export const unknownRef = { data: { error: "unknown_ref" } } satisfies ToolResult;
const linkOf = (entry: Pick<RefEntry, "type" | "id" | "label">) => ({ href: hrefFor(entry), label: cut(entry.label) });
const show = (ctx: ToolCtx, type: RefType, id: string, label: string) => refOf(ctx.refs, type, id, label);
const parentColumn = { person: "personId", company: "companyId", deal: "dealId" } as const;
type Parent = { type: "person" | "company" | "deal"; id: string };

// --- search_records ---

const SEARCH_TYPES = ["person", "company", "deal", "task"] as const;
const searchParams = z.strictObject({
  text: z.string().min(1).max(100).describe("Names or words to look for; inflected Polish forms are fine."),
  types: z.array(z.enum(SEARCH_TYPES)).max(4).optional().describe("Limit to these record types."),
  limit: z.number().int().min(1).max(LIMIT).optional(),
});

/** Records whose names start like the words given (Polish inflection: "Nowakowi" finds Nowak), best match first. */
export async function searchRecords(ctx: ToolCtx, { text, types = [...SEARCH_TYPES], limit = 5 }: z.output<typeof searchParams>): Promise<ToolResult> {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 10);
  if (!words.length) return { data: { count: 0, results: [] } };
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
  const found = [
    ...people.map((p) => ({ type: "person" as const, id: p.id, label: fullName(p), facts: [p.title, p.company].filter(Boolean).join(", ") })),
    ...companies.map((c) => ({ type: "company" as const, id: c.id, label: c.name, facts: c.city ?? "" })),
    ...deals.map((d) => ({ type: "deal" as const, id: d.id, label: d.title, facts: [d.stage, money(d.amountMinor, d.currency)].filter(Boolean).join(", ") })),
    ...tasks.map((t) => ({ type: "task" as const, id: t.id, label: t.title, facts: t.due ? `due ${t.due}` : "" })),
  ]
    .map((r) => ({ ...r, s: score(r.label, words) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit);
  return {
    data: { count: found.length, results: found.map((r) => ({ ref: show(ctx, r.type, r.id, r.label), type: r.type, label: r.label, facts: cut(r.facts) })) },
    card: found.length ? { kind: "records", items: found.map((r) => ({ ...linkOf(r), type: r.type, ...(r.facts && { detail: cut(r.facts) }) })) } : undefined,
  };
}

// --- record_details ---

async function openCounts(parent: Parent) {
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

/** The newest conversation note on the record: date, author, kind and the start of its text. */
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

type Details = { data: Record<string, unknown>; rows: { field: string; value: string }[]; label: string; companyId?: string | null };

/** The facts `record_details` and `meeting_brief` share; null when the record is gone. */
export async function recordFacts(ctx: ToolCtx, entry: RefEntry): Promise<Details | null> {
  const row = (field: string, value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? [] : [{ field, value: cut(String(value)) }]);
  if (entry.type === "person") {
    const [p] = await db.select({ firstName: person.firstName, lastName: person.lastName, title: person.title, email: person.email, phone: person.phone, companyId: person.companyId, company: company.name }).from(person).leftJoin(company, eq(company.id, person.companyId)).where(eq(person.id, entry.id));
    if (!p) return null;
    const [counts, last] = await Promise.all([openCounts(entry as Parent), lastNote(entry as Parent)]);
    const label = fullName(p);
    const data = { ref: show(ctx, "person", entry.id, label), name: label, title: p.title, company: p.companyId ? { ref: show(ctx, "company", p.companyId, p.company ?? ""), name: p.company } : null, email: p.email, phone: p.phone, ...counts, lastContact: last?.at.toISOString().slice(0, 10) ?? null };
    return { label, companyId: p.companyId, data, rows: [...row("title", p.title), ...row("company", p.company), ...row("email", p.email), ...row("phone", p.phone), ...row("openDeals", counts.openDeals), ...row("openTasks", counts.openTasks), ...row("lastContact", data.lastContact)] };
  }
  if (entry.type === "company") {
    const [c] = await db.select({ name: company.name, nip: company.nip, city: company.city, website: company.website }).from(company).where(eq(company.id, entry.id));
    if (!c) return null;
    const [counts, last] = await Promise.all([openCounts(entry as Parent), lastNote(entry as Parent)]);
    const data = { ref: show(ctx, "company", entry.id, c.name), name: c.name, nip: c.nip, city: c.city, website: c.website, ...counts, lastContact: last?.at.toISOString().slice(0, 10) ?? null };
    return { label: c.name, data, rows: [...row("nip", c.nip), ...row("city", c.city), ...row("website", c.website), ...row("openDeals", counts.openDeals), ...row("openTasks", counts.openTasks), ...row("lastContact", data.lastContact)] };
  }
  if (entry.type === "deal") {
    const [d] = await db
      .select({ title: deal.title, pipelineId: deal.pipelineId, pipeline: pipeline.name, stageId: deal.stageId, stage: pipelineStage.name, kind: pipelineStage.kind, amountMinor: deal.amountMinor, currency: deal.currency, expectedClose: deal.expectedClose, owner: user.name, companyId: deal.companyId, company: company.name, personId: deal.personId, firstName: person.firstName, lastName: person.lastName })
      .from(deal)
      .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
      .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
      .leftJoin(user, eq(user.id, deal.ownerId))
      .leftJoin(company, eq(company.id, deal.companyId))
      .leftJoin(person, eq(person.id, deal.personId))
      .where(eq(deal.id, entry.id));
    if (!d) return null;
    // The stages the deal can move to: the active ones of its pipeline, as refs.
    const [stages, counts, last] = await Promise.all([
      db.select({ id: pipelineStage.id, name: pipelineStage.name, kind: pipelineStage.kind }).from(pipelineStage).where(and(eq(pipelineStage.pipelineId, d.pipelineId), isNull(pipelineStage.archivedAt))).orderBy(sql`case ${pipelineStage.kind} when 'open' then 0 when 'won' then 1 else 2 end`, asc(pipelineStage.position)),
      openCounts(entry as Parent),
      lastNote(entry as Parent),
    ]);
    const contact = d.personId ? fullName({ firstName: d.firstName ?? "", lastName: d.lastName }) : null;
    const data = {
      ref: show(ctx, "deal", entry.id, d.title),
      title: d.title,
      pipeline: { ref: show(ctx, "pipeline", d.pipelineId, d.pipeline), name: d.pipeline },
      stage: { ref: show(ctx, "stage", d.stageId, d.stage), name: d.stage, kind: d.kind },
      amount: money(d.amountMinor, d.currency),
      expectedClose: d.expectedClose,
      owner: d.owner,
      company: d.companyId ? { ref: show(ctx, "company", d.companyId, d.company ?? ""), name: d.company } : null,
      contact: d.personId ? { ref: show(ctx, "person", d.personId, contact ?? ""), name: contact } : null,
      stagesOfPipeline: stages.map((s) => ({ ref: show(ctx, "stage", s.id, s.name), name: s.name, kind: s.kind })),
      openTasks: counts.openTasks,
      lastContact: last?.at.toISOString().slice(0, 10) ?? null,
    };
    return {
      label: d.title,
      companyId: d.companyId,
      data,
      rows: [...row("pipeline", d.pipeline), ...row("stage", d.stage), ...row("amount", data.amount), ...row("expectedClose", d.expectedClose), ...row("owner", d.owner), ...row("company", d.company), ...row("contact", contact), ...row("openTasks", counts.openTasks)],
    };
  }
  if (entry.type === "task") {
    const [t] = await db
      .select({ title: task.title, due: task.dueDate, time: task.dueTime, doneAt: task.doneAt, assignee: user.name, personId: task.personId, companyId: task.companyId, dealId: task.dealId })
      .from(task)
      .leftJoin(user, eq(user.id, task.assigneeId))
      .where(eq(task.id, entry.id));
    if (!t) return null;
    const about = await linkedRecord(ctx, t);
    const data = { ref: show(ctx, "task", entry.id, t.title), title: t.title, due: t.due, time: t.time?.slice(0, 5) ?? null, assignee: t.assignee, done: Boolean(t.doneAt), about };
    return { label: t.title, data, rows: [...row("due", t.due), ...row("time", data.time), ...row("assignee", t.assignee), ...row("done", t.doneAt ? "yes" : "no"), ...row("about", about?.name)] };
  }
  return null;
}

async function linkedRecord(ctx: ToolCtx, t: { personId: string | null; companyId: string | null; dealId: string | null }) {
  if (t.dealId) {
    const [d] = await db.select({ title: deal.title }).from(deal).where(eq(deal.id, t.dealId));
    return d ? { ref: show(ctx, "deal", t.dealId, d.title), name: d.title } : null;
  }
  if (t.personId) {
    const [p] = await db.select({ firstName: person.firstName, lastName: person.lastName }).from(person).where(eq(person.id, t.personId));
    return p ? { ref: show(ctx, "person", t.personId, fullName(p)), name: fullName(p) } : null;
  }
  if (t.companyId) {
    const [c] = await db.select({ name: company.name }).from(company).where(eq(company.id, t.companyId));
    return c ? { ref: show(ctx, "company", t.companyId, c.name), name: c.name } : null;
  }
  return null;
}

const detailsCard = (entry: RefEntry, facts: Details): AssistantCard => ({ kind: "details", record: linkOf({ ...entry, label: facts.label }), rows: facts.rows });

// --- list_deals ---

const listDealsParams = z.strictObject({
  status: z.enum(["open", "won", "lost"]).optional().describe("Default open."),
  stage: refArg.optional().describe("A stage ref (S…)."),
  pipeline: refArg.optional().describe("A pipeline ref (L…)."),
  owner: z.enum(["me", "anyone"]).optional().describe("me: deals the member owns. Default anyone."),
  about: refArg.optional().describe("A person or company ref."),
  closing: z.enum(["this_week", "this_month", "next_month", "overdue"]).optional().describe("Expected close date window (open deals)."),
  period: z.enum(["this_month", "last_month", "this_quarter", "this_year"]).optional().describe("Closed in this period (won or lost deals)."),
});

/** Deals with totals per currency (never summed across currencies): data, card and the list's link. */
export async function dealList(ctx: ToolCtx, where: SQL | undefined, order: "close" | "recent" = "recent", limit = LIMIT) {
  const [rows, sums] = await withoutQueryValues(
    Promise.all([
      db
        .select({ id: deal.id, title: deal.title, stage: pipelineStage.name, amountMinor: deal.amountMinor, currency: deal.currency, expectedClose: deal.expectedClose })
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
  const count = sums.reduce((n, s) => n + s.count, 0);
  const totals = sums.filter((s) => Number(s.amountMinor) > 0).map((s) => ({ currency: s.currency, amountMinor: Number(s.amountMinor) }));
  const data = {
    count,
    totals: totals.map((t) => money(t.amountMinor, t.currency)),
    deals: rows.map((d) => ({ ref: show(ctx, "deal", d.id, d.title), title: d.title, stage: d.stage, amount: money(d.amountMinor, d.currency), expectedClose: d.expectedClose })),
  };
  const card: AssistantCard = {
    kind: "deals",
    count,
    totals,
    items: rows.map((d) => ({ ...linkOf({ type: "deal", id: d.id, label: d.title }), stage: cut(d.stage), amountMinor: d.amountMinor, currency: d.currency, expectedClose: d.expectedClose })),
    ...(count > rows.length && { more: { href: "/deals?layout=list", label: "" } }),
  };
  return { data, card, rows };
}

async function listDeals(ctx: ToolCtx, args: z.output<typeof listDealsParams>) {
  const stage = args.stage ? resolve(ctx.refs, args.stage, ["stage"]) : null;
  const pipe = args.pipeline ? resolve(ctx.refs, args.pipeline, ["pipeline"]) : null;
  const about = args.about ? resolve(ctx.refs, args.about, ["person", "company"]) : null;
  if ((args.stage && !stage) || (args.pipeline && !pipe) || (args.about && !about)) return { ...unknownRef, card: undefined };
  const today = warsawToday(ctx.now);
  const status = args.closing ? "open" : (args.status ?? "open");
  const closing = args.closing === "overdue" ? [null, addDays(today, -1)] : args.closing ? dayWindow(args.closing, ctx.now) : null;
  const period = args.period ? periodWindow(args.period, ctx.now) : null;
  const where = and(
    eq(pipelineStage.kind, status),
    stage ? eq(deal.stageId, stage.id) : undefined,
    pipe ? eq(deal.pipelineId, pipe.id) : undefined,
    args.owner === "me" ? eq(deal.ownerId, ctx.memberId) : undefined,
    about ? eq(about.type === "person" ? deal.personId : deal.companyId, about.id) : undefined,
    closing?.[0] ? gte(deal.expectedClose, closing[0]) : undefined,
    closing ? lte(deal.expectedClose, closing[1]!) : undefined,
    period ? and(gte(deal.closedAt, period[0]), lt(deal.closedAt, period[1])) : undefined,
  );
  return dealList(ctx, where, closing ? "close" : "recent");
}

// --- list_tasks ---

const listTasksParams = z.strictObject({
  window: z.enum(["today", "tomorrow", "this_week", "overdue", "all_open"]).optional().describe("Due window; default all_open."),
  about: refArg.optional().describe("Tasks linked to this person, company or deal (anyone's); without it the member's own tasks."),
});

/** Open tasks (the member's, or a record's) due in a window, by due date: data and card. */
export async function taskList(ctx: ToolCtx, window: z.output<typeof listTasksParams>["window"] = "all_open", about: Parent | null = null, limit = LIMIT) {
  const today = warsawToday(ctx.now);
  const [from, to] = window === "overdue" ? [null, addDays(today, -1)] : window === "all_open" ? [null, null] : dayWindow(window, ctx.now);
  const where = and(
    isNull(task.doneAt),
    about ? eq(task[parentColumn[about.type]], about.id) : eq(task.assigneeId, ctx.memberId),
    from ? gte(task.dueDate, from) : undefined,
    to ? lte(task.dueDate, to) : undefined,
  );
  const about$ = sql<string | null>`coalesce(${deal.title}, ${company.name}, nullif(${nameSql}, ''))`;
  const [rows, [{ count }]] = await withoutQueryValues(
    Promise.all([
      db
        .select({ id: task.id, title: task.title, due: task.dueDate, time: task.dueTime, about: about$ })
        .from(task)
        .leftJoin(deal, eq(deal.id, task.dealId))
        .leftJoin(company, eq(company.id, task.companyId))
        .leftJoin(person, eq(person.id, task.personId))
        .where(where)
        .orderBy(sql`${task.dueDate} asc nulls last`, sql`${task.dueTime} asc nulls last`, asc(task.createdAt))
        .limit(limit),
      db.select({ count: sql<number>`count(*)::int` }).from(task).where(where),
    ]),
  );
  const data = { count, window, tasks: rows.map((t) => ({ ref: show(ctx, "task", t.id, t.title), title: t.title, due: t.due, time: t.time?.slice(0, 5) ?? null, about: t.about })) };
  const card: AssistantCard = {
    kind: "tasks",
    count,
    items: rows.map((t) => ({ ...linkOf({ type: "task", id: t.id, label: t.title }), due: t.due, time: t.time?.slice(0, 5) ?? null, about: t.about ? cut(t.about) : null })),
    ...(count > rows.length && { more: { href: "/tasks", label: "" } }),
  };
  return { data, card, rows };
}

// --- timeline_summary, last_contact, sales_insights, company_profile ---

async function timeline(ctx: ToolCtx, parent: Parent, limit: number) {
  const notes = await db
    .select({ at: note.createdAt, author: user.name, kind: note.kind, body: note.body })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .where(and(eq(note[parentColumn[parent.type]], parent.id), ne(note.kind, "analysis")))
    .orderBy(desc(note.createdAt))
    .limit(limit);
  const moves =
    parent.type === "deal"
      ? await db
          .select({ at: dealStageChange.createdAt, author: user.name, to: pipelineStage.name })
          .from(dealStageChange)
          .innerJoin(pipelineStage, eq(pipelineStage.id, dealStageChange.toStageId))
          .leftJoin(user, eq(user.id, dealStageChange.actorId))
          .where(eq(dealStageChange.dealId, parent.id))
          .orderBy(desc(dealStageChange.createdAt))
          .limit(limit)
      : [];
  return [...notes.map((n) => ({ at: n.at, author: n.author ?? "", kind: n.kind, text: cut(n.body) })), ...moves.map((m) => ({ at: m.at, author: m.author ?? "", kind: "stage", text: cut(m.to) }))]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, limit)
    .map((e) => ({ ...e, at: e.at.toISOString() }));
}

const RECORD_TYPES = ["person", "company", "deal"] as const;
const refOnly = z.strictObject({ ref: refArg });

/** The 012 analysis as stored: status, date, summary, next steps and risks (≤ 1 500 characters), never transcripts. */
export async function insightOf(subject: { type: "deal" | "person"; id: string }) {
  const [row] = await db
    .select({ status: note.extractionStatus, insight: note.insight })
    .from(note)
    .where(and(eq(note.kind, "analysis"), subject.type === "deal" ? eq(note.dealId, subject.id) : eq(note.personId, subject.id)));
  if (!row) return null;
  const insight = readInsight(row.insight);
  let budget = 1_500;
  const take = (texts: string[]) =>
    texts.slice(0, LIMIT).flatMap((t) => {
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

export const READ_TOOLS = [
  defineTool({
    name: "search_records",
    kind: "read",
    description: "Find people, companies, deals or open tasks by name. Use it to get refs before any other tool.",
    params: searchParams,
    run: searchRecords,
  }),
  defineTool({
    name: "record_details",
    kind: "read",
    description: "The fields of one record (person, company, deal or task) and its counts; for a deal also the stages it can move to.",
    params: refOnly,
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, ["person", "company", "deal", "task"]);
      if (!entry) return unknownRef;
      const facts = await withoutQueryValues(recordFacts(ctx, entry));
      if (!facts) return { data: { error: "not_found" } };
      return { data: facts.data, card: detailsCard(entry, facts) };
    },
  }),
  defineTool({
    name: "list_deals",
    kind: "read",
    description: "Count and list deals with totals per currency, filtered by status, stage, pipeline, owner, person or company, close window or closing period.",
    params: listDealsParams,
    async run(ctx, args) {
      const { data, card } = await listDeals(ctx, args);
      return { data, card };
    },
  }),
  defineTool({
    name: "list_tasks",
    kind: "read",
    description: "The member's open tasks in a due window, or the open tasks of one record.",
    params: listTasksParams,
    async run(ctx, { window, about }) {
      const parent = about ? resolve(ctx.refs, about, RECORD_TYPES) : null;
      if (about && !parent) return unknownRef;
      const { data, card } = await taskList(ctx, window, parent as Parent | null);
      return { data, card };
    },
  }),
  defineTool({
    name: "last_contact",
    kind: "read",
    description: "When the team last talked to a person, company or deal (newest note), who wrote it and its first words; the open task count.",
    params: refOnly,
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, RECORD_TYPES);
      if (!entry) return unknownRef;
      const [last, counts] = await withoutQueryValues(Promise.all([lastNote(entry as Parent), openCounts(entry as Parent)]));
      const data = { ref, name: entry.label, lastContact: last ? { date: last.at.toISOString().slice(0, 10), author: last.author, kind: last.kind, text: cut(last.body) } : null, openTasks: counts.openTasks };
      const rows = [...(last ? [{ field: "lastContact", value: data.lastContact!.date }, { field: "author", value: cut(last.author ?? "") }, { field: "text", value: data.lastContact!.text }] : [{ field: "lastContact", value: "—" }]), { field: "openTasks", value: String(counts.openTasks) }];
      return { data, card: { kind: "details", record: linkOf(entry), rows } };
    },
  }),
  defineTool({
    name: "timeline_summary",
    kind: "read",
    description: "The newest timeline entries of a person, company or deal: notes, completed tasks and stage changes.",
    params: z.strictObject({ ref: refArg, limit: z.number().int().min(1).max(LIMIT).optional() }),
    async run(ctx, { ref, limit = LIMIT }) {
      const entry = resolve(ctx.refs, ref, RECORD_TYPES);
      if (!entry) return unknownRef;
      const items = await withoutQueryValues(timeline(ctx, entry as Parent, limit));
      return { data: { ref, name: entry.label, entries: items }, card: { kind: "timeline", record: linkOf(entry), items } };
    },
  }),
  defineTool({
    name: "sales_insights",
    kind: "read",
    description: "The stored sales conversation analysis of a deal or person: summary, next steps and risks.",
    params: refOnly,
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, ["deal", "person"]);
      if (!entry) return unknownRef;
      const insight = await withoutQueryValues(insightOf(entry as { type: "deal" | "person"; id: string }));
      if (!insight) return { data: { ref, analysis: null } };
      return { data: { ref, ...insight }, card: { kind: "insight", record: linkOf(entry), status: insight.status, at: insight.at, summary: insight.summary, nextSteps: insight.nextSteps, risks: insight.risks } };
    },
  }),
  defineTool({
    name: "company_profile",
    kind: "read",
    description: "A company's registry facts (NIP, VAT status, address) and its confirmed description.",
    params: refOnly,
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, ["company"]);
      if (!entry) return unknownRef;
      const [[c], description] = await withoutQueryValues(
        Promise.all([db.select({ name: company.name, nip: company.nip, vat: company.vatStatus, address: company.registeredAddress, city: company.city, website: company.website }).from(company).where(eq(company.id, entry.id)), companyDescription(entry.id)]),
      );
      if (!c) return { data: { error: "not_found" } };
      const rows = [
        ["nip", c.nip],
        ["vatStatus", c.vat],
        ["address", c.address],
        ["city", c.city],
        ["website", c.website],
        ["description", description?.text],
      ].flatMap(([field, value]) => (value ? [{ field: field!, value: cut(value) }] : []));
      return { data: { ref, name: c.name, nip: c.nip, vatStatus: c.vat, address: c.address, city: c.city, website: c.website, description }, card: { kind: "details", record: linkOf(entry), rows } };
    },
  }),
];
