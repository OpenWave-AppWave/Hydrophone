import { and, eq, gte, lt, lte, type SQL } from "drizzle-orm";
import { z } from "zod";
import { deal, pipelineStage } from "@/db/schema";
import { defineTool, hrefFor, type ToolCtx, type ToolResult } from "@/lib/assistant/define";
import type { AssistantCard } from "@/lib/assistant/events";
import { type RefEntry, type RefType, refArg, refOf, resolve } from "@/lib/assistant/refs";
import { companyFacts, companyProfile, cut, dealFacts, dealRows, insightOf, lastNote, LIMIT, openCounts, type Parent, personFacts, SEARCH_TYPES, searchCrm, TASK_WINDOWS, taskFacts, taskRows, type TaskWindow, timelineRows } from "@/lib/crm-read";
import { withoutQueryValues } from "@/lib/db";
import { dayWindow, periodWindow } from "@/lib/live/queries";
import { addDays, warsawToday } from "@/lib/warsaw";

/**
 * 014 (FR-015, SR-003, SR-010): the read tools, on the shared queries of `crm-read.ts`: at most 10 rows listed, what any
 * member sees in the UI; "mine" is always `ctx.memberId`. Each returns compact data with refs for the model and a card
 * for the panel (built here from the same rows, never from model text).
 */
const money = (minor: number | null, currency: string) => (minor === null ? null : `${(minor / 100).toFixed(2)} ${currency}`);
export const unknownRef = { data: { error: "unknown_ref" } } satisfies ToolResult;
const linkOf = (entry: Pick<RefEntry, "type" | "id" | "label">) => ({ href: hrefFor(entry), label: cut(entry.label) });
const show = (ctx: ToolCtx, type: RefType, id: string, label: string) => refOf(ctx.refs, type, id, label);

// --- search_records ---

const searchParams = z.strictObject({
  text: z.string().min(1).max(100).describe("Names or words to look for; inflected Polish forms are fine."),
  types: z.array(z.enum(SEARCH_TYPES)).max(4).optional().describe("Limit to these record types."),
  limit: z.number().int().min(1).max(LIMIT).optional(),
});

async function searchRecords(ctx: ToolCtx, { text, types, limit }: z.output<typeof searchParams>): Promise<ToolResult> {
  const found = (await searchCrm(text, types, limit)).map((r) => ({
    type: r.type,
    id: r.id,
    label: r.label,
    facts: r.type === "person" ? [r.title, r.company].filter(Boolean).join(", ") : r.type === "company" ? (r.city ?? "") : r.type === "deal" ? [r.stage, money(r.amountMinor, r.currency)].filter(Boolean).join(", ") : r.due ? `due ${r.due}` : "",
  }));
  return {
    data: { count: found.length, results: found.map((r) => ({ ref: show(ctx, r.type, r.id, r.label), type: r.type, label: r.label, facts: cut(r.facts) })) },
    card: found.length ? { kind: "records", items: found.map((r) => ({ ...linkOf(r), type: r.type, ...(r.facts && { detail: cut(r.facts) }) })) } : undefined,
  };
}

// --- record_details ---

type Details = { data: Record<string, unknown>; rows: { field: string; value: string }[]; label: string; companyId?: string | null };

/** The facts `record_details` and `meeting_brief` share; null when the record is gone. */
export async function recordFacts(ctx: ToolCtx, entry: RefEntry): Promise<Details | null> {
  const row = (field: string, value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? [] : [{ field, value: cut(String(value)) }]);
  if (entry.type === "person") {
    const p = await personFacts(entry.id);
    if (!p) return null;
    const { openTasks, openDeals, lastContact } = p;
    const data = { ref: show(ctx, "person", entry.id, p.name), name: p.name, title: p.title, company: p.companyId ? { ref: show(ctx, "company", p.companyId, p.company ?? ""), name: p.company } : null, email: p.email, phone: p.phone, openTasks, openDeals, lastContact };
    return { label: p.name, companyId: p.companyId, data, rows: [...row("title", p.title), ...row("company", p.company), ...row("email", p.email), ...row("phone", p.phone), ...row("openDeals", openDeals), ...row("openTasks", openTasks), ...row("lastContact", lastContact)] };
  }
  if (entry.type === "company") {
    const c = await companyFacts(entry.id);
    if (!c) return null;
    return { label: c.name, data: { ref: show(ctx, "company", entry.id, c.name), ...c }, rows: [...row("nip", c.nip), ...row("city", c.city), ...row("website", c.website), ...row("openDeals", c.openDeals), ...row("openTasks", c.openTasks), ...row("lastContact", c.lastContact)] };
  }
  if (entry.type === "deal") {
    const d = await dealFacts(entry.id);
    if (!d) return null;
    const amount = money(d.amountMinor, d.currency);
    const data = {
      ref: show(ctx, "deal", entry.id, d.title),
      title: d.title,
      pipeline: { ref: show(ctx, "pipeline", d.pipelineId, d.pipeline), name: d.pipeline },
      stage: { ref: show(ctx, "stage", d.stageId, d.stage), name: d.stage, kind: d.kind },
      amount,
      expectedClose: d.expectedClose,
      owner: d.owner,
      company: d.companyId ? { ref: show(ctx, "company", d.companyId, d.company ?? ""), name: d.company } : null,
      contact: d.personId ? { ref: show(ctx, "person", d.personId, d.contact ?? ""), name: d.contact } : null,
      stagesOfPipeline: d.stages.map((s) => ({ ref: show(ctx, "stage", s.id, s.name), name: s.name, kind: s.kind })),
      openTasks: d.openTasks,
      lastContact: d.lastContact,
    };
    return {
      label: d.title,
      companyId: d.companyId,
      data,
      rows: [...row("pipeline", d.pipeline), ...row("stage", d.stage), ...row("amount", amount), ...row("expectedClose", d.expectedClose), ...row("owner", d.owner), ...row("company", d.company), ...row("contact", d.contact), ...row("openTasks", d.openTasks)],
    };
  }
  if (entry.type === "task") {
    const t = await taskFacts(entry.id);
    if (!t) return null;
    const about = t.about && { ref: show(ctx, t.about.type, t.about.id, t.about.label), name: t.about.label };
    const data = { ref: show(ctx, "task", entry.id, t.title), title: t.title, due: t.due, time: t.time, assignee: t.assignee, done: Boolean(t.doneAt), about };
    return { label: t.title, data, rows: [...row("due", t.due), ...row("time", t.time), ...row("assignee", t.assignee), ...row("done", t.doneAt ? "yes" : "no"), ...row("about", about?.name)] };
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
  const { rows, count, totals } = await dealRows(where, order, limit);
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
  window: z.enum(TASK_WINDOWS).optional().describe("Due window; default all_open."),
  about: refArg.optional().describe("Tasks linked to this person, company or deal (anyone's); without it the member's own tasks."),
});

/** Open tasks (the member's, or a record's) due in a window, by due date: data and card. */
export async function taskList(ctx: ToolCtx, window: TaskWindow = "all_open", about: Parent | null = null, limit = LIMIT) {
  const { count, rows } = await taskRows(about ? { about } : { assigneeId: ctx.memberId }, window, ctx.now, limit);
  const data = { count, window, tasks: rows.map((t) => ({ ref: show(ctx, "task", t.id, t.title), title: t.title, due: t.due, time: t.time, about: t.about })) };
  const card: AssistantCard = {
    kind: "tasks",
    count,
    items: rows.map((t) => ({ ...linkOf({ type: "task", id: t.id, label: t.title }), due: t.due, time: t.time, about: t.about ? cut(t.about) : null })),
    ...(count > rows.length && { more: { href: "/tasks", label: "" } }),
  };
  return { data, card, rows };
}

// --- timeline_summary, last_contact, sales_insights, company_profile ---

const RECORD_TYPES = ["person", "company", "deal"] as const;
const refOnly = z.strictObject({ ref: refArg });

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
      const items = (await withoutQueryValues(timelineRows(entry as Parent, limit))).map((e) => ({ at: e.at.toISOString(), author: e.author ?? "", kind: e.kind, text: cut(e.text) }));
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
      const c = await withoutQueryValues(companyProfile(entry.id));
      if (!c) return { data: { error: "not_found" } };
      const rows = [
        ["nip", c.nip],
        ["vatStatus", c.vatStatus],
        ["address", c.address],
        ["city", c.city],
        ["website", c.website],
        ["description", c.description?.text],
      ].flatMap(([field, value]) => (value ? [{ field: field!, value: cut(value) }] : []));
      return { data: { ref, ...c }, card: { kind: "details", record: linkOf(entry), rows } };
    },
  }),
];
