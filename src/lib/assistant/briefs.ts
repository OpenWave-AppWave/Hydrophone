import { and, asc, eq, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { deal, note, person, pipelineStage } from "@/db/schema";
import { defineTool, hrefFor, type ToolCtx } from "@/lib/assistant/define";
import type { AssistantCard } from "@/lib/assistant/events";
import { companyDescription, cut, dealList, insightOf, lastNote, recordFacts, taskList, unknownRef } from "@/lib/assistant/reads";
import { refArg, refOf, resolve } from "@/lib/assistant/refs";
import { fullName } from "@/lib/crm-input";
import { db, withoutQueryValues } from "@/lib/db";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 014 (FR-028, FR-029): the spoken briefs, composed from the read helpers; read-only, never starting an analysis or
 * research. Each section lists at most 10 items (5 for the quiet deals and the meeting's lists).
 */
export const QUIET_DAYS = 14;
type Section = Extract<AssistantCard, { kind: "brief" }>["sections"][number];
const section = (key: string, count: number, items: { type: "person" | "company" | "deal" | "task"; id: string; label: string; detail?: string | null }[]): Section => ({
  key,
  count,
  items: items.map((i) => ({ href: hrefFor(i), label: cut(i.label), ...(i.detail && { detail: cut(i.detail) }) })),
});

/** The member's open deals whose newest conversation note is older than 14 days, or that have none: oldest first. */
async function quietDeals(ctx: ToolCtx) {
  const last = sql<Date | null>`(select max(n.created_at) from note n where n.deal_id = ${deal.id} and n.kind in ('note', 'voice'))`;
  const since = new Date(warsawMidnight(warsawToday(ctx.now)).getTime() - QUIET_DAYS * 86_400_000);
  return db
    .select({ id: deal.id, title: deal.title, last })
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .where(and(eq(pipelineStage.kind, "open"), eq(deal.ownerId, ctx.memberId), or(sql`${last} is null`, lt(last, since))))
    .orderBy(sql`${last} asc nulls first`, asc(deal.createdAt))
    .limit(5);
}

async function morning(ctx: ToolCtx) {
  const [today, overdue, closing, quiet, [{ waiting }]] = await Promise.all([
    taskList(ctx, "today"),
    taskList(ctx, "overdue"),
    dealList(ctx, and(eq(pipelineStage.kind, "open"), eq(deal.ownerId, ctx.memberId), sql`${deal.expectedClose} between date_trunc('week', ${warsawToday(ctx.now)}::date)::date and (date_trunc('week', ${warsawToday(ctx.now)}::date) + interval '6 days')::date`), "close"),
    quietDeals(ctx),
    db.select({ waiting: sql<number>`count(*)::int` }).from(note).where(and(eq(note.kind, "voice"), eq(note.extractionStatus, "proposed"))),
  ]);
  const data = {
    date: warsawToday(ctx.now),
    tasksToday: today.data,
    tasksOverdue: overdue.data,
    dealsClosingThisWeek: closing.data,
    dealsWithoutContact14Days: quiet.map((d) => ({ ref: refOf(ctx.refs, "deal", d.id, d.title), title: d.title, lastContact: d.last ? new Date(d.last).toISOString().slice(0, 10) : null })),
    voiceNotesWaitingForReview: waiting,
  };
  const card: AssistantCard = {
    kind: "brief",
    rows: [{ field: "voiceWaiting", value: String(waiting) }],
    sections: [
      section("tasksToday", today.data.count, today.rows.map((t) => ({ type: "task", id: t.id, label: t.title, detail: t.time?.slice(0, 5) }))),
      section("tasksOverdue", overdue.data.count, overdue.rows.map((t) => ({ type: "task", id: t.id, label: t.title, detail: t.due }))),
      section("dealsClosing", closing.data.count, closing.rows.map((d) => ({ type: "deal", id: d.id, label: d.title, detail: d.expectedClose }))),
      section("dealsQuiet", quiet.length, quiet.map((d) => ({ type: "deal", id: d.id, label: d.title, detail: d.last ? new Date(d.last).toISOString().slice(0, 10) : null }))),
    ],
  };
  return { data, card };
}

async function meeting(ctx: ToolCtx, entry: { type: "person" | "company" | "deal"; id: string; label: string }) {
  const facts = await recordFacts(ctx, entry);
  if (!facts) return { data: { error: "not_found" } };
  const companyId = entry.type === "company" ? entry.id : (facts.companyId ?? null);
  const dealWhere = and(eq(pipelineStage.kind, "open"), entry.type === "deal" ? eq(deal.id, entry.id) : entry.type === "person" ? eq(deal.personId, entry.id) : eq(deal.companyId, entry.id));
  const [contacts, deals, last, tasks, insight, description] = await Promise.all([
    companyId ? db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName, title: person.title }).from(person).where(eq(person.companyId, companyId)).orderBy(asc(person.lastName)).limit(5) : [],
    entry.type === "deal" ? null : dealList(ctx, dealWhere, "close", 5),
    lastNote(entry),
    taskList(ctx, "all_open", entry, 5),
    entry.type === "company" ? null : insightOf(entry as { type: "deal" | "person"; id: string }),
    companyId ? companyDescription(companyId) : null,
  ]);
  const people = contacts.filter((p) => p.id !== entry.id);
  const data = {
    record: facts.data,
    contacts: people.map((p) => ({ ref: refOf(ctx.refs, "person", p.id, fullName(p)), name: fullName(p), title: p.title })),
    openDeals: deals?.data ?? null,
    lastContact: last ? { date: last.at.toISOString().slice(0, 10), author: last.author, kind: last.kind, text: cut(last.body) } : null,
    openTasks: tasks.data,
    nextSteps: insight?.nextSteps ?? [],
    companyDescription: description,
  };
  const card: AssistantCard = {
    kind: "brief",
    record: { href: hrefFor(entry), label: cut(facts.label) },
    rows: [...facts.rows, ...(data.lastContact ? [{ field: "lastContact", value: data.lastContact.date }] : []), ...(description ? [{ field: "description", value: cut(description.text) }] : [])].slice(0, 20),
    sections: [
      section("contacts", people.length, people.map((p) => ({ type: "person", id: p.id, label: fullName(p), detail: p.title }))),
      ...(deals ? [section("openDeals", deals.data.count, deals.rows.map((d) => ({ type: "deal", id: d.id, label: d.title, detail: d.stage })))] : []),
      section("openTasks", tasks.data.count, tasks.rows.map((t) => ({ type: "task", id: t.id, label: t.title, detail: t.due }))),
      ...(insight?.nextSteps.length ? [{ key: "nextSteps", count: insight.nextSteps.length, items: insight.nextSteps.map((s) => ({ href: hrefFor(entry), label: s })) }] : []),
    ],
  };
  return { data, card };
}

export const BRIEF_TOOLS = [
  defineTool({
    name: "morning_brief",
    kind: "read",
    description: "The member's day: tasks due today and overdue, own deals closing this week, own open deals without contact for 14 days, voice notes waiting for review.",
    params: z.strictObject({}),
    run: (ctx) => withoutQueryValues(morning(ctx)),
  }),
  defineTool({
    name: "meeting_brief",
    kind: "read",
    description: "A briefing before a meeting with a person, company or deal: who they are, contacts, open deals, last contact, open tasks, the analysis's next steps and the company description.",
    params: z.strictObject({ ref: refArg }),
    async run(ctx, { ref }) {
      const entry = resolve(ctx.refs, ref, ["person", "company", "deal"]);
      if (!entry) return unknownRef;
      return withoutQueryValues(meeting(ctx, entry as { type: "person" | "company" | "deal"; id: string; label: string }));
    },
  }),
];
