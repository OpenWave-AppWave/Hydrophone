import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appSetting, company, customField, deal, dealStageChange, note, person, task, voiceChange, voiceProposal } from "@/db/schema";
import { saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { createCompany } from "@/lib/companies";
import { dealInput } from "@/lib/crm-input";
import { aiFields, archiveField, createField, currentCustom, type FieldInput, saveCustom } from "@/lib/custom-fields";
import { createDeal, moveDeal } from "@/lib/deals";
import { db } from "@/lib/db";
import { type ConfirmItem, confirmProposals, dismissProposals, rerunExtraction, undoConfirm } from "@/lib/extraction/apply";
import { buildContext, MAX_RECORDS } from "@/lib/extraction/context";
import { extractVoiceNote } from "@/lib/extraction/run";
import type { Answer, Candidates, Payload } from "@/lib/extraction/schema";
import { createPerson, deletePerson } from "@/lib/people";
import { activePipelines, addStage, archivePipeline, createPipeline, deleteStage } from "@/lib/pipelines";
import { createMember } from "@/lib/team";
import { randomNip } from "@/test/nip";
import { type Sales, sales } from "@/test/sales";

const NAMES = ["openrouter", "elevenlabs", "ai_functions"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
let actor = "";
const t = randomBytes(3).toString("hex");
// Unique words, so records other tests or e2e runs left behind never match.
const ACME = `Zacme${t}`;
const NOWAK = `Qnowak${t}`;
let acmeId = "";
let nowakId = "";
let dealId = "";
let st: Sales;
const notes: string[] = [];
// The alias extraction gives a stage: S1… over the active stages in board order.
const stageAlias = async (id: string) => `S${(await activePipelines()).flatMap((p) => p.stages).findIndex((s) => s.id === id) + 1}`;
const stageOf = async (id: string) => (await db.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0].stageId;

const reply = (content: unknown, cost = 0.0042) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { cost } }), { status: 200, headers: { "Content-Type": "application/json" } });
async function voiceNote(body: string, parent: { companyId?: string; personId?: string; dealId?: string } = {}) {
  const [row] = await db
    .insert(note)
    .values({ kind: "voice", body, authorId: actor, transcriptStatus: "done", extractionStatus: "pending", ...parent })
    .returning({ id: note.id });
  notes.push(row.id);
  return row.id;
}
const noteRow = async (id: string) => (await db.select().from(note).where(eq(note.id, id)))[0];
const proposals = (id: string) => db.select().from(voiceProposal).where(eq(voiceProposal.noteId, id)).orderBy(voiceProposal.position);
const include = (rows: { id: string }[], edits: Record<string, Partial<ConfirmItem>> = {}): ConfirmItem[] => rows.map((r) => ({ id: r.id, include: true, values: {}, choices: {}, ...edits[r.id] }));

async function extract(transcript: string, answer: Answer["proposals"], parent?: { companyId?: string; personId?: string; dealId?: string }) {
  const id = await voiceNote(transcript, parent);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply({ proposals: answer }));
  expect((await extractVoiceNote(id)).outcome).toBe("proposed");
  return id;
}

beforeAll(async () => {
  const member = await createMember(`extract.${t}@db-test.example`, "Confirmer", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ data: { limit: null, usage: 0 } }), { status: 200 }));
  expect(await saveKey("openrouter", "sk-or-db-test-0000", await signedIn(actor))).toEqual({ ok: true });
  vi.restoreAllMocks();
  acmeId = await createCompany(actor, { name: ACME, website: null, phone: null, city: null });
  const p = await createPerson(actor, { firstName: "Łukasz", lastName: NOWAK, email: `lukasz.${t}@acme.example`, phone: "+48 600 700 800", title: null, companyId: acmeId });
  if (!p.ok) throw new Error(p.error);
  nowakId = p.id;
  st = await sales();
  const d = await createDeal(
    actor,
    dealInput.parse({ title: `Wdrożenie ${t}`, amount: "10000", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: "", companyId: acmeId, personId: "", expectedClose: "", lostReason: "" }),
  );
  if (!d.ok) throw new Error(d.error);
  dealId = d.id;
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(note).where(inArray(note.id, notes));
  await db.delete(task).where(eq(task.createdById, actor));
  await db.delete(deal).where(eq(deal.createdById, actor));
  await db.delete(person).where(eq(person.createdById, actor));
  await db.delete(company).where(eq(company.createdById, actor));
  await db.delete(voiceChange).where(eq(voiceChange.actorId, actor));
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await db.$client.end();
});

describe("context", () => {
  it("sends the note's record and records the transcript names (inflected too), with their open deals; contact details only when spoken", async () => {
    const context = await buildContext(`Rozmawiałem z Łukaszem ${NOWAK}em, oferta do piątku`, { personId: null, companyId: null, dealId: null });
    const nowak = context.records.find((r) => r.id === nowakId);
    expect(nowak).toMatchObject({ type: "person", label: `Łukasz ${NOWAK}`, companyId: acmeId });
    expect(nowak).not.toHaveProperty("email");
    expect(nowak).not.toHaveProperty("phone");
    // Their company and its open deal come along.
    expect(context.records.map((r) => r.id)).toEqual(expect.arrayContaining([acmeId, dealId]));
    expect(context.home).toBeNull();

    const spoken = await buildContext(`Mail od lukasz.${t}@acme.example, tel. 600-700-800`, { personId: nowakId, companyId: null, dealId: null });
    expect(spoken.records[0]).toMatchObject({ alias: "P1", id: nowakId, email: `lukasz.${t}@acme.example`, phone: "+48 600 700 800" });
    expect(spoken.home).toBe("P1");
  });

  it("caps the records at 50", async () => {
    const word = `Ymany${t}`;
    await db.insert(company).values(Array.from({ length: 60 }, (_, i) => ({ name: `${word} ${i}`, createdById: actor })));
    const context = await buildContext(`${word} ${word}`, { personId: null, companyId: null, dealId: null });
    expect(context.records).toHaveLength(MAX_RECORDS);
  });
});

describe("extraction job and confirm", () => {
  it("stores proposals without touching the CRM; confirm writes the ticked ones in one go with history, Undo puts it back", async () => {
    const before = await db.$count(task, eq(task.createdById, actor));
    const id = await extract(`Rozmawiałem z Łukaszem ${NOWAK}em z ${ACME}, chcą ofertę na 24 tysiące, wyślę do piątku`, [
      { kind: "update_deal", deal: ["D1"], title: null, amount: "24000", currency: "PLN", stage: await stageAlias(st.proposal), expectedClose: null },
      { kind: "create_task", title: "Wyślij ofertę", dueDate: "2026-12-18", dueTime: null, about: ["D1"] },
      { kind: "add_note", body: "Acme chce ofertę na 24 000 zł.", about: ["P1"] },
    ], { companyId: acmeId });
    const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(request.provider).toEqual({ zdr: true, require_parameters: true });
    expect(JSON.stringify(request.messages)).not.toContain(nowakId);
    expect(JSON.stringify(request.messages)).not.toContain(`lukasz.${t}@acme.example`);

    const n = await noteRow(id);
    expect(n).toMatchObject({ extractionStatus: "proposed", extractionVersion: 1 });
    const rows = await proposals(id);
    expect(rows.map((r) => [r.kind, r.status])).toEqual([["update_deal", "proposed"], ["create_task", "proposed"], ["add_note", "proposed"]]);
    expect(await db.$count(task, eq(task.createdById, actor))).toBe(before);
    expect(await stageOf(dealId)).toBe(st.lead);

    // Untick the task, change the amount.
    const items = include(rows, { [rows[1].id]: { include: false }, [rows[0].id]: { values: { amount: "25 000" } } });
    const result = await confirmProposals(id, 1, items, actor);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.applied).toBe(2);
    expect((await db.select().from(deal).where(eq(deal.id, dealId)))[0]).toMatchObject({ stageId: st.proposal, amountMinor: 2_500_000 });
    expect(await db.$count(task, eq(task.createdById, actor))).toBe(before);
    const history = () => db.select().from(dealStageChange).where(eq(dealStageChange.dealId, dealId)).orderBy(dealStageChange.createdAt);
    const stage = await history();
    expect(stage.at(-1)).toMatchObject({ fromStageId: st.lead, toStageId: st.proposal, actorId: actor });
    const summary = await db.select().from(note).where(and(eq(note.personId, nowakId), eq(note.kind, "note")));
    expect(summary.map((s) => [s.body, s.authorId])).toEqual([["Acme chce ofertę na 24 000 zł.", actor]]);
    const changes = await db.select().from(voiceChange).where(eq(voiceChange.noteId, id));
    expect(changes.map((c) => [c.recordType, c.field, c.before, c.after, c.actorId]).sort()).toEqual(
      [
        ["deal", "amountMinor", 1_000_000, 2_500_000, actor],
        ["deal", "stageId", st.lead, st.proposal, actor],
        // A created record's row holds no values: the record has them (and takes them along when it is deleted).
        ["note", null, null, null, actor],
      ].sort(),
    );
    expect((await proposals(id)).map((r) => r.status)).toEqual(["applied", "skipped", "applied"]);
    expect(await noteRow(id)).toMatchObject({ extractionStatus: "applied", extractionVersion: 2, companyId: acmeId });

    // A second confirm of the same set is refused.
    expect(await confirmProposals(id, 1, items, actor)).toEqual({ ok: false, error: "changed" });

    // Undo: the deal goes back (with a stage change on record), the note is deleted, the proposals wait again.
    expect(await undoConfirm(result.undo, actor)).toEqual({ ok: true });
    expect((await db.select().from(deal).where(eq(deal.id, dealId)))[0]).toMatchObject({ stageId: st.lead, amountMinor: 1_000_000 });
    expect(await db.$count(note, and(eq(note.personId, nowakId), eq(note.kind, "note")))).toBe(0);
    expect((await history()).at(-1)).toMatchObject({ fromStageId: st.proposal, toStageId: st.lead });
    expect(await noteRow(id)).toMatchObject({ extractionStatus: "proposed", extractionVersion: 3 });
    expect((await proposals(id)).map((r) => r.status)).toEqual(["proposed", "proposed", "proposed"]);
    // The deal's two rows and their reverse; the deleted note's row went with it.
    expect(await db.$count(voiceChange, eq(voiceChange.noteId, id))).toBe(4);
    // Only once.
    expect(await undoConfirm(result.undo, actor)).toEqual({ ok: false, error: "changed" });
  });

  it("creates new records linked to each other, puts an unassigned note on the new person; Undo and confirm again; Undo refused after later changes", async () => {
    const id = await extract("Nowy klient Beta, Ewa Lis, umówić demo", [
      { kind: "create_person", ref: "N2", firstName: "Ewa", lastName: `Lis${t}`, email: null, phone: null, title: "CEO", company: ["N1"] },
      { kind: "create_company", ref: "N1", name: `Beta${t}`, website: "beta.example", phone: null, city: null },
      { kind: "create_deal", title: "Demo", amount: null, currency: null, stage: null, expectedClose: null, company: ["N1"], person: ["N2"] },
      { kind: "add_note", body: "Nowy klient.", about: [] },
    ]);
    const rows = await proposals(id);
    const first = await confirmProposals(id, 1, include(rows), actor);
    if (!first.ok) throw new Error(JSON.stringify(first));
    expect(await undoConfirm(first.undo, actor)).toEqual({ ok: true });
    expect(await db.$count(company, eq(company.name, `Beta${t}`))).toBe(0);
    expect(await noteRow(id)).toMatchObject({ personId: null, extractionStatus: "proposed" });
    // The proposals still link the new records to each other, not to the deleted ones.
    const result = await confirmProposals(id, 3, include(await proposals(id)), actor);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const [beta] = await db.select().from(company).where(eq(company.name, `Beta${t}`));
    const [ewa] = await db.select().from(person).where(eq(person.lastName, `Lis${t}`));
    expect(beta.website).toBe("https://beta.example");
    expect(ewa.companyId).toBe(beta.id);
    const [demo] = await db.select().from(deal).where(eq(deal.companyId, beta.id));
    // No stage said: the first open stage of the first pipeline (FR-008).
    expect(demo).toMatchObject({ personId: ewa.id, pipelineId: st.id, stageId: st.lead, ownerId: actor });
    // The note had no record: it moves to the new person, and so does the summary.
    expect(await noteRow(id)).toMatchObject({ personId: ewa.id });
    expect(await db.$count(note, and(eq(note.personId, ewa.id), eq(note.kind, "note")))).toBe(1);

    // Someone else's note on the new person: Undo would delete it with the person.
    const [other] = await db.insert(note).values({ personId: ewa.id, body: "Mine", authorId: actor }).returning({ id: note.id });
    expect(await undoConfirm(result.undo, actor)).toEqual({ ok: false, error: "changed" });
    await db.delete(note).where(eq(note.id, other.id));
    await db.update(person).set({ title: "CTO", updatedAt: new Date() }).where(eq(person.id, ewa.id));
    expect(await undoConfirm(result.undo, actor)).toEqual({ ok: false, error: "changed" });
    expect(await db.$count(deal, eq(deal.id, demo.id))).toBe(1);
  });

  it("a record changed after the proposal was shown is refused, the proposal then shows what it holds now, and a second confirm writes", async () => {
    const [{ id: companyId }] = await db.insert(company).values({ name: `Zmienna${t}`, city: "Gdańsk", createdById: actor }).returning({ id: company.id });
    const id = await voiceNote("Przenoszą się", { companyId });
    await db.update(note).set({ extractionStatus: "proposed", extractionVersion: 1 }).where(eq(note.id, id));
    await db.insert(voiceProposal).values([
      { noteId: id, position: 0, kind: "add_note", payload: { values: { body: "Przenoszą się." }, labels: {} } },
      { noteId: id, position: 1, kind: "update_company", targetId: companyId, payload: { values: { city: "Sopot" }, before: { city: "Gdańsk" }, labels: {} } },
      // The second change of one set knows about the first.
      { noteId: id, position: 2, kind: "update_company", targetId: companyId, payload: { values: { city: "Sopot", phone: "1" }, before: { city: "Gdańsk", phone: "" }, labels: {} } },
    ]);
    await db.update(company).set({ city: "Gdynia" }).where(eq(company.id, companyId));
    const rows = await proposals(id);
    const failed = await confirmProposals(id, 1, include(rows), actor);
    expect(failed).toMatchObject({ ok: false, error: "invalid", failed: { [rows[1].id]: "changed" } });
    expect((await db.select().from(company).where(eq(company.id, companyId)))[0].city).toBe("Gdynia");
    expect((await proposals(id))[1].payload).toMatchObject({ before: { city: "Gdynia" } });
    expect(await confirmProposals(id, 1, include(rows), actor)).toMatchObject({ ok: true, applied: 3 });
    expect((await db.select().from(company).where(eq(company.id, companyId)))[0]).toMatchObject({ city: "Sopot", phone: "1" });
  });

  it("asks for a choice, validates edits like the forms, and a failing item rolls the whole set back", async () => {
    const id = await extract(`${NOWAK} zmienił telefon`, [
      { kind: "update_person", person: ["P1"], firstName: null, lastName: null, email: null, phone: "+48 500 000 000", title: null, company: [] },
      { kind: "create_person", ref: "N1", firstName: "Łukasz", lastName: NOWAK, email: null, phone: null, title: "Dyrektor", company: [] },
      { kind: "create_task", title: "Oddzwonić", dueDate: null, dueTime: null, about: ["P1"] },
    ]);
    const rows = await proposals(id);
    // An exact full-name match: offered, preselected, with "new person".
    expect(rows[1]).toMatchObject({ targetId: nowakId, candidates: { target: { allowNew: true } } });
    const invalid = await confirmProposals(id, 1, include(rows, { [rows[0].id]: { values: { phone: "x".repeat(51) } }, [rows[1].id]: { choices: { target: "someone" } } }), actor);
    expect(invalid).toEqual({ ok: false, error: "invalid", fields: { [rows[0].id]: { phone: "too_long" }, [rows[1].id]: { target: "choose" } }, failed: {} });

    // The person is deleted meanwhile: the update fails, nothing else is written.
    const tasks = await db.$count(task, eq(task.createdById, actor));
    const gone = await createPerson(actor, { firstName: "Gone", lastName: t, email: null, phone: null, title: null, companyId: null });
    if (!gone.ok) throw new Error(gone.error);
    await db.update(voiceProposal).set({ targetId: gone.id }).where(eq(voiceProposal.id, rows[0].id));
    await db.delete(person).where(eq(person.id, gone.id));
    const failed = await confirmProposals(id, 1, include(rows, { [rows[1].id]: { choices: { target: nowakId } } }), actor);
    expect(failed).toEqual({ ok: false, error: "invalid", fields: {}, failed: { [rows[0].id]: "not_found" } });
    expect(await db.$count(task, eq(task.createdById, actor))).toBe(tasks);
    expect((await proposals(id)).map((r) => r.status)).toEqual(["failed", "proposed", "proposed"]);
    expect((await db.select({ title: person.title }).from(person).where(eq(person.id, nowakId)))[0].title).toBeNull();

    // Confirmed again with the person back: the chosen existing person gets the title it lacked, no duplicate. Its phone,
    // which the member was not shown, is changed by the update only, and Undo puts back the one from before.
    await db.update(voiceProposal).set({ targetId: nowakId }).where(eq(voiceProposal.id, rows[0].id));
    const ok = await confirmProposals(id, 1, include(rows, { [rows[1].id]: { choices: { target: nowakId }, values: { phone: "+48 511 111 111" } } }), actor);
    if (!ok.ok) throw new Error(JSON.stringify(ok));
    expect(await db.$count(person, eq(person.lastName, NOWAK))).toBe(1);
    const nowak = async () => (await db.select({ title: person.title, phone: person.phone }).from(person).where(eq(person.id, nowakId)))[0];
    expect(await nowak()).toEqual({ title: "Dyrektor", phone: "+48 500 000 000" });
    expect(await db.$count(task, eq(task.createdById, actor))).toBe(tasks + 1);
    expect(await undoConfirm(ok.undo, actor)).toEqual({ ok: true });
    expect(await nowak()).toEqual({ title: null, phone: "+48 600 700 800" });
    expect(await db.$count(task, eq(task.createdById, actor))).toBe(tasks);
  });

  it("says what each of several matches holds, and a deleted person takes along what was proposed about them", async () => {
    const twins: string[] = [];
    for (const phone of ["+48 111 111 111", "+48 222 222 222"]) {
      const p = await createPerson(actor, { firstName: "Bliźniak", lastName: `Para${t}`, email: null, phone, title: null, companyId: null });
      if (!p.ok) throw new Error(p.error);
      twins.push(p.id);
    }
    const update = (person: string[], phone: string) => ({ kind: "update_person" as const, person, firstName: null, lastName: null, email: null, phone, title: null, company: [] });
    const id = await extract(`Bliźniak Para${t} zmienił telefon`, [update(["P1", "P2"], "+48 333 333 333"), update(["P1"], "+48 444 444 444"), { kind: "create_task", title: "Oddzwonić", dueDate: null, dueTime: null, about: ["P1", "P2"] }, { kind: "create_person", ref: "N1", firstName: "Bliźniak", lastName: `Para${t}`, email: null, phone: null, title: null, company: [] }]);
    const before = await proposals(id);
    const options = (before[0].candidates as Candidates).target.options;
    expect(options.map((o) => [o.id, o.before]).sort()).toEqual([[twins[0], { phone: "+48 111 111 111" }], [twins[1], { phone: "+48 222 222 222" }]].sort());
    const gone = before[1].targetId!;
    const kept = twins.find((p) => p !== gone)!;
    expect(await deletePerson(gone)).toBe(true);
    const after = await proposals(id);
    expect(after.map((r) => r.kind)).toEqual(["update_person", "create_task", "create_person"]);
    expect(JSON.stringify(after.map((r) => [r.candidates, (r.payload as Payload).labels]))).not.toContain(gone);
    expect((after[0].candidates as Candidates).target.options.map((o) => o.id)).toEqual([kept]);
    expect(await deletePerson(kept)).toBe(true);
  });

  it("a person deleted while the model answers does not come back in the proposals", async () => {
    const p = await createPerson(actor, { firstName: "Znikająca", lastName: `Osoba${t}`, email: null, phone: null, title: "Prezeska", companyId: null });
    if (!p.ok) throw new Error(p.error);
    const answer = (proposals: unknown[]) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ proposals }) } }], usage: { cost: 0 } }));
    const [row] = await db.insert(note).values({ kind: "voice", authorId: actor, body: `Znikająca Osoba${t} odchodzi`, transcriptStatus: "done", extractionStatus: "pending" }).returning({ id: note.id });
    notes.push(row.id);
    vi.spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => {
        await deletePerson(p.id);
        return answer([{ kind: "update_person", person: ["P1"], firstName: null, lastName: null, email: null, phone: null, title: "Była prezeska", company: [] }]);
      })
      .mockResolvedValueOnce(answer([]));
    expect((await extractVoiceNote(row.id)).outcome).toBe("none");
    expect(await proposals(row.id)).toEqual([]);
  });

  it("refuses a stage change when the deal moved after the proposal", async () => {
    const id = await extract(`${ACME} chce negocjować`, [{ kind: "update_deal", deal: ["D1"], title: null, amount: null, currency: null, stage: await stageAlias(st.negotiation), expectedClose: null }], {
      companyId: acmeId,
    });
    const rows = await proposals(id);
    expect(rows[0].payload).toMatchObject({ values: { stageId: st.negotiation }, before: { stageId: st.lead } });
    await moveDeal(dealId, st.qualified, actor);
    expect(await confirmProposals(id, 1, include(rows), actor)).toEqual({ ok: false, error: "invalid", fields: {}, failed: { [rows[0].id]: "changed" } });
    expect(await stageOf(dealId)).toBe(st.qualified);
    await moveDeal(dealId, st.lead, actor);
  });

  it("lists only active stages with stripped names; Undo is refused once the stage it would restore is archived (US6)", async () => {
    const created = await createPipeline(actor, `<b>Partnerzy</b> ${t}`, { open: "Nowy", won: "Wygrana", lost: "Przegrana" });
    if (!created.ok) throw new Error(created.error);
    try {
      await addStage(created.id, "Demo", actor);
      await addStage(created.id, `Stary ${t}`, actor);
      const ids = Object.fromEntries((await activePipelines()).find((p) => p.id === created.id)!.stages.map((s) => [s.name, s.id]));
      const make = async (stageId: string) => {
        const r = await createDeal(actor, dealInput.parse({ title: `Partner ${t}`, amount: "", currency: "PLN", pipelineId: created.id, stageId, ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "" }));
        if (!r.ok) throw new Error(r.error);
        return r.id;
      };
      await make(ids[`Stary ${t}`]);
      expect(await deleteStage(ids[`Stary ${t}`], ids.Nowy, actor)).toMatchObject({ ok: true, archived: true });
      const partner = await make(ids.Demo);
      const id = await extract(`Partnerzy ${t}: przesuń do nowych`, [{ kind: "update_deal", deal: ["D1"], title: null, amount: null, currency: null, stage: await stageAlias(ids.Nowy), expectedClose: null }], {
        dealId: partner,
      });
      const request = JSON.stringify(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).messages);
      expect(request).toContain(`${await stageAlias(ids.Demo)}: b Partnerzy /b ${t} / Demo (open)`);
      expect(request).not.toContain(`Stary ${t}`);
      expect(request).not.toContain("<b>");

      const result = await confirmProposals(id, 1, include(await proposals(id)), actor);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(await stageOf(partner)).toBe(ids.Nowy);
      expect(await deleteStage(ids.Demo, ids.Nowy, actor)).toMatchObject({ ok: true, moved: 0, archived: true });
      expect(await undoConfirm(result.undo, actor)).toEqual({ ok: false, error: "changed" });
      expect(await stageOf(partner)).toBe(ids.Nowy);
    } finally {
      await archivePipeline(created.id, { pipelineId: st.id, stageId: st.lead }, actor);
    }
  });

  it("a model answer that stays invalid fails the note with a code; dismiss and re-run", async () => {
    const [key] = await db.delete(appSetting).where(eq(appSetting.name, "openrouter")).returning();
    const id = await voiceNote("broken");
    // No LLM configured: nothing proposed, the note stays assignable by hand.
    expect((await extractVoiceNote(id)).outcome).toBe("none");
    expect((await noteRow(id)).extractionStatus).toBe("none");
    await db.insert(appSetting).values(key);
    const fetch = vi.spyOn(globalThis, "fetch");
    expect(await rerunExtraction(id)).toBe(true);
    fetch.mockResolvedValueOnce(reply({ proposals: "nope" })).mockResolvedValueOnce(reply("{"));
    // Both attempts' cost is logged with the failure.
    expect(await extractVoiceNote(id)).toEqual({ outcome: "failed", cost: 0.0084 });
    expect(await noteRow(id)).toMatchObject({ extractionStatus: "failed", extractionError: "invalid_output" });
    // A passing failure is left to the queue's retry.
    expect(await rerunExtraction(id)).toBe(true);
    fetch.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    await expect(extractVoiceNote(id, true)).rejects.toMatchObject({ code: "http_503" });
    expect((await noteRow(id)).extractionStatus).toBe("pending");
    fetch.mockResolvedValueOnce(reply({ proposals: [{ kind: "add_note", body: "Nic nowego.", about: [] }] }));
    expect((await extractVoiceNote(id)).outcome).toBe("proposed");
    expect(await dismissProposals(id)).toBe(true);
    expect((await noteRow(id)).extractionStatus).toBe("dismissed");
    expect(await confirmProposals(id, 1, [], actor)).toEqual({ ok: false, error: "changed" });
    // A job run twice stores nothing the second time.
    expect(await extractVoiceNote(id)).toEqual({ outcome: "skipped" });
  });
});

describe("custom fields (007)", () => {
  it("proposes AI-fillable values only, writes them on Confirm with one history row per field; Undo removes them; a field archived since is skipped", async () => {
    const field = async (fields: Partial<FieldInput>) => {
      const r = await createField(actor, { entity: "company", label: `Pole ${t}`, type: "text", options: [], aiFill: false, aiHint: null, ...fields });
      if (!r.ok) throw new Error(r.error);
      return r.id;
    };
    const branza = await field({ label: `Branża ${t}`, type: "select", options: [{ label: "IT" }, { label: "Produkcja" }], aiFill: true, aiHint: "Sektor <klienta>" });
    const budget = await field({ label: `Budżet ${t}`, type: "money", aiFill: true });
    const hidden = await field({ label: `Wewnętrzne ${t}` });
    try {
      await saveCustom(db, "company", acmeId, { [hidden]: `tajne-${t}` });
      const [, produkcja] = (await db.select().from(customField).where(eq(customField.id, branza)))[0].options;
      const ai = await aiFields();
      const alias = (id: string) => `F${ai.company.findIndex((f) => f.id === id) + 1}`;
      const custom: Record<string, unknown> = Object.fromEntries(ai.company.map((_, i) => [`F${i + 1}`, null]));
      custom[alias(branza)] = "produkcja";
      custom[alias(budget)] = { amount: "dużo", currency: "PLN" };
      const id = await extract(`${ACME} z branży produkcyjnej`, [
        { kind: "update_company", company: ["C1"], name: null, website: null, phone: null, city: null, custom },
        { kind: "add_note", body: "Klient z produkcji.", about: ["C1"] },
      ], { companyId: acmeId });

      // Labels and hints go to the model (stripped of angle brackets), stored values and other fields never (SR-008).
      const request = JSON.stringify(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)));
      expect(request).toContain(`Branża ${t}: Sektor klienta.`);
      expect(request).not.toContain(`Wewnętrzne ${t}`);
      expect(request).not.toContain(`tajne-${t}`);

      const rows = await proposals(id);
      expect(rows[0].payload).toMatchObject({ values: { [`cf:${branza}`]: produkcja.id }, before: { [`cf:${branza}`]: "" }, dropped: [`cf:${budget}`] });
      // Nothing written before Confirm (SC-005).
      expect(await currentCustom("company", acmeId)).toEqual({ [hidden]: `tajne-${t}` });

      const result = await confirmProposals(id, 1, include(rows), actor);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(await currentCustom("company", acmeId)).toEqual({ [hidden]: `tajne-${t}`, [branza]: produkcja.id });
      const changes = await db.select().from(voiceChange).where(and(eq(voiceChange.noteId, id), eq(voiceChange.recordId, acmeId)));
      expect(changes.map((c) => [c.field, c.before, c.after])).toEqual([[`cf:${branza}`, null, produkcja.id]]);

      expect(await undoConfirm(result.undo, actor)).toEqual({ ok: true });
      expect(await currentCustom("company", acmeId)).toEqual({ [hidden]: `tajne-${t}` });

      // Archived before the next confirm: its value is skipped, the rest applies.
      await archiveField(branza, actor);
      const again = await confirmProposals(id, 3, include(await proposals(id)), actor);
      if (!again.ok) throw new Error(JSON.stringify(again));
      expect(again.applied).toBe(2);
      expect(await currentCustom("company", acmeId)).toEqual({ [hidden]: `tajne-${t}` });

      // A "new" company found here already: an empty amount is filled in the currency proposed, not in the default one.
      const [twice] = await db.insert(note).values({ kind: "voice", authorId: actor, body: "x", transcriptStatus: "done", extractionStatus: "proposed", extractionVersion: 1 }).returning({ id: note.id });
      notes.push(twice.id);
      await db.insert(voiceProposal).values({ noteId: twice.id, position: 0, kind: "create_company", targetId: acmeId, payload: { values: { name: ACME, [`cf:${budget}`]: "100", [`cf:${budget}:currency`]: "EUR" } }, candidates: { target: { options: [{ id: acmeId, label: ACME }], allowNew: true } } });
      expect(await confirmProposals(twice.id, 1, include(await proposals(twice.id), {}), actor)).toMatchObject({ ok: true });
      expect((await currentCustom("company", acmeId))[budget]).toMatchObject({ currency: "EUR" });
    } finally {
      await db.delete(customField).where(inArray(customField.id, [branza, budget, hidden]));
      await db.update(company).set({ custom: {} }).where(eq(company.id, acmeId));
    }
  });
});

describe("an analysis's next steps (012)", () => {
  it("confirm, Undo and Dismiss work on an analysis note: tasks on the deal, assigned to the confirming member", async () => {
    const [row] = await db.insert(note).values({ kind: "analysis", dealId, extractionStatus: "proposed", extractionVersion: 4 }).returning({ id: note.id });
    notes.push(row.id);
    const step = (title: string, dueDate: string) => ({ kind: "create_task" as const, payload: { values: { title, dueDate, dueTime: "", link: `deal:${dealId}` }, labels: { [`deal:${dealId}`]: "Deal" }, why: "Bo tak.", cites: [] } });
    await db.insert(voiceProposal).values([
      { noteId: row.id, position: 0, ...step(`Wyślij ofertę ${t}`, "") },
      { noteId: row.id, position: 1, ...step(`Zadzwoń ${t}`, "2030-01-02") },
      { noteId: row.id, position: 2, ...step(`Pomiń ${t}`, "") },
    ]);
    const rows = await proposals(row.id);
    // A review shown before the analysis changed cannot be confirmed.
    expect(await confirmProposals(row.id, 3, include(rows), actor)).toEqual({ ok: false, error: "changed" });
    const result = await confirmProposals(row.id, 4, include(rows, { [rows[1].id]: { values: { dueDate: "2030-02-03" } }, [rows[2].id]: { include: false } }), actor);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.applied).toBe(2);
    const created = await db.select({ title: task.title, dueDate: task.dueDate, dealId: task.dealId, assigneeId: task.assigneeId }).from(task).where(eq(task.dealId, dealId));
    expect(created.filter((c) => c.title.endsWith(t)).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { title: `Wyślij ofertę ${t}`, dueDate: null, dealId, assigneeId: actor },
      { title: `Zadzwoń ${t}`, dueDate: "2030-02-03", dealId, assigneeId: actor },
    ]);
    expect((await noteRow(row.id)).dealId).toBe(dealId);
    expect(await undoConfirm(result.undo, actor)).toEqual({ ok: true });
    expect(await db.$count(task, and(eq(task.dealId, dealId), eq(task.title, `Zadzwoń ${t}`)))).toBe(0);
    expect((await noteRow(row.id)).extractionStatus).toBe("proposed");
    expect(await dismissProposals(row.id)).toBe(true);
    expect((await noteRow(row.id)).extractionStatus).toBe("dismissed");
    // Re-run of the 006 extraction stays a voice-note action.
    expect(await rerunExtraction(row.id)).toBe(false);
  });
});

describe("registry facts (013, FR-015)", () => {
  it("a voice update_company keeps the NIP, the registry facts and the confirmed description with its sources", async () => {
    const nip = randomNip();
    const sources = [{ url: "https://zfacts.example/o-nas", title: "O nas" }];
    const [row] = await db
      .insert(company)
      .values({ name: `Zfacts${t}`, nip, regon: "000000001", vatStatus: "active", registrySources: ["vat"], description: "Robi oprogramowanie.", descriptionSources: sources, createdById: actor })
      .returning({ id: company.id });
    const id = await extract(`Zfacts${t} przenosi się do Gdyni`, [
      { kind: "update_company", company: ["C1"], name: null, website: null, phone: null, city: "Gdynia" },
      { kind: "add_note", body: "Przeprowadzka.", about: ["C1"] },
    ], { companyId: row.id });
    const result = await confirmProposals(id, 1, include(await proposals(id)), actor);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const [after] = await db.select().from(company).where(eq(company.id, row.id));
    expect(after).toMatchObject({ city: "Gdynia", nip, regon: "000000001", vatStatus: "active", registrySources: ["vat"], description: "Robi oprogramowanie.", descriptionSources: sources });
    const changes = await db.select({ field: voiceChange.field }).from(voiceChange).where(and(eq(voiceChange.noteId, id), eq(voiceChange.recordId, row.id)));
    expect(changes.map((c) => c.field)).toEqual(["city"]);
  });
});
