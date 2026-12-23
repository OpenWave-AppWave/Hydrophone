import { and, desc, eq, gte, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { company, deal, person } from "@/db/schema";
import { authenticateKey } from "@/lib/connect/keys";
import { tokens } from "@/lib/connect/tokens";
import { STAGE_KINDS } from "@/lib/crm-constants";
import { dealFacts, dealRows, insightOf, lastNote, openCounts, type Parent, personFacts, TASK_WINDOWS, taskFacts, taskRows } from "@/lib/crm-read";
import { db, withoutQueryValues } from "@/lib/db";
import { matching } from "@/lib/extraction/context";
import { authenticateGrant, oauthPossible, origin } from "@/lib/oauth-grants";
import { nameSql } from "@/lib/people";
import { createMcp, defineTool, personal, type Tool } from "@/lib/ocean/mcp";
import { isLegalEntity, mask, pii, safe, type Subject, text } from "@/lib/ocean/pii";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { proposeTools } from "./mcp-propose";
import { type Link, peopleAround } from "./people";
import { dealFilter, type Entry, isExternal, members, originOut, pipelines, readRecord, recordUuid, timeline } from "./read";

/**
 * 017 (FR-034 to FR-037, K18, K20, K21): `/api/mcp`, the CRM for AI clients. Every field that is personal in the REST API
 * (`piiField`) leaves here only as a token or as a text searched for the people around it. Left out on purpose: custom
 * fields and form answers (nobody can tell which hold personal data), links and audio.
 */

const PER_MINUTE = 120;
// shortcut: the first 200 members, page the list when a team grows past that.
const MAX_MEMBERS = 200;
/** Characters of text in one timeline answer; an assistant refuses or cuts much longer ones. Of a longer text only the start is searched. */
const MAX_ANSWER = 40_000;
const PARENTS = ["person", "company", "deal"] as const;
type Around = Awaited<ReturnType<typeof peopleAround>>;

const day = (value: Date | string | null) => (value === null ? null : safe(value instanceof Date ? value.toISOString() : value));
const ref = (id: string | null) => (id ? safe(id) : null);
const member = (id: string | null, name: string | null) => (id ? { id: safe(id), name: pii("OSOBA", name, `member:${id}`) } : null);
const linkOf = (type: Parent["type"], id: string): Link => ({ [`${type}Id`]: id });
const NOT_FOUND = { ok: false, code: "not_found" } as const;

const about = (around: Around, link: Link) => {
  const { personId, companyId } = around.placeOf(link);
  return { person: around.person(personId), company: around.company(companyId) };
};

// ---- Pieces the tools share

async function onePerson(id: string) {
  const p = await personFacts(id);
  if (!p) return null;
  const link = { personId: id };
  const around = await peopleAround([link]);
  return {
    id: safe(id),
    name: pii("OSOBA", p.name, id),
    email: pii("EMAIL", p.email, id),
    phone: pii("TELEFON", p.phone, id),
    jobTitle: text(p.title, around.subjects(link), 300),
    company: around.company(p.companyId),
    openDeals: p.openDeals,
    openTasks: p.openTasks,
    lastContact: day(p.lastContact),
  };
}

async function oneCompany(id: string) {
  const [c, counts, last] = await Promise.all([readRecord("company", id), openCounts({ type: "company", id }), lastNote({ type: "company", id })]);
  if (!c) return null;
  const link = { companyId: id };
  const around = await peopleAround([link]);
  const subjects = around.subjects(link);
  const staff = await db.select({ id: person.id }).from(person).where(eq(person.companyId, id)).orderBy(desc(person.updatedAt)).limit(20);
  return {
    ...around.company(id),
    city: text(c.city, subjects, 200),
    website: text(c.website, subjects, 300),
    legalForm: text(c.legalForm, subjects, 200),
    mainActivity: text(c.pkd, subjects, 300),
    vatStatus: c.vatStatus,
    nip: pii("ID", c.nip, id),
    phone: pii("TELEFON", c.phone, id),
    address: pii("ADRES", c.registeredAddress, id),
    description: text(c.description, subjects, 2000),
    people: staff.map((p) => around.person(p.id)),
    ...counts,
    lastContact: day(last?.at.toISOString().slice(0, 10) ?? null),
  };
}

async function oneDeal(id: string) {
  const d = await dealFacts(id);
  if (!d) return null;
  const link = { dealId: id };
  const around = await peopleAround([link]);
  const subjects = around.subjects(link);
  return {
    id: safe(id),
    title: text(d.title, subjects, 300),
    pipeline: { id: safe(d.pipelineId), name: d.pipeline },
    stage: { id: safe(d.stageId), name: d.stage, state: d.kind },
    stages: d.stages.map((s) => ({ id: safe(s.id), name: s.name, state: s.kind })),
    amountMinor: d.amountMinor,
    currency: d.currency,
    expectedClose: day(d.expectedClose),
    lostReason: text(d.lostReason, subjects, 1000),
    owner: member(d.ownerId, d.owner),
    contact: around.person(d.personId),
    company: around.company(d.companyId),
    openTasks: d.openTasks,
    lastContact: day(d.lastContact),
  };
}

async function deals(where: SQL | undefined, order: "close" | "recent", limit: number) {
  const { count, totals, rows } = await dealRows(where, order, limit);
  const around = await peopleAround(rows.map((d) => ({ dealId: d.id })));
  return {
    count,
    totals,
    items: rows.map((d) => ({ id: safe(d.id), title: text(d.title, around.subjects({ dealId: d.id }), 300), stage: d.stage, amountMinor: d.amountMinor, currency: d.currency, expectedClose: day(d.expectedClose), ...about(around, { dealId: d.id }) })),
  };
}

async function tasks(of: { assigneeId?: string; about?: Parent }, window: (typeof TASK_WINDOWS)[number], limit: number) {
  const { count, rows } = await taskRows(of, window, new Date(), limit);
  const around = await peopleAround(rows);
  return {
    count,
    items: rows.map((t) => ({ id: safe(t.id), title: text(t.title, around.subjects(t), 300), dueDate: day(t.due), dueTime: t.time && safe(t.time), assignee: member(t.assigneeId, t.assignee), dealId: ref(t.dealId), ...about(around, t) })),
  };
}

async function entries(type: Parent["type"], id: string, query: { limit: number; cursor?: string }) {
  const max = Math.min(4000, Math.floor(MAX_ANSWER / query.limit));
  // More than is shown: names are found in what comes just after it too.
  const page = await timeline(type, id, query, (e) => e, 2 * max + 1000);
  if (!page) return NOT_FOUND;
  if (!page.ok) return page;
  const around = await peopleAround(page.value.items);
  const view = (e: Entry) => {
    const origin = originOut(e);
    const email = e.received?.type === "email" ? e.received : null;
    // The sender signs the email, maybe under another name than the person's.
    const sender: Subject[] = email && e.personId ? [{ id: e.personId, name: email.from.replace(/<[^>]*>?/g, "") }] : [];
    const subjects = [...around.subjects(e), ...sender];
    return {
      id: safe(e.id),
      kind: e.kind,
      at: day(e.createdAt),
      author: member(e.authorId, e.authorName),
      origin: origin && { kind: origin.kind, name: text(origin.name, null, 200) },
      // Written by somebody outside the team.
      external: isExternal(e.kind),
      fromStageId: ref(e.fromStageId),
      toStageId: ref(e.toStageId),
      from: pii("OSOBA", email?.from, e.personId),
      subject: text(email?.subject, subjects, 500),
      // A received conversation only after a member allowed AI to read it (FR-048).
      text: e.received?.type === "recording" && !e.received.aiAllowedAt ? null : text(e.body, subjects, max),
    };
  };
  return { ok: true as const, value: { items: page.value.items.map(view), nextCursor: page.value.nextCursor && safe(page.value.nextCursor) } };
}

async function insights(type: "person" | "deal", id: string) {
  const insight = await insightOf({ type, id }, "whole");
  if (!insight) return null;
  const link = linkOf(type, id);
  const subjects = (await peopleAround([link])).subjects(link);
  const list = (items: string[]) => items.map((item) => text(item, subjects, 500));
  return { status: insight.status, at: insight.at && safe(insight.at), summary: list(insight.summary), nextSteps: list(insight.nextSteps), risks: list(insight.risks) };
}

// ---- Tools

const recordId = z.object({ id: recordUuid() });
const one = (name: string, title: string, description: string, load: (id: string) => Promise<object | null>) =>
  defineTool({ name, title, description, kind: "read", input: recordId, run: async ({ input }) => {
    const value = await load(input.id);
    return value ? { ok: true, value } : NOT_FOUND;
  } });
const MONEY = "amountMinor is in the currency's smallest unit (12345 PLN = 123.45 zł). Never add up different currencies.";
const limit = (max: number, initial: number) => z.number().int().min(1).max(max).default(initial);

const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Companies by words of their names as the client sees them: found by a hidden part, a company would give its owner away. */
async function companiesNamed(query: string) {
  const asked = words(query).filter((word) => word.length > 1);
  if (!asked.length) return [];
  // shortcut: the 500 last changed candidates, page them when that many companies share a word.
  const rows = (await db.select({ id: company.id, name: company.name, krs: company.krs }).from(company).where(matching(company.name, asked)).orderBy(desc(company.updatedAt)).limit(500)).filter((c) => isLegalEntity(c.name, c.krs));
  const around = await peopleAround(rows.map((c) => ({ companyId: c.id })));
  const blank = { issue: async (values: { hmac: string }[]) => new Map(values.map((v) => [v.hmac, " "])), reveal: async () => new Map<string, string>(), linked: async () => new Set<string>() };
  const seen = z.array(z.string()).parse(await mask(rows.map((c) => around.company(c.id)?.name ?? ""), { store: blank, hmacKey: tokens.hmacKey }));
  return rows.filter((_, i) => asked.every((word) => words(seen[i]).some((shown) => shown.startsWith(word)))).slice(0, 10).map((c) => around.company(c.id));
}

export const tools: Tool[] = [
  defineTool({
    name: "find_people",
    title: "Find people",
    description: "People by their whole name, email or phone, or by its token; parts of them find nothing. Give exactly one. To list the people of a company use get_company.",
    kind: "read",
    input: z.object({ name: personal(z.string().max(400)).optional(), email: personal(z.string().max(254)).optional(), phone: personal(z.string().max(50)).optional() }),
    run: async ({ input: { name, email, phone } }) => {
      if ([name, email, phone].filter((v) => v?.trim()).length !== 1) return { ok: false, code: "give_exactly_one" };
      const digits = phone?.replace(/\D/g, "").replace(/^(?:00)?48(?=\d{9}$)/, "") ?? "";
      if (phone && digits.length < 6) return { ok: true, value: { items: [] } };
      const whole = name?.trim().replace(/\s+/g, " ").toLowerCase();
      const found = await db
        .select({ id: person.id, email: person.email, phone: person.phone, companyId: person.companyId })
        .from(person)
        .where(
          whole
            ? or(sql`lower(${nameSql}) = ${whole}`, sql`lower(concat_ws(' ', ${person.lastName}, ${person.firstName})) = ${whole}`)
            : email
              ? eq(person.email, email.trim().toLowerCase())
              : sql`regexp_replace(regexp_replace(${person.phone}, '\\D', '', 'g'), '^(00)?48(?=\\d{9}$)', '') = ${digits}`,
        )
        .limit(10);
      const around = await peopleAround(found.map((p) => ({ personId: p.id })));
      return { ok: true, value: { items: found.map((p) => ({ ...around.person(p.id), email: pii("EMAIL", p.email, p.id), phone: pii("TELEFON", p.phone, p.id), company: around.company(p.companyId) })) } };
    },
  }),
  defineTool({
    name: "find_companies",
    title: "Find companies",
    description: "Companies by words of the name as you see it (words: Acme), or by the whole name (name), also as its token: the only way for a company named after its owner. Give exactly one.",
    kind: "read",
    input: z.object({ words: z.string().min(2).max(100).optional(), name: personal(z.string().min(2).max(300)).optional() }),
    run: async ({ input }) => {
      if (Boolean(input.words) === Boolean(input.name)) return { ok: false, code: "give_exactly_one" };
      if (input.words) return { ok: true, value: { items: await companiesNamed(input.words) } };
      const rows = await db.select({ id: company.id }).from(company).where(sql`lower(${company.name}) = ${input.name!.trim().toLowerCase()}`).limit(10);
      const around = await peopleAround(rows.map((c) => ({ companyId: c.id })));
      return { ok: true, value: { items: rows.map((c) => around.company(c.id)) } };
    },
  }),
  one("get_person", "One person", "A person (id): contact data as tokens, company, open deals and tasks, last contact.", onePerson),
  one("get_company", "One company", "A company (id): register facts, description, its people, open deals and tasks, last contact.", oneCompany),
  one("get_deal", "One deal", `A deal (id) with its stage, the stages it can move to, contact, company and owner. ${MONEY}`, oneDeal),
  one("get_task", "One task", "A task (id): when it is due, whose it is and what it is about.", async (id) => {
    const [t, row] = await Promise.all([taskFacts(id), readRecord("task", id)]);
    if (!t || !row) return null;
    const around = await peopleAround([row]);
    return { id: safe(id), title: text(t.title, around.subjects(row), 300), dueDate: day(t.due), dueTime: t.time && safe(t.time), done: Boolean(t.doneAt), assignee: member(t.assigneeId, t.assignee), dealId: ref(row.dealId), ...about(around, row) };
  }),
  defineTool({
    name: "list_deals",
    title: "Deals",
    description: `Deals with their count and totals per currency, for all that match, and the newest or soonest closing of them. Without filters: every open deal. Stage and pipeline ids come from list_pipelines. ${MONEY}`,
    kind: "read",
    input: z.object({
      state: z.enum(STAGE_KINDS).default("open"),
      stageId: recordUuid().optional(),
      pipelineId: recordUuid().optional(),
      companyId: recordUuid().optional(),
      personId: recordUuid().optional(),
      ownerId: z.string().max(100).regex(/^[\w-]+$/).optional().describe("A member's id from list_members."),
      closingFrom: z.iso.date().optional().describe("Expected close, first day."),
      closingTo: z.iso.date().optional().describe("Expected close, last day."),
      limit: limit(50, 25),
    }),
    run: async ({ input: { ownerId, closingFrom, closingTo, limit, ...filter } }) => {
      const closing = closingFrom ?? closingTo;
      if (closing !== undefined && [closingFrom, closingTo].some((d) => d !== undefined && d < "1000")) return { ok: false, code: "invalid_date" };
      const where = and(dealFilter({ ...filter, limit }), ownerId ? eq(deal.ownerId, ownerId) : undefined, closingFrom ? gte(deal.expectedClose, closingFrom) : undefined, closingTo ? lte(deal.expectedClose, closingTo) : undefined);
      return { ok: true, value: await deals(where, closing ? "close" : "recent", limit) };
    },
  }),
  defineTool({
    name: "list_tasks",
    title: "Open tasks",
    description: "Open tasks by due date, of one member or about one record when given. window: when they are due.",
    kind: "read",
    input: z.object({ window: z.enum(TASK_WINDOWS).default("all_open"), assigneeId: z.string().max(100).regex(/^[\w-]+$/).optional().describe("A member's id from list_members."), aboutType: z.enum(PARENTS).optional(), aboutId: recordUuid().optional(), limit: limit(50, 25) }),
    run: async ({ input }) => {
      if (Boolean(input.aboutType) !== Boolean(input.aboutId)) return { ok: false, code: "give_type_and_id" };
      return { ok: true, value: await tasks({ assigneeId: input.assigneeId, about: input.aboutType && { type: input.aboutType, id: input.aboutId! } }, input.window, input.limit) };
    },
  }),
  defineTool({
    name: "get_timeline",
    title: "Timeline",
    description: "Notes, voice transcripts, done tasks, received emails and stage changes of a record, newest first. external: true means somebody outside the team wrote it. Continue with cursor = nextCursor.",
    kind: "read",
    input: z.object({ type: z.enum(PARENTS), id: recordUuid(), limit: limit(20, 10), cursor: z.string().max(500).optional() }),
    run: ({ input: { type, id, ...query } }) => entries(type, id, query),
  }),
  defineTool({
    name: "get_insights",
    title: "Sales analysis",
    description: "The stored analysis of a deal's or person's conversations: summary, next steps and risks. It is never started from here.",
    kind: "read",
    input: z.object({ type: z.enum(["person", "deal"]), id: recordUuid() }),
    run: async ({ input }) => {
      const value = await insights(input.type, input.id);
      return value ? { ok: true, value } : NOT_FOUND;
    },
  }),
  defineTool({
    name: "meeting_brief",
    title: "Brief before a meeting",
    description: `A person, company or deal in one answer: its facts, open deals and tasks, the last entries of the timeline and the stored analysis. ${MONEY}`,
    kind: "read",
    input: z.object({ type: z.enum(PARENTS), id: recordUuid() }),
    run: async ({ input: { type, id } }) => {
      const record = await { person: onePerson, company: oneCompany, deal: oneDeal }[type](id);
      if (!record) return NOT_FOUND;
      const [open, todo, last, analysis] = await Promise.all([
        type === "deal" ? null : deals(dealFilter({ state: "open", [`${type}Id`]: id, limit: 5 }), "close", 5),
        tasks({ about: { type, id } }, "all_open", 5),
        entries(type, id, { limit: 3 }),
        type === "company" ? null : insights(type, id),
      ]);
      return { ok: true, value: { record, openDeals: open, openTasks: todo, timeline: last.ok ? last.value.items : [], analysis } };
    },
  }),
  defineTool({ name: "list_pipelines", title: "Pipelines and stages", description: "Active pipelines with their stages in order. state: open, won or lost.", kind: "read", input: z.object({}), run: async () => ({ ok: true, value: { items: (await pipelines()).map((p) => ({ ...p, id: safe(p.id), stages: p.stages.map((s) => ({ id: safe(s.id), name: s.name, state: s.kind })) })) } }) }),
  defineTool({ name: "list_members", title: "Team members", description: "Active members, for owner and assignee filters. Names are tokens.", kind: "read", input: z.object({}), run: async () => ({ ok: true, value: { items: (await members()).filter((m) => m.active).slice(0, MAX_MEMBERS).map((m) => member(m.id, m.name)) } }) }),
];

export const mcp = createMcp({
  name: "hydrophone",
  version: "1",
  origin: origin(),
  instructions: "Hydrophone is the CRM of a small sales team: people, companies, deals in pipelines, tasks and a timeline. Dates and times are UTC unless they are plain days.",
  tools: [...tools, ...proposeTools].map((tool) => ({ ...tool, run: (context: never) => withoutQueryValues(tool.run(context)) }) as Tool),
  // An assistant signs in, or uses a key.
  oauth: oauthPossible() ? { metadataUrl: `${origin()}/.well-known/oauth-protected-resource/api/mcp`, origins: ["https://claude.ai", "https://claude.com", "https://chatgpt.com"] } : undefined,
  authenticate: (request) => withoutQueryValues((async () => (await authenticateKey(request)) ?? (await authenticateGrant(request)))()),
  limit: ({ id }) => (allow(`mcp:${id}`, PER_MINUTE, 60_000) ? { ok: true } : { ok: false, retryAfterS: secondsLeft(`mcp:${id}`) }),
  pii: tokens,
  onError: (tool, error) => console.error(`mcp: ${tool} failed (${error instanceof Error ? error.name : "unknown"})`),
});
