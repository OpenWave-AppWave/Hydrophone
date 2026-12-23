import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountEvent, appSetting, assistantConversation, deal, liveSession, note, task, voiceChange } from "@/db/schema";
import { confirmPending, markHeard, proposeChange, undoAssistantChange } from "@/lib/assistant/confirm";
import { beginTurn, cleanupConversations, endConversation, forgetAll, openConversation } from "@/lib/assistant/conversations";
import { newRefs, refOf } from "@/lib/assistant/refs";
import { assistantSetting, DEFAULT_TURNS_PER_DAY, saveAssistantSetting, turnsLeftToday } from "@/lib/assistant/settings";
import { runTool, type ToolCtx } from "@/lib/assistant/tools";
import { createCompany } from "@/lib/companies";
import { dealInput, taskInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal, moveDeal } from "@/lib/deals";
import { voiceChangesFor } from "@/lib/extraction/read";
import { addNote } from "@/lib/notes";
import { createPerson } from "@/lib/people";
import { archivePipeline, createPipeline } from "@/lib/pipelines";
import { completeTask, createTask, updateTask } from "@/lib/tasks";
import { createMember } from "@/lib/team";
import { createView } from "@/lib/views/store";
import { warsawMidnight } from "@/lib/warsaw";
import { type Sales, sales } from "@/test/sales";

vi.stubEnv("ENCRYPTION_KEYS", process.env.ENCRYPTION_KEYS ?? `k1:${Buffer.alloc(32, 7).toString("base64")}`);
const t = randomBytes(3).toString("hex");
let me = "";
let other = "";
let st: Sales;
let saved: { value: string } | undefined;
// A Saturday morning in Warsaw (winter: UTC+1).
const NOW = new Date("2026-12-19T09:00:00Z");

async function member(label: string) {
  const created = await createMember(`assistant.${label}.${t}@db-test.example`, `Asystent ${label}`, `db-test-${randomBytes(8).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  return created.userId;
}
const ctx = (memberId = me, now = NOW): ToolCtx => ({ memberId, conversationId: randomUUID(), locale: "pl", now, refs: newRefs() });
const run = async (c: ToolCtx, name: string, args: unknown) => runTool(c, name, JSON.stringify(args));
async function newDeal(fields: Record<string, string>) {
  const result = await createDeal(me, dealInput.parse({ title: `Szansa ${t}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: me, companyId: "", personId: "", expectedClose: "", lostReason: "", ...fields }));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function newTask(fields: Record<string, string>) {
  const result = await createTask(me, taskInput.parse({ title: `Zadanie ${t}`, dueDate: "", dueTime: "", assigneeId: me, personId: "", companyId: "", dealId: "", ...fields }));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
/** A conversation in memory with its counters row, as the open route makes it. */
async function conversation(memberId = me) {
  const [row] = await db.insert(assistantConversation).values({ memberId, mode: "voice" }).returning({ id: assistantConversation.id });
  return openConversation({ id: row.id, memberId, memberName: "Asystent", locale: "pl", mode: "voice", liveSessionId: null, page: null, turnsLeft: 100 });
}
/** Proposes through the tool, confirms by tap; returns the confirm result. */
async function proposeAndTap(state: Awaited<ReturnType<typeof conversation>>, name: string, args: unknown) {
  const result = await runTool({ memberId: state.memberId, conversationId: state.id, locale: "pl", now: new Date(), refs: state.refs }, name, JSON.stringify(args));
  if (!result.pending) throw new Error(`no pending change: ${JSON.stringify(result.data)}`);
  const { pending } = proposeChange(state, result.pending);
  return { pending, confirm: () => confirmPending(state.id, state.memberId, "tap", undefined, pending.id) };
}

beforeAll(async () => {
  [saved] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "assistant"));
  await db.delete(appSetting).where(eq(appSetting.name, "assistant"));
  me = await member("me");
  other = await member("other");
  st = await sales();
});

afterAll(async () => {
  forgetAll();
  await db.delete(appSetting).where(eq(appSetting.name, "assistant"));
  if (saved) await db.insert(appSetting).values({ name: "assistant", value: saved.value });
  await db.$client.end();
});

describe("schema", () => {
  it("voice_change refuses confirmed_via or a conversation on a note change", async () => {
    await expect(db.insert(voiceChange).values({ recordType: "deal", recordId: randomUUID(), field: "stageId", confirmedVia: "tap" })).rejects.toThrow();
    const state = await conversation();
    await expect(db.insert(voiceChange).values({ recordType: "deal", recordId: randomUUID(), field: "stageId", conversationId: state.id })).rejects.toThrow();
    await db.insert(voiceChange).values({ recordType: "deal", recordId: randomUUID(), field: "stageId", source: "assistant", conversationId: state.id, confirmedVia: "voice" });
  });
});

describe("settings (FR-030, FR-032)", () => {
  it("150 turns without a row; saving is audited; turns count from the Warsaw midnight across conversations", async () => {
    expect((await assistantSetting()).turnsPerDay).toBe(DEFAULT_TURNS_PER_DAY);
    await saveAssistantSetting({ turnsPerDay: 3 }, me);
    expect((await assistantSetting()).turnsPerDay).toBe(3);
    const [event] = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, me));
    expect(event).toEqual({ type: "assistant_saved", detail: "3 turns/day, engine cascaded" });
    const who = await member("days");
    const midnight = warsawMidnight("2026-12-19");
    await db.insert(assistantConversation).values([
      { memberId: who, mode: "typed", turns: 5, startedAt: new Date(midnight.getTime() - 1) },
      { memberId: who, mode: "voice", turns: 2, startedAt: midnight },
    ]);
    expect(await turnsLeftToday(who, 3, NOW)).toBe(1);
    expect(await turnsLeftToday(who, 3, new Date(midnight.getTime() - 1_000))).toBe(0);
  });

  it("beginTurn shares the daily cap between two conversations", async () => {
    await saveAssistantSetting({ turnsPerDay: 3 }, me);
    const who = await member("cap");
    const [a, b] = [await conversation(who), await conversation(who)];
    const results = await Promise.all([beginTurn(a.id, who, "x", "voice"), beginTurn(b.id, who, "x", "typed"), beginTurn(a.id, who, "x", "voice"), beginTurn(b.id, who, "x", "typed")]);
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "assistant_used_up" }]);
    expect(await beginTurn(a.id, me, "x", "voice")).toEqual({ ok: false, error: "not_found" });
    await saveAssistantSetting({ turnsPerDay: 150 }, me);
  });

  it("end charges the live session with outcome assistant; cleanup drops rows older than 90 days", async () => {
    const who = await member("end");
    const [live] = await db.insert(liveSession).values({ memberId: who, reservedSeconds: 600, transport: "relay", language: "pl", purpose: "assistant", startedAt: new Date(Date.now() - 60_000) }).returning({ id: liveSession.id });
    const [row] = await db.insert(assistantConversation).values({ memberId: who, mode: "voice", liveSessionId: live.id }).returning({ id: assistantConversation.id });
    openConversation({ id: row.id, memberId: who, memberName: "x", locale: "pl", mode: "voice", liveSessionId: live.id, page: null, turnsLeft: 1 });
    expect(await endConversation(row.id, other, "tap")).toBe(false);
    expect(await endConversation(row.id, who, "silence")).toBe(true);
    expect(await endConversation(row.id, who, "tap")).toBe(false);
    const [ended] = await db.select().from(liveSession).where(eq(liveSession.id, live.id));
    expect(ended.outcome).toBe("assistant");
    expect(ended.chargedSeconds).toBeGreaterThanOrEqual(60);
    const [conv] = await db.select().from(assistantConversation).where(eq(assistantConversation.id, row.id));
    expect(conv.endReason).toBe("silence");
    const [old] = await db.insert(assistantConversation).values({ memberId: who, mode: "typed", startedAt: new Date(Date.now() - 91 * 86_400_000) }).returning({ id: assistantConversation.id });
    expect(await cleanupConversations()).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(assistantConversation).where(eq(assistantConversation.id, old.id))).toEqual([]);
  });
});

describe("read tools (FR-015, FR-028)", () => {
  it("search_records finds inflected names and gives refs, never ids", async () => {
    const person = await createPerson(me, { firstName: "Ignacy", lastName: `Nowak${t}`, email: null, phone: null, title: "Prezes", companyId: null });
    if (!person.ok) throw new Error("person");
    const c = ctx();
    const result = await run(c, "search_records", { text: `Nowak${t}owi`, types: ["person"] });
    // Other Nowaks match the stem too; the closest name comes first.
    expect((result.data as { results: unknown[] }).results[0]).toEqual({ ref: "P1", type: "person", label: `Ignacy Nowak${t}`, facts: "Prezes" });
    expect(JSON.stringify(result.data)).not.toContain(person.id);
    expect(result.card).toMatchObject({ kind: "records" });
    expect((result.card as { items: { href: string }[] }).items[0].href).toBe(`/people/${person.id}`);
  });

  it("list_deals filters by stage and owner and totals per currency; record_details offers the pipeline's stages", async () => {
    const tag = `Wiel${t}`;
    const a = await newDeal({ title: `${tag} A`, amount: "1000", stageId: st.negotiation });
    await newDeal({ title: `${tag} B`, amount: "500", currency: "EUR", stageId: st.negotiation });
    const c = ctx();
    refOf(c.refs, "stage", st.negotiation, "Negocjacje");
    const mine = await run(c, "list_deals", { stage: "S1", owner: "me" });
    const data = mine.data as { count: number; totals: string[]; deals: { title: string }[] };
    expect(data.deals.map((d) => d.title)).toEqual(expect.arrayContaining([`${tag} A`, `${tag} B`]));
    expect(data.totals.some((x) => x.endsWith("EUR"))).toBe(true);
    expect(mine.card).toMatchObject({ kind: "deals" });
    expect(((await run(ctx(other), "list_deals", { owner: "me" })).data as { count: number }).count).toBe(0);
    const ref = refOf(c.refs, "deal", a, `${tag} A`);
    const details = await run(c, "record_details", { ref });
    const stages = (details.data as { stagesOfPipeline: { ref: string; name: string }[] }).stagesOfPipeline;
    expect(stages.map((s) => s.name)).toEqual(expect.arrayContaining(["Lead", "Negocjacje", "Przegrana"]));
    expect(stages.every((s) => /^S\d+$/.test(s.ref))).toBe(true);
  });

  it("list_tasks windows follow the Warsaw day; last_contact ignores analyses", async () => {
    const who = await member("tasks");
    const late = await createTask(who, taskInput.parse({ title: `Dziś ${t}`, dueDate: "2026-12-19", dueTime: "", assigneeId: who, personId: "", companyId: "", dealId: "" }));
    const tomorrow = await createTask(who, taskInput.parse({ title: `Jutro ${t}`, dueDate: "2026-12-20", dueTime: "", assigneeId: who, personId: "", companyId: "", dealId: "" }));
    if (!late.ok || !tomorrow.ok) throw new Error("tasks");
    // 23:30 Warsaw on the 19th is still "today" for the 19th.
    const evening = new Date("2026-12-19T22:30:00Z");
    expect(((await run(ctx(who, evening), "list_tasks", { window: "today" })).data as { count: number }).count).toBe(1);
    expect(((await run(ctx(who, new Date("2026-12-19T23:30:00Z")), "list_tasks", { window: "today" })).data as { tasks: { title: string }[] }).tasks[0].title).toBe(`Jutro ${t}`);
    const person = await createPerson(me, { firstName: "Kontakt", lastName: t, email: null, phone: null, title: null, companyId: null });
    if (!person.ok) throw new Error("person");
    await db.insert(note).values({ personId: person.id, authorId: me, body: "Rozmowa o ofercie.", kind: "note", createdAt: new Date("2026-12-10T10:00:00Z") });
    await db.insert(note).values({ personId: person.id, authorId: me, kind: "analysis", createdAt: new Date("2026-12-18T10:00:00Z") });
    const c = ctx();
    const ref = refOf(c.refs, "person", person.id, `Kontakt ${t}`);
    expect((await run(c, "last_contact", { ref })).data).toMatchObject({ lastContact: { date: "2026-12-10", kind: "note", text: "Rozmowa o ofercie." } });
  });

  it("morning_brief: today, overdue, closing this week, quiet deals and waiting voice notes", async () => {
    const who = await member("brief");
    for (const [title, due] of [
      [`Dziś ${t}`, "2026-12-19"],
      [`Zaległe ${t}`, "2026-12-15"],
    ]) {
      const r = await createTask(who, taskInput.parse({ title, dueDate: due, dueTime: "", assigneeId: who, personId: "", companyId: "", dealId: "" }));
      if (!r.ok) throw new Error("task");
    }
    const closing = await createDeal(who, dealInput.parse({ title: `Zamykana ${t}`, amount: "100", currency: "PLN", pipelineId: st.id, stageId: st.proposal, ownerId: who, companyId: "", personId: "", expectedClose: "2026-12-18", lostReason: "" }));
    if (!closing.ok) throw new Error("deal");
    await db.insert(note).values({ dealId: closing.id, authorId: who, body: "Stara rozmowa.", createdAt: new Date("2026-11-01T10:00:00Z") });
    const result = await run(ctx(who), "morning_brief", {});
    expect(result.data).toMatchObject({ tasksToday: { count: 1 }, tasksOverdue: { count: 1 }, dealsClosingThisWeek: { count: 1 }, dealsWithoutContact14Days: [{ title: `Zamykana ${t}`, lastContact: "2026-11-01" }] });
    expect(result.card).toMatchObject({ kind: "brief", sections: [{ key: "tasksToday", count: 1 }, { key: "tasksOverdue" }, { key: "dealsClosing" }, { key: "dealsQuiet" }] });
  });
});

describe("navigation tools (FR-016)", () => {
  it("open_list builds the stage and owner filter, switches visible views and active pipelines only", async () => {
    const c = ctx();
    const list = await run(c, "open_list", { list: "deals", stage: "Negocjacje", owner: "me" });
    expect(list.href).toMatch(/^\/deals\?f=[\w-]+&layout=list$/);
    const f = new URLSearchParams(list.href!.split("?")[1]).get("f")!;
    const filters = JSON.parse(Buffer.from(f, "base64url").toString("utf8"));
    expect(filters).toContainEqual({ field: "ownerId", op: "any_of", value: ["me"] });
    expect(filters.find((x: { field: string }) => x.field === "stageId").value).toContain(st.negotiation);

    const view = await createView(me, { entity: "deal", name: `Gorące ${t}`, shared: false, config: { columns: [], filters: [], sort: [] } });
    const hidden = await createView(other, { entity: "deal", name: `Ukryty ${t}`, shared: false, config: { columns: [], filters: [], sort: [] } });
    if (!view.ok || !hidden.ok) throw new Error("views");
    expect((await run(c, "open_list", { list: "deals", view: `gorące ${t}` })).href).toBe(`/deals?view=${view.id}`);
    const unknown = await run(c, "open_list", { list: "deals", view: `Ukryty ${t}` });
    expect(unknown.href).toBeUndefined();
    expect(unknown.card).toMatchObject({ kind: "choice", reason: "unknown_view" });
    expect(JSON.stringify(unknown.card)).not.toContain(hidden.id);

    const pipe = await createPipeline(me, `Partnerzy ${t}`, { open: "Rozmowa", won: "Umowa", lost: "Odpad" });
    const gone = await createPipeline(me, `Archiwum ${t}`, { open: "A", won: "B", lost: "C" });
    if (!pipe.ok || !gone.ok) throw new Error("pipelines");
    await archivePipeline(gone.id, null, me);
    expect((await run(c, "open_list", { list: "deals", pipeline: `partnerzy ${t}` })).href).toBe(`/deals?pipeline=${pipe.id}`);
    const archived = await run(c, "open_list", { list: "deals", pipeline: `Archiwum ${t}` });
    expect(archived.card).toMatchObject({ kind: "choice", reason: "unknown_pipeline" });
    expect(JSON.stringify(archived.card)).not.toContain(gone.id);
  });
});

describe("changes (FR-021, FR-022)", () => {
  it("move_deal: written with assistant history and tap, timeline read, then undone", async () => {
    const id = await newDeal({ title: `Ruch ${t}`, stageId: st.qualified });
    const state = await conversation();
    const ref = refOf(state.refs, "deal", id, `Ruch ${t}`);
    const stage = refOf(state.refs, "stage", st.negotiation, "Negocjacje");
    const { confirm } = await proposeAndTap(state, "propose_move_deal", { deal: ref, stage });
    const done = await confirm();
    if (!done.ok) throw new Error(done.error);
    expect((await db.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0].stageId).toBe(st.negotiation);
    const history = await voiceChangesFor(id);
    expect(history[0]).toMatchObject({ field: "stageId", before: st.qualified, after: st.negotiation, source: "assistant", confirmedVia: "tap" });
    expect((await db.select({ writes: assistantConversation.writes }).from(assistantConversation).where(eq(assistantConversation.id, state.id)))[0].writes).toBe(1);
    expect(await undoAssistantChange(done.undo, me)).toEqual({ ok: true });
    expect((await db.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0].stageId).toBe(st.qualified);
    expect(await voiceChangesFor(id)).toEqual([]);
    // Single use.
    expect(await undoAssistantChange(done.undo, me)).toEqual({ ok: false, error: "changed" });
  });

  it("a voice yes inside the heard window confirms with confirmed_via voice", async () => {
    const id = await newDeal({ title: `Głos ${t}` });
    const state = await conversation();
    const { pending } = await proposeAndTap(state, "propose_update_deal", { deal: refOf(state.refs, "deal", id, `Głos ${t}`), amount: "24000", expectedClose: "2027-01-31" });
    markHeard(state.id, me, pending.id);
    const done = await confirmPending(state.id, me, "voice", "tak", pending.id);
    expect(done.ok).toBe(true);
    expect(await voiceChangesFor(id)).toEqual(expect.arrayContaining([expect.objectContaining({ field: "amountMinor", before: null, after: 2_400_000, confirmedVia: "voice" }), expect.objectContaining({ field: "expectedClose", after: "2027-01-31" })]));
  });

  it("stale: a record changed after the read-back writes nothing", async () => {
    const id = await newDeal({ title: `Stary ${t}`, stageId: st.qualified });
    const state = await conversation();
    const { confirm } = await proposeAndTap(state, "propose_move_deal", { deal: refOf(state.refs, "deal", id, "x"), stage: refOf(state.refs, "stage", st.negotiation, "Negocjacje") });
    await moveDeal(id, st.proposal, other);
    expect(await confirm()).toEqual({ ok: false, error: "stale" });
    expect((await db.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0].stageId).toBe(st.proposal);
  });

  it("stale: an amount read out in another currency than the deal has now", async () => {
    const id = await newDeal({ title: `Waluta ${t}` });
    const state = await conversation();
    const { confirm } = await proposeAndTap(state, "propose_update_deal", { deal: refOf(state.refs, "deal", id, "x"), amount: "24000" });
    await db.update(deal).set({ currency: "EUR" }).where(eq(deal.id, id));
    expect(await confirm()).toEqual({ ok: false, error: "stale" });
  });

  it("a reschedule changes only the day and time: what somebody else edited meanwhile stays", async () => {
    const taskId = await newTask({ title: `Stary tytuł ${t}`, dueDate: "2026-12-20" });
    const state = await conversation();
    const { confirm } = await proposeAndTap(state, "propose_reschedule_task", { task: refOf(state.refs, "task", taskId, "x"), due: "2026-12-22" });
    await db.update(task).set({ title: `Nowy tytuł ${t}`, assigneeId: other }).where(eq(task.id, taskId));
    expect(await confirm()).toMatchObject({ ok: true });
    expect((await db.select({ title: task.title, assigneeId: task.assigneeId, dueDate: task.dueDate }).from(task).where(eq(task.id, taskId)))[0]).toEqual({ title: `Nowy tytuł ${t}`, assigneeId: other, dueDate: "2026-12-22" });
  });

  it("undo is refused after the record was edited", async () => {
    const taskId = await newTask({ title: `Przesuń ${t}`, dueDate: "2026-12-20" });
    const state = await conversation();
    const { confirm } = await proposeAndTap(state, "propose_reschedule_task", { task: refOf(state.refs, "task", taskId, "x"), due: "2026-12-22", dueTime: "09:30" });
    const done = await confirm();
    if (!done.ok) throw new Error(done.error);
    expect((await db.select({ due: task.dueDate, time: task.dueTime }).from(task).where(eq(task.id, taskId)))[0]).toEqual({ due: "2026-12-22", time: "09:30:00" });
    await updateTask(taskId, taskInput.parse({ title: "Zmienione", dueDate: "2026-12-22", dueTime: "09:30", assigneeId: me, personId: "", companyId: "", dealId: "" }));
    expect(await undoAssistantChange(done.undo, me)).toEqual({ ok: false, error: "changed" });
  });

  it("create_task, add_note and their undo; another member cannot use the token", async () => {
    const company = await createCompany(me, { name: `Notatka ${t}`, website: null, phone: null, city: null });
    const state = await conversation();
    const about = refOf(state.refs, "company", company, `Notatka ${t}`);
    const created = await (await proposeAndTap(state, "propose_create_task", { title: `Nowe ${t}`, due: "2026-12-23", about })).confirm();
    if (!created.ok) throw new Error(created.error);
    const [row] = await db.select().from(task).where(eq(task.title, `Nowe ${t}`));
    expect(row).toMatchObject({ assigneeId: me, companyId: company, dueDate: "2026-12-23" });
    expect(await undoAssistantChange(created.undo, other)).toEqual({ ok: false, error: "invalid" });
    expect(await undoAssistantChange(created.undo, me)).toEqual({ ok: true });
    expect(await db.select().from(task).where(eq(task.id, row.id))).toEqual([]);
    const noted = await (await proposeAndTap(state, "propose_add_note", { about, text: "Demo w piątek." })).confirm();
    if (!noted.ok) throw new Error(noted.error);
    const [n] = await db.select().from(note).where(and(eq(note.companyId, company), eq(note.body, "Demo w piątek.")));
    expect(n.authorId).toBe(me);
    expect(await undoAssistantChange(noted.undo, me)).toEqual({ ok: true });
    expect(await db.select().from(note).where(eq(note.id, n.id))).toEqual([]);
  });

  it("complete_tasks needs a tap for two tasks and rolls both back when one fails", async () => {
    const [a, b] = [await newTask({ title: `Oba A ${t}` }), await newTask({ title: `Oba B ${t}` })];
    const state = await conversation();
    const refs = [refOf(state.refs, "task", a, "A"), refOf(state.refs, "task", b, "B")];
    const first = await proposeAndTap(state, "propose_complete_tasks", { tasks: refs });
    expect(first.pending.requiresTap).toBe(true);
    markHeard(state.id, me, first.pending.id);
    expect(await confirmPending(state.id, me, "voice", "tak", first.pending.id)).toEqual({ ok: false, error: "tap_only" });
    // One of them is completed by someone else before the tap: nothing is written.
    await completeTask(b, other);
    expect(await first.confirm()).toEqual({ ok: false, error: "stale" });
    expect((await db.select({ doneAt: task.doneAt }).from(task).where(eq(task.id, a)))[0].doneAt).toBeNull();
    const c = await newTask({ title: `Oba C ${t}` });
    const second = await proposeAndTap(state, "propose_complete_tasks", { tasks: [refs[0], refOf(state.refs, "task", c, "C")] });
    const done = await second.confirm();
    if (!done.ok) throw new Error(done.error);
    expect((await db.select({ id: task.id, doneAt: task.doneAt }).from(task).where(inArray(task.id, [a, c]))).every((r) => r.doneAt)).toBe(true);
    expect(await undoAssistantChange(done.undo, me)).toEqual({ ok: true });
    expect((await db.select({ doneAt: task.doneAt }).from(task).where(inArray(task.id, [a, c]))).every((r) => !r.doneAt)).toBe(true);
  });
});

describe("lib writes in one outer transaction (T021)", () => {
  it("two of them roll back together", async () => {
    const id = await newDeal({ title: `Razem ${t}` });
    const taskId = await newTask({ title: `Razem ${t}` });
    await expect(
      db.transaction(async (tx) => {
        await moveDeal(id, st.proposal, me, { conn: tx });
        expect(await completeTask(taskId, me, tx)).toBe(true);
        expect(await addNote(me, { dealId: id }, "Razem.", tx)).toEqual(expect.any(String));
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await db.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0].stageId).toBe(st.lead);
    expect((await db.select({ doneAt: task.doneAt }).from(task).where(eq(task.id, taskId)))[0].doneAt).toBeNull();
  });
});
