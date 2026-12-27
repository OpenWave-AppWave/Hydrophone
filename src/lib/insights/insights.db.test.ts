import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appSetting, deal, note, person, task, voiceChange, voiceProposal } from "@/db/schema";
import { saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { createCompany } from "@/lib/companies";
import { dealInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal, deleteDeal, moveDeal } from "@/lib/deals";
import { analyse, requestAnalysis } from "@/lib/insights/run";
import { type Answer, type Insight, unknownSignals } from "@/lib/insights/schema";
import { dueAnalyses, forgetSources, gatherSources } from "@/lib/insights/sources";
import { runQuestion } from "@/lib/live/queries";
import { deleteNote, listNotes } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import type { Subject } from "@/lib/queue";
import { reopenTask } from "@/lib/tasks";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";

const NAMES = ["openrouter", "elevenlabs", "ai_functions"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
let actor = "";
let companyId = "";
let contactId = "";
let st: Sales;
const t = randomBytes(3).toString("hex");
const deals: string[] = [];

const reply = (content: unknown, cost = 0.002) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost } }), { status: 200, headers: { "Content-Type": "application/json" } });
const unknown = unknownSignals() as unknown as Answer["signals"];
const answer = (over: Partial<Answer> = {}): Answer => ({ summary: [], signals: unknown, risks: [], nextSteps: [], ...over });

async function newDeal(title: string, { stageId = st.lead, withLinks = true } = {}) {
  const d = await createDeal(
    actor,
    dealInput.parse({ title: `${title} ${t}`, amount: "50000", currency: "PLN", pipelineId: st.id, stageId, ownerId: "", companyId: withLinks ? companyId : "", personId: withLinks ? contactId : "", expectedClose: "", lostReason: "" }),
  );
  if (!d.ok) throw new Error(d.error);
  deals.push(d.id);
  return d.id;
}
async function addNote(body: string, parent: { dealId?: string; personId?: string; companyId?: string }, at?: Date) {
  const [row] = await db
    .insert(note)
    .values({ body, authorId: actor, ...parent, ...(at && { createdAt: at }) })
    .returning({ id: note.id });
  return row.id;
}
const analysisOf = async (dealId: string) => (await db.select().from(note).where(and(eq(note.kind, "analysis"), eq(note.dealId, dealId))))[0];
const proposalsOf = (noteId: string) => db.select().from(voiceProposal).where(eq(voiceProposal.noteId, noteId)).orderBy(voiceProposal.position);

beforeAll(async () => {
  const member = await createMember(`insights.${t}@db-test.example`, "Analyst", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ data: { limit: null, usage: 0 } }), { status: 200 }));
  expect(await saveKey("openrouter", "sk-or-db-test-0000", await signedIn(actor))).toEqual({ ok: true });
  vi.restoreAllMocks();
  st = await sales();
  companyId = await createCompany(actor, { name: `Acme ${t}`, website: null, phone: null, city: null });
  const p = await createPerson(actor, { firstName: "Jan", lastName: `Zieliński ${t}`, email: `jan.${t}@acme.example`, phone: "+48 600 100 200", title: "CFO", companyId });
  if (!p.ok) throw new Error(p.error);
  contactId = p.id;
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  for (const id of deals) await deleteDeal(id);
  await db.delete(note).where(eq(note.authorId, actor));
  await db.delete(person).where(eq(person.createdById, actor));
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await db.$client.end();
});

describe("analysis notes (schema)", () => {
  it("are on exactly one deal or person, one per record; insight only on analyses", async () => {
    const dealId = await newDeal("Checks");
    await expect(db.insert(note).values({ kind: "analysis", companyId })).rejects.toThrow();
    await expect(db.insert(note).values({ kind: "analysis", dealId, personId: contactId })).rejects.toThrow();
    await expect(db.insert(note).values({ body: "x", dealId, insight: {} as Insight })).rejects.toThrow();
    await expect(db.insert(note).values({ body: "x", dealId, noticeVersion: 1 })).rejects.toThrow();
    await db.insert(note).values({ kind: "analysis", dealId });
    await expect(db.insert(note).values({ kind: "analysis", dealId })).rejects.toThrow();
    // Concurrent requests: still one.
    const other = await newDeal("Concurrent");
    await Promise.all([requestAnalysis({ type: "deal", id: other }, actor), requestAnalysis({ type: "deal", id: other }, actor)]);
    expect(await db.$count(note, and(eq(note.kind, "analysis"), eq(note.dealId, other)))).toBe(1);
    expect(await requestAnalysis({ type: "deal", id: randomUUID() }, actor)).toBe("gone");
  });

  it("refuses a second paid run while the first waits or runs, by its job and not by time alone", async () => {
    const subject: Subject = { type: "deal", id: await newDeal("Twice") };
    // Two presses at once on a record without an analysis, then on one that has it: one run each time.
    const twice = async () => (await Promise.all([requestAnalysis(subject, actor, false), requestAnalysis(subject, actor, false)])).sort();
    expect(await twice()).toEqual(["requested", "running"]);
    const mine = and(eq(note.kind, "analysis"), eq(note.dealId, subject.id));
    await db.update(note).set({ extractionStatus: "none" }).where(mine);
    expect(await twice()).toEqual(["requested", "running"]);
    // The longest run with its retry takes 10.5 minutes; the sweep's own limit is 10.
    const ago = (minutes: number) => db.update(note).set({ extractionStatus: "pending", recordedAt: new Date(Date.now() - minutes * 60_000) }).where(mine);
    await ago(10);
    expect(await requestAnalysis(subject, actor, false)).toBe("running");
    // Waiting for hours behind a stopped worker: still the same job.
    await ago(600);
    expect(await requestAnalysis(subject, actor, true)).toBe("running");
    // The job is gone: a member can ask again.
    expect(await requestAnalysis(subject, actor, false)).toBe("requested");
    // New speaker labels always count: they change what the analysis reads.
    expect(await requestAnalysis(subject, actor)).toBe("requested");
  });

  it("never show on a timeline nor count as a contact in live answers", async () => {
    const dealId = await newDeal("Hidden");
    await requestAnalysis({ type: "deal", id: dealId }, actor);
    expect(await listNotes({ dealId })).toEqual([]);
    expect((await runQuestion({ name: "last_contact", about: [{ type: "deal", id: dealId, label: "x" }] }, actor)).values.date).toBe("none");
    // Analyses are not deleted like typed notes.
    expect(await deleteNote((await analysisOf(dealId)).id)).toBeNull();
  });
});

describe("gatherSources (FR-002)", () => {
  it("reads a deal's notes and its contact's and company's from the deal's day on, oldest first, without emails or phones", async () => {
    await addNote(`Stara notatka firmy ${t}`, { companyId }, new Date(Date.now() - 3 * 86_400_000));
    const dealId = await newDeal("Scope");
    const own = await addNote("Budżet zatwierdzony: 50 tys.", { dealId }, new Date(Date.now() - 60_000));
    const onPerson = await addNote("Decyzję podejmuje zarząd w marcu.", { personId: contactId });
    await db.insert(note).values({ kind: "voice", dealId, authorId: actor, transcriptStatus: "pending" });
    await requestAnalysis({ type: "deal", id: dealId }, actor);
    await db.insert(task).values({ title: "Wyślij ofertę", dealId, dueDate: "2027-01-10", createdById: actor });
    const g = (await gatherSources({ type: "deal", id: dealId }))!;
    expect(g.sources.filter((s) => s.id === own || s.id === onPerson).map((s) => s.id)).toEqual([own, onPerson]);
    expect(g.sources.map((s) => s.text)).not.toContain(`Stara notatka firmy ${t}`);
    expect(g.sources.every((s) => s.type === "typed")).toBe(true);
    expect(g.facts).toMatchObject({ kind: "deal", title: `Scope ${t}`, pipeline: "Sprzedaż", stage: "Lead", amountMinor: 5_000_000, contact: { name: `Jan Zieliński ${t}`, title: "CFO" }, company: `Acme ${t}` });
    expect(JSON.stringify(g)).not.toMatch(/acme\.example|600 100 200/);
    expect(g.tasks).toEqual([{ title: "Wyślij ofertę", dueDate: "2027-01-10" }]);
    expect(await gatherSources({ type: "deal", id: randomUUID() })).toBeNull();
  });

  it("loads only the newest notes the budget holds and counts the rest", async () => {
    const dealId = await newDeal("Budget", { withLinks: false });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await addNote(`${i}${"x".repeat(80_000)}`, { dealId }, new Date(Date.now() - (5 - i) * 60_000)));
    const g = (await gatherSources({ type: "deal", id: dealId }))!;
    expect([g.sources.map((s) => s.id), g.omitted]).toEqual([ids.slice(3), 3]);
    expect((await gatherSources({ type: "deal", id: await newDeal("Empty", { withLinks: false }) }))!).toMatchObject({ sources: [], omitted: 0 });
  });

  it("reads a person's notes and the notes of deals where they are the contact (US6)", async () => {
    const dealId = await newDeal("Person scope");
    const onDeal = await addNote(`Notatka szansy ${t}`, { dealId });
    const onPerson = await addNote(`Notatka osoby ${t}`, { personId: contactId });
    const ids = (await gatherSources({ type: "person", id: contactId }))!.sources.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([onDeal, onPerson]));
  });
});

describe("analyse (FR-001…FR-005)", () => {
  it("stores only cited statements and next steps as task proposals; nothing else changes (SC-003)", async () => {
    const dealId = await newDeal("Brief", { withLinks: false });
    const n1 = await addNote("Budżet zatwierdzony: 50 tys.", { dealId }, new Date(Date.now() - 120_000));
    await addNote("Decyzję podejmuje zarząd w marcu.", { dealId }, new Date(Date.now() - 60_000));
    const [before] = await db.select({ updatedAt: deal.updatedAt }).from(deal).where(eq(deal.id, dealId));
    const tasks = await db.$count(task);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      reply(
        answer({
          summary: [
            { text: "Budżet jest zatwierdzony.", cites: ["N1"] },
            { text: "Klient zna nas od lat.", cites: ["N99"] },
          ],
          signals: { ...unknown, budget: { status: "known", text: "50 tys.", cites: ["N1"] }, timeline: { status: "known", text: "Marzec", cites: ["N2"] } },
          nextSteps: [{ title: "Wyślij ofertę", why: "Budżet jest.", dueDate: "2020-01-01", cites: ["N1", "N2"] }],
        }),
      ),
    );
    expect(await requestAnalysis({ type: "deal", id: dealId }, actor)).toBe("requested");
    expect(await analyse({ type: "deal", id: dealId })).toEqual({ outcome: "proposed", cost: 0.002 });
    const prompt = JSON.parse(String(fetch.mock.calls[0][1]?.body)).messages[1].content as string;
    expect(prompt).toContain('<note n="N1"');
    expect(prompt).not.toContain(n1);
    const row = await analysisOf(dealId);
    expect(row).toMatchObject({ extractionStatus: "proposed", authorId: actor, body: null });
    const insight = row.insight!;
    expect(insight.summary).toEqual([{ text: "Budżet jest zatwierdzony.", cites: [{ note: n1 }] }]);
    expect(insight.signals.budget.status).toBe("known");
    expect(insight.signals.champion).toEqual({ status: "unknown", text: null, cites: [] });
    expect([insight.dropped, insight.omitted, insight.sources[0], insight.trigger]).toEqual([1, 0, n1, "manual"]);
    const [proposal] = await proposalsOf(row.id);
    expect(proposal).toMatchObject({ kind: "create_task", status: "proposed", id: insight.nextSteps[0].proposal });
    // A due date in the past becomes empty.
    expect(proposal.payload).toMatchObject({ values: { title: "Wyślij ofertę", dueDate: "", dueTime: "", link: `deal:${dealId}` }, why: "Budżet jest.", cites: [{ note: n1 }, { note: insight.sources[1] }] });
    expect(await db.$count(task)).toBe(tasks);
    expect((await db.select({ updatedAt: deal.updatedAt }).from(deal).where(eq(deal.id, dealId)))[0]).toEqual(before);
  });

  it("a failure keeps the previous output; a passing failure is retried once by the queue", async () => {
    const dealId = await newDeal("Failure", { withLinks: false });
    const n1 = await addNote("Konkurencja: firma X.", { dealId });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: "Jest konkurencja.", cites: ["N1"] }] })));
    await analyse({ type: "deal", id: dealId });
    const first = (await analysisOf(dealId)).insight;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 503 }));
    await expect(analyse({ type: "deal", id: dealId }, { canRetry: true })).rejects.toThrow("http_503");
    expect(await analyse({ type: "deal", id: dealId }, { canRetry: false })).toMatchObject({ outcome: "failed" });
    expect(await analysisOf(dealId)).toMatchObject({ extractionStatus: "failed", extractionError: "http_503", insight: first });
    expect(first?.summary[0].cites).toEqual([{ note: n1 }]);
  });

  it("stores nothing for a deal deleted or a cited note deleted during the run", async () => {
    const gone = await newDeal("Gone", { withLinks: false });
    await addNote("Notatka.", { dealId: gone });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      await deleteDeal(gone);
      return reply(answer({ summary: [{ text: "x", cites: ["N1"] }] }));
    });
    expect((await analyse({ type: "deal", id: gone })).outcome).toBe("skipped");
    expect(await analysisOf(gone)).toBeUndefined();

    const dealId = await newDeal("Stale", { withLinks: false });
    const cited = await addNote("Cytowana.", { dealId });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: "x", cites: ["N1"] }] })));
    await analyse({ type: "deal", id: dealId });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      // A member deletes the note while the model answers: the run read it, so its output must not be stored.
      await deleteNote(cited);
      return reply(answer({ summary: [{ text: "y", cites: ["N1"] }] }));
    });
    // Read again at once, without the note.
    expect((await analyse({ type: "deal", id: dealId })).outcome).toBe("none");
    expect((await analysisOf(dealId)).insight).toMatchObject({ summary: [], sources: [] });

    // Also when no stored analysis named the note yet.
    const first = await newDeal("First", { withLinks: false });
    const read = await addNote("Czytana.", { dealId: first });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      await deleteNote(read);
      return reply(answer({ summary: [{ text: "z", cites: ["N1"] }] }));
    });
    expect((await analyse({ type: "deal", id: first })).outcome).toBe("none");
    expect((await analysisOf(first)).insight).toMatchObject({ summary: [], sources: [] });
  });

  it("a deleted contact takes along the analysis that was given their name, also during a run", async () => {
    const contact = async () => {
      const p = await createPerson(actor, { firstName: "Halina", lastName: `Usunięta${t}`, email: null, phone: null, title: "Prezeska", companyId: null });
      if (!p.ok) throw new Error(p.error);
      return p.id;
    };
    const dealId = await newDeal("Named", { withLinks: false });
    const person1 = await contact();
    await db.update(deal).set({ personId: person1 }).where(eq(deal.id, dealId));
    await addNote("Decyduje zarząd.", { dealId });
    const says = () => reply(answer({ summary: [{ text: "Decyduje Halina.", cites: ["N1"] }] }));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(says());
    await analyse({ type: "deal", id: dealId });
    expect((await analysisOf(dealId)).insight?.named).toEqual([person1]);
    const purged: Subject[] = [];
    expect(await deletePerson(person1, purged)).toBe(true);
    expect(purged).toEqual([{ type: "deal", id: dealId }]);
    expect((await analysisOf(dealId)).insight).toBeNull();

    const person2 = await contact();
    await db.update(deal).set({ personId: person2 }).where(eq(deal.id, dealId));
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => (await deletePerson(person2), says()))
      .mockResolvedValueOnce(reply(answer({ summary: [{ text: "Decyduje zarząd.", cites: ["N1"] }] })));
    await analyse({ type: "deal", id: dealId });
    expect((await analysisOf(dealId)).insight).toMatchObject({ summary: [{ text: "Decyduje zarząd." }], named: [] });
  });

  it("stores an answer with characters Postgres refuses", async () => {
    const dealId = await newDeal("Nul", { withLinks: false });
    await addNote("Notatka.", { dealId });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: `a\0b ${"😀".repeat(400)}`, cites: ["N1"] }] })));
    expect((await analyse({ type: "deal", id: dealId })).outcome).toBe("none");
    expect((await analysisOf(dealId)).insight?.summary[0].text.startsWith("ab 😀")).toBe(true);
  });
});

describe("forgetSources (FR-008)", () => {
  it("clears what cited the note and all its proposals, keeps other analyses", async () => {
    const dealId = await newDeal("Purge", { withLinks: false });
    const other = await newDeal("Untouched", { withLinks: false });
    const cited = await addNote("Do usunięcia.", { dealId });
    await addNote("Inna.", { dealId: other });
    const steps = { nextSteps: [{ title: "Zadzwoń", why: "x", dueDate: null, cites: ["N1"] }], summary: [{ text: "s", cites: ["N1"] }] };
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer(steps))).mockResolvedValueOnce(reply(answer(steps)));
    await analyse({ type: "deal", id: dealId });
    await analyse({ type: "deal", id: other });
    const row = await analysisOf(dealId);
    await db.insert(voiceProposal).values({ noteId: row.id, position: 9, kind: "create_task", payload: { values: { title: "Zrobione" } }, status: "applied" });
    const subjects = await db.transaction((tx) => forgetSources(tx, [cited]));
    expect(subjects).toEqual([{ type: "deal", id: dealId }]);
    expect(await analysisOf(dealId)).toMatchObject({ insight: null, extractionStatus: "pending", extractionVersion: row.extractionVersion + 1 });
    expect(await proposalsOf(row.id)).toEqual([]);
    expect((await analysisOf(other)).insight).not.toBeNull();
    expect(await proposalsOf((await analysisOf(other)).id)).toHaveLength(1);
  });

  it("deleting a person clears the deal analyses that cited their notes; reopening a task clears its done entry", async () => {
    const p = await createPerson(actor, { firstName: "Ola", lastName: `Usunięta ${t}`, email: null, phone: null, title: null, companyId: null });
    if (!p.ok) throw new Error(p.error);
    const d = await createDeal(actor, dealInput.parse({ title: `Ola ${t}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: "", companyId: "", personId: p.id, expectedClose: "", lostReason: "" }));
    if (!d.ok) throw new Error(d.error);
    deals.push(d.id);
    await addNote("Ola: budżet 30 tys.", { personId: p.id });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: "Budżet 30 tys.", cites: ["N1"] }] })));
    await analyse({ type: "deal", id: d.id });
    expect((await analysisOf(d.id)).insight?.summary).toHaveLength(1);
    const purged: Subject[] = [];
    expect(await deletePerson(p.id, purged)).toBe(true);
    expect(purged).toEqual([{ type: "deal", id: d.id }]);
    expect(await analysisOf(d.id)).toMatchObject({ insight: null, extractionStatus: "pending" });

    const [done] = await db.insert(task).values({ title: `Zrobione ${t}`, dealId: d.id, createdById: actor, doneAt: new Date() }).returning({ id: task.id });
    const doneNote = await addNote(`Zrobione ${t}`, { dealId: d.id });
    await db.update(note).set({ kind: "task_done", taskId: done.id }).where(eq(note.id, doneNote));
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: "Zrobione.", cites: ["N1"] }] })));
    await analyse({ type: "deal", id: d.id });
    const reopened: Subject[] = [];
    expect(await reopenTask(done.id, reopened)).toBe(true);
    expect(reopened).toEqual([{ type: "deal", id: d.id }]);
  });
});

describe("dueAnalyses (FR-006)", () => {
  // A moment far from any other test's or e2e run's notes, so only this file's deals fall in the 7-day window.
  const now = new Date(Date.UTC(2031, 0, 15, 12));
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it("picks open deals quiet for 3 minutes with notes their analysis has not read; never closed ones", async () => {
    const quiet = await newDeal("Quiet");
    const busy = await newDeal("Busy");
    const won = await newDeal("Won", { stageId: st.won, withLinks: false });
    const covered = await newDeal("Covered", { withLinks: false });
    const old = await newDeal("Old", { withLinks: false });
    await addNote("a", { dealId: quiet }, ago(4 * 60_000));
    await addNote("b", { dealId: busy }, ago(5 * 60_000));
    await addNote("c", { dealId: busy }, ago(60_000));
    await addNote("d", { dealId: won }, ago(10 * 60_000));
    const read = await addNote("e", { dealId: covered }, ago(10 * 60_000));
    await addNote("f", { dealId: old }, ago(8 * 86_400_000));
    await db.insert(note).values({
      kind: "analysis",
      dealId: covered,
      extractionStatus: "none",
      recordedAt: ago(5 * 60_000),
      insight: { summary: [], signals: unknownSignals(), risks: [], nextSteps: [], sources: [read], omitted: 0, dropped: 0, trigger: "auto", model: "m", at: ago(5 * 60_000).toISOString() },
    });
    const due = await dueAnalyses(now);
    expect(due).toContain(quiet);
    for (const id of [busy, won, covered, old]) expect(due).not.toContain(id);
    // A new note on the covered deal makes it due again.
    await addNote("g", { dealId: covered }, ago(4 * 60_000));
    expect(await dueAnalyses(now)).toContain(covered);
    // 017 (SR-016): one written with an API key does not, nor on a deal without an analysis.
    const outside = await newDeal("Outside", { withLinks: false });
    await db.insert(note).values({ body: "h", dealId: outside, createdAt: ago(4 * 60_000), originKind: "api_key", originId: randomUUID(), originName: "ERP" });
    expect(await dueAnalyses(now)).not.toContain(outside);
    await addNote("i", { dealId: outside }, ago(5 * 60_000));
    expect(await dueAnalyses(now)).toContain(outside);
    // Nor by reopening it, for notes older than that; an ordinary move changes nothing.
    const change = { recordType: "deal" as const, source: "api" as const, originKind: "api_key" as const, originId: randomUUID(), originName: "ERP", createdAt: ago(4.5 * 60_000) };
    await db.insert(voiceChange).values({ ...change, recordId: outside, field: "stageId", before: st.lead, after: st.proposal });
    expect(await dueAnalyses(now)).toContain(outside);
    await db.insert(voiceChange).values({ ...change, recordId: outside, field: "closedAt", before: "2031-01-01", after: null });
    expect(await dueAnalyses(now)).not.toContain(outside);
    await addNote("j", { dealId: outside }, ago(4 * 60_000));
    expect(await dueAnalyses(now)).toContain(outside);
    // A deal a key made for a company: a member's note on the company does not reach it, one on the deal does.
    const made = await newDeal("Made by a key");
    await addNote("k", { companyId }, ago(4 * 60_000));
    expect(await dueAnalyses(now)).toContain(made);
    await db.insert(voiceChange).values({ ...change, recordId: made, field: null });
    expect(await dueAnalyses(now)).not.toContain(made);
    await addNote("l", { dealId: made }, ago(4 * 60_000));
    expect(await dueAnalyses(now)).toContain(made);
    // Closed later: not any more.
    await moveDeal(quiet, st.won, actor);
    expect(await dueAnalyses(now)).not.toContain(quiet);
  });

  it("re-queues a lost pending run, waits after a failure until a newer note, and does nothing without a language model", async () => {
    const lost = await newDeal("Lost", { withLinks: false });
    const failed = await newDeal("Failed", { withLinks: false });
    await addNote("h", { dealId: lost }, ago(20 * 60_000));
    await addNote("i", { dealId: failed }, ago(20 * 60_000));
    await db.insert(note).values([
      { kind: "analysis", dealId: lost, extractionStatus: "pending", recordedAt: ago(11 * 60_000) },
      { kind: "analysis", dealId: failed, extractionStatus: "failed", extractionError: "timeout", recordedAt: ago(10 * 60_000) },
    ]);
    let due = await dueAnalyses(now);
    expect(due).toContain(lost);
    expect(due).not.toContain(failed);
    await addNote("j", { dealId: failed }, ago(5 * 60_000));
    due = await dueAnalyses(now);
    expect(due).toContain(failed);
    expect(due.length).toBeLessThanOrEqual(20);
    const key = await db.select().from(appSetting).where(eq(appSetting.name, "openrouter"));
    await db.delete(appSetting).where(eq(appSetting.name, "openrouter"));
    expect(await dueAnalyses(now)).toEqual([]);
    await db.insert(appSetting).values(key);
  });

  it("starts at most 20 deals per check", async () => {
    const many = await Promise.all(Array.from({ length: 21 }, (_, i) => newDeal(`Many ${i}`, { withLinks: false })));
    await db.insert(note).values(many.map((dealId) => ({ body: "k", dealId, authorId: actor, createdAt: ago(30 * 60_000) })));
    expect(await dueAnalyses(now)).toHaveLength(20);
  });
});

describe("person analyses (US6)", () => {
  it("cite their deals' notes and link next steps to the person", async () => {
    const p = await createPerson(actor, { firstName: "Anna", lastName: `Brief ${t}`, email: null, phone: null, title: null, companyId: null });
    if (!p.ok) throw new Error(p.error);
    const d = await createDeal(actor, dealInput.parse({ title: `Annas ${t}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: "", companyId: "", personId: p.id, expectedClose: "", lostReason: "" }));
    if (!d.ok) throw new Error(d.error);
    deals.push(d.id);
    const onDeal = await addNote("Anna chce demo w piątek.", { dealId: d.id });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(answer({ summary: [{ text: "Chce demo.", cites: ["N1"] }], nextSteps: [{ title: "Umów demo", why: "Prosi.", dueDate: null, cites: ["N1"] }] })));
    expect((await analyse({ type: "person", id: p.id })).outcome).toBe("proposed");
    const [row] = await db.select().from(note).where(and(eq(note.kind, "analysis"), eq(note.personId, p.id)));
    expect(row.insight?.summary[0].cites).toEqual([{ note: onDeal }]);
    expect((await proposalsOf(row.id))[0].payload).toMatchObject({ values: { link: `person:${p.id}` } });
    await db.delete(person).where(eq(person.id, p.id));
    // The person's analysis goes with them.
    expect(await db.$count(note, sql`${note.id} = ${row.id}`)).toBe(0);
  });
});
