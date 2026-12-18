import { and, desc, eq, gte, inArray, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { deal, note, pipelineStage, task, user } from "@/db/schema";
import { db } from "@/lib/db";
import { hrefOf, type Link, type Ref, type ResolvedQuestion } from "@/lib/live/intent";
import { addDays, warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 011 (FR-015, SR-004): the named questions, each its own fixed read-only query with bound parameters, at most 10 rows
 * listed. Built only from enum values and ids resolved from the context; the results go to translated templates
 * (`voice.answers.*`), never to the LLM. Conversation notes are kinds `note` and `voice`, never 012's `analysis`.
 */
export type QueryAnswer = {
  key: ResolvedQuestion["name"] | "choice";
  values: Record<string, string | number>;
  // Totals per currency, never summed across currencies; minor units.
  totals: { currency: string; amountMinor: number }[];
  links: Link[];
  more?: string;
};

const LIMIT = 10;
const CONVERSATION = ["note", "voice"] as const;

const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const monday = (day: string) => addDays(day, -((weekday(day) + 6) % 7));
const monthStart = (day: string) => `${day.slice(0, 8)}01`;
const nextMonth = (day: string) => {
  const d = new Date(`${monthStart(day)}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
};
const previousMonth = (day: string) => monthStart(addDays(monthStart(day), -1));
const quarterStart = (day: string) => `${day.slice(0, 5)}${String(Math.floor((Number(day.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;

/** Calendar windows [from, to] of Warsaw days (inclusive) for dates, as used by deals_closing and my_tasks. */
export function dayWindow(window: "today" | "tomorrow" | "this_week" | "this_month" | "next_month", now: Date) {
  const today = warsawToday(now);
  switch (window) {
    case "today":
      return [today, today];
    case "tomorrow":
      return [addDays(today, 1), addDays(today, 1)];
    case "this_week":
      return [monday(today), addDays(monday(today), 6)];
    case "this_month":
      return [monthStart(today), addDays(nextMonth(today), -1)];
    case "next_month":
      return [nextMonth(today), addDays(nextMonth(nextMonth(today)), -1)];
  }
}

/** Instants [from, to) of a closing period, from Warsaw midnights. */
export function periodWindow(period: "this_month" | "last_month" | "this_quarter" | "this_year", now: Date): [Date, Date] {
  const today = warsawToday(now);
  const [from, to] =
    period === "this_month"
      ? [monthStart(today), nextMonth(today)]
      : period === "last_month"
        ? [previousMonth(today), monthStart(today)]
        : period === "this_quarter"
          ? [quarterStart(today), nextMonth(nextMonth(nextMonth(quarterStart(today))))]
          : [`${today.slice(0, 4)}-01-01`, `${Number(today.slice(0, 4)) + 1}-01-01`];
  return [warsawMidnight(from), warsawMidnight(to)];
}

async function deals(where: SQL | undefined) {
  const [rows, sums] = await Promise.all([
    db.select({ id: deal.id, title: deal.title }).from(deal).innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId)).where(where).orderBy(desc(deal.updatedAt)).limit(LIMIT),
    db
      .select({ currency: deal.currency, count: sql<number>`count(*)::int`, amountMinor: sql<string>`coalesce(sum(${deal.amountMinor}), 0)` })
      .from(deal)
      .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
      .where(where)
      .groupBy(deal.currency)
      .orderBy(deal.currency)
      .limit(LIMIT),
  ]);
  return {
    count: sums.reduce((n, s) => n + s.count, 0),
    totals: sums.filter((s) => Number(s.amountMinor) > 0).map((s) => ({ currency: s.currency, amountMinor: Number(s.amountMinor) })),
    links: rows.map((d) => ({ href: `/deals/${d.id}`, label: d.title })),
  };
}

const choice = (about: Ref[]): QueryAnswer => ({ key: "choice", values: {}, totals: [], links: about.map((r) => ({ href: hrefOf(r), label: r.label })) });
const parentColumn = (ref: Ref) => (ref.type === "person" ? "person" : ref.type === "company" ? "company" : "deal");

export async function runQuestion(q: ResolvedQuestion, memberId: string, now = new Date()): Promise<QueryAnswer> {
  const today = warsawToday(now);
  switch (q.name) {
    case "open_deals": {
      if (q.about.length > 1) return choice(q.about);
      const about = q.about[0];
      const found = await deals(
        and(
          eq(pipelineStage.kind, "open"),
          q.stageId ? eq(deal.stageId, q.stageId) : undefined,
          about ? (about.type === "company" ? eq(deal.companyId, about.id) : eq(deal.personId, about.id)) : undefined,
          q.mine ? eq(deal.ownerId, memberId) : undefined,
        ),
      );
      return { key: q.name, values: { count: found.count, stage: q.stageName ?? "none", about: about?.label ?? "none", mine: q.mine ? "yes" : "no" }, totals: found.totals, links: found.links, more: "/deals?layout=list" };
    }
    case "deals_closing": {
      const [from, to] = q.window === "overdue" ? [null, addDays(today, -1)] : dayWindow(q.window, now);
      const found = await deals(and(eq(pipelineStage.kind, "open"), from ? gte(deal.expectedClose, from) : undefined, lte(deal.expectedClose, to)));
      return { key: q.name, values: { count: found.count, window: q.window }, totals: found.totals, links: found.links, more: "/deals?layout=list" };
    }
    case "won_lost": {
      const [from, to] = periodWindow(q.period, now);
      const found = await deals(and(eq(pipelineStage.kind, q.outcome), gte(deal.closedAt, from), lt(deal.closedAt, to)));
      return { key: q.name, values: { count: found.count, outcome: q.outcome, period: q.period }, totals: found.totals, links: found.links, more: "/deals?layout=list" };
    }
    case "my_tasks": {
      const [from, to] = q.window === "overdue" ? [null, addDays(today, -1)] : q.window === "all_open" ? [null, null] : dayWindow(q.window, now);
      const where = and(eq(task.assigneeId, memberId), isNull(task.doneAt), from ? gte(task.dueDate, from) : undefined, to ? lte(task.dueDate, to) : undefined);
      const [rows, [{ count }]] = await Promise.all([
        db.select({ id: task.id, title: task.title }).from(task).where(where).orderBy(sql`${task.dueDate} asc nulls last`, task.dueTime, task.createdAt).limit(LIMIT),
        db.select({ count: sql<number>`count(*)::int` }).from(task).where(where),
      ]);
      return { key: q.name, values: { count, window: q.window }, totals: [], links: rows.map((r) => ({ href: `/tasks/${r.id}`, label: r.title })), more: "/tasks" };
    }
    case "last_contact": {
      if (q.about.length > 1) return choice(q.about);
      const ref = q.about[0];
      const column = { person: note.personId, company: note.companyId, deal: note.dealId }[parentColumn(ref)];
      const taskColumn = { person: task.personId, company: task.companyId, deal: task.dealId }[parentColumn(ref)];
      const [[last], [{ open }]] = await Promise.all([
        db
          .select({ createdAt: note.createdAt, author: user.name })
          .from(note)
          .leftJoin(user, eq(user.id, note.authorId))
          .where(and(eq(column, ref.id), inArray(note.kind, CONVERSATION)))
          .orderBy(desc(note.createdAt))
          .limit(1),
        db.select({ open: sql<number>`count(*)::int` }).from(task).where(and(eq(taskColumn, ref.id), isNull(task.doneAt))),
      ]);
      const values = last ? { name: ref.label, date: last.createdAt.toISOString(), author: last.author ?? "", open } : { name: ref.label, date: "none", author: "", open };
      return { key: q.name, values, totals: [], links: [{ href: hrefOf(ref), label: ref.label }] };
    }
  }
}
