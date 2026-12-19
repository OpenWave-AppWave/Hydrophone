import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customField, deal, dealStageChange, note, pipelineStage, user } from "@/db/schema";
import { createCompany, deleteCompany } from "@/lib/companies";
import type { CustomEntity } from "@/lib/crm-constants";
import { dealInput } from "@/lib/crm-input";
import { archiveField, createField, currentCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { boardDeals, createDeal, dealsFor, dealTimeline, deleteDeal, getDeal, listDeals, moveDeal, stageChanges, updateDeal } from "@/lib/deals";
import { addNote } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { activePipelines, addStage, archivePipeline, createPipeline, deleteStage, renameStage } from "@/lib/pipelines";
import { activeMembers, createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";
import { compileView } from "@/lib/views/compile";
import { fieldCatalog } from "@/lib/views/fields";

const tag = () => randomBytes(4).toString("hex");
let actor = "";
let other = "";
let st: Sales;
const pipelines: string[] = [];
const input = (fields: Record<string, string> = {}) =>
  dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: actor, companyId: "", personId: "", expectedClose: "", lostReason: "", ...fields });
async function newDeal(fields: Record<string, string> = {}) {
  const result = await createDeal(actor, input(fields));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function member(name: string) {
  const result = await createMember(`deals.${tag()}@db-test.example`, name, `db-test-${tag()}${tag()}`);
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}
/** A second pipeline "Odnowienia <tag>": stages Nowy, Demo (open), Wygrana, Przegrana; archived again after the tests. */
async function renewals() {
  const created = await createPipeline(actor, `Odnowienia ${tag()}`, { open: "Nowy", won: "Wygrana", lost: "Przegrana" });
  if (!created.ok) throw new Error(created.error);
  pipelines.push(created.id);
  await addStage(created.id, "Demo", actor);
  const found = (await activePipelines()).find((p) => p.id === created.id)!;
  const id = (name: string) => found.stages.find((s) => s.name === name)!.id;
  return { id: created.id, open: id("Nowy"), demo: id("Demo"), won: id("Wygrana"), lost: id("Przegrana") };
}
const stageOf = async (id: string) => (await getDeal(id))?.stageId;

beforeAll(async () => {
  actor = await member("Deal owner");
  other = await member("Other owner");
  st = await sales();
});

afterAll(async () => {
  for (const id of pipelines) await archivePipeline(id, { pipelineId: st.id, stageId: st.lead }, actor);
  await db.$client.end();
});

describe("deals", () => {
  it("a title alone makes a deal in Lead with no amount, recorded as its first stage", async () => {
    const id = await newDeal();
    const found = await getDeal(id);
    expect([found?.stageId, found?.stageName, found?.stageKind, found?.pipelineName, found?.amountMinor, found?.currency, found?.ownerName, found?.closedAt]).toEqual([
      st.lead,
      "Lead",
      "open",
      "Sprzedaż",
      null,
      "PLN",
      "Deal owner",
      null,
    ]);
    expect((await stageChanges(id)).map((c) => [c.fromStageId, c.toStageId, c.actorName])).toEqual([[null, st.lead, "Deal owner"]]);
  });

  it("a move records one change with who made it; the same stage records nothing", async () => {
    const id = await newDeal({ amount: "24 000,50" });
    expect((await getDeal(id))?.amountMinor).toBe(2_400_050);
    expect(await moveDeal(id, st.proposal, other)).toMatchObject({ ok: true, undo: { from: st.lead, to: st.proposal } });
    expect(await moveDeal(id, st.proposal, other)).toMatchObject({ ok: true, undo: { from: st.proposal, to: st.proposal } });
    const changes = await stageChanges(id);
    expect(changes.map((c) => [c.fromStageId, c.toStageId, c.actorName])).toEqual([
      [st.lead, st.proposal, "Other owner"],
      [null, st.lead, "Deal owner"],
    ]);
  });

  it("Won and Lost set the closed date, Lost keeps its reason, an open stage clears both", async () => {
    const id = await newDeal();
    await moveDeal(id, st.won, actor);
    expect((await getDeal(id))?.closedAt).toBeInstanceOf(Date);
    await moveDeal(id, st.lost, actor, { lostReason: "Too expensive" });
    expect((await getDeal(id))?.lostReason).toBe("Too expensive");
    await moveDeal(id, st.negotiation, actor);
    const reopened = await getDeal(id);
    expect([reopened?.closedAt, reopened?.lostReason]).toEqual([null, null]);
  });

  it("Undo only reverts a deal still in the stage it was moved to; a deleted deal cannot move", async () => {
    const id = await newDeal();
    const first = await moveDeal(id, st.qualified, actor);
    await moveDeal(id, st.proposal, other);
    if (!first.ok) throw new Error(first.error);
    expect(await moveDeal(id, st.lead, actor, { undo: first.undo })).toEqual({ ok: false, error: "changed" });
    await deleteDeal(id);
    expect(await moveDeal(id, st.won, actor)).toEqual({ ok: false, error: "not_found" });
  });

  it("Undo restores the closed date and lost reason the move replaced", async () => {
    const id = await newDeal();
    await moveDeal(id, st.lost, actor, { lostReason: "Budget cut" });
    const lost = await getDeal(id);
    const reopen = await moveDeal(id, st.proposal, actor);
    if (!reopen.ok) throw new Error(reopen.error);
    expect(await moveDeal(id, st.lost, actor, { undo: reopen.undo })).toMatchObject({ ok: true });
    const back = await getDeal(id);
    expect([back?.stageId, back?.lostReason, back?.closedAt]).toEqual([st.lost, "Budget cut", lost?.closedAt]);

    const toWon = await moveDeal(id, st.won, actor);
    if (!toWon.ok) throw new Error(toWon.error);
    const won = await getDeal(id);
    const toOpen = await moveDeal(id, st.negotiation, actor);
    if (!toOpen.ok) throw new Error(toOpen.error);
    await moveDeal(id, st.won, actor, { undo: toOpen.undo });
    expect((await getDeal(id))?.closedAt).toEqual(won?.closedAt);
    // Undoing the move into Won brings back Lost with its reason too.
    await moveDeal(id, st.lost, actor, { undo: toWon.undo });
    expect((await getDeal(id))?.lostReason).toBe("Budget cut");
  });

  it("the edit form cannot revert a move made after it was opened", async () => {
    const id = await newDeal();
    await moveDeal(id, st.proposal, other);
    expect(await updateDeal(id, actor, input({ title: "Stale" }), st.lead)).toEqual({ ok: false, error: "changed" });
    expect(await stageOf(id)).toBe(st.proposal);
    expect(await updateDeal(id, actor, input({ title: "Fresh", stageId: st.proposal }), st.proposal)).toEqual({ ok: true, id });
  });

  it("the database refuses amounts outside 0 to one billion", async () => {
    const id = await newDeal();
    await expect(db.update(deal).set({ amountMinor: -1 }).where(eq(deal.id, id))).rejects.toThrow();
    await expect(db.update(deal).set({ amountMinor: 100_000_000_001 }).where(eq(deal.id, id))).rejects.toThrow();
  });

  it("concurrent moves serialize: each records the stage it really left", async () => {
    const id = await newDeal();
    await Promise.all([moveDeal(id, st.qualified, actor), moveDeal(id, st.proposal, actor), moveDeal(id, st.won, actor)]);
    const changes = (await stageChanges(id)).reverse().slice(1);
    expect(changes).toHaveLength(3);
    for (let i = 1; i < changes.length; i++) expect(changes[i].fromStageId).toBe(changes[i - 1].toStageId);
    expect(await stageOf(id)).toBe(changes.at(-1)?.toStageId);
  });

  it("the person must work at the picked company", async () => {
    const companyId = await createCompany(actor, { name: `Acme ${tag()}`, website: null, phone: null, city: null });
    const elsewhere = await createPerson(actor, { firstName: "Elsewhere", lastName: null, email: null, phone: null, title: null, companyId: null });
    const inside = await createPerson(actor, { firstName: "Inside", lastName: null, email: null, phone: null, title: null, companyId });
    if (!elsewhere.ok || !inside.ok) throw new Error("person");
    expect(await createDeal(actor, input({ companyId, personId: elsewhere.id }))).toEqual({ ok: false, error: "person_not_in_company" });
    expect(await createDeal(actor, input({ companyId, personId: inside.id }))).toMatchObject({ ok: true });
    expect(await createDeal(actor, input({ personId: elsewhere.id }))).toMatchObject({ ok: true });
    expect(await createDeal(actor, input({ personId: crypto.randomUUID() }))).toEqual({ ok: false, error: "person_missing" });
    expect(await createDeal(actor, input({ companyId: crypto.randomUUID() }))).toEqual({ ok: false, error: "company_missing" });
  });

  it("deleting a company or person keeps the deal, unlinked; deals show on their pages until then", async () => {
    const companyId = await createCompany(actor, { name: `Gone ${tag()}`, website: null, phone: null, city: null });
    const p = await createPerson(actor, { firstName: "Gone", lastName: null, email: null, phone: null, title: null, companyId });
    if (!p.ok) throw new Error(p.error);
    const id = await newDeal({ companyId, personId: p.id });
    expect((await dealsFor({ companyId })).map((d) => [d.id, d.pipelineName, d.stageName, d.stageKind])).toEqual([[id, "Sprzedaż", "Lead", "open"]]);
    expect((await dealsFor({ personId: p.id })).map((d) => d.id)).toEqual([id]);
    await deleteCompany(companyId);
    await deletePerson(p.id);
    const found = await getDeal(id);
    expect([found?.companyId, found?.personId]).toEqual([null, null]);
  });

  it("deleting a deal deletes its notes and stage history", async () => {
    const id = await newDeal();
    await moveDeal(id, st.won, actor);
    expect(await addNote(actor, { dealId: id }, "Signed")).toEqual(expect.any(String));
    expect((await dealTimeline(id)).map((e) => e.kind)).toEqual(["note", "stage", "stage"]);
    expect(await deleteDeal(id)).toBe(true);
    expect(await db.select().from(note).where(eq(note.dealId, id))).toEqual([]);
    expect(await db.select().from(dealStageChange).where(eq(dealStageChange.dealId, id))).toEqual([]);
    expect(await deleteDeal(id)).toBe(false);
  });

  it("an edit that changes the stage records it; a deactivated owner stays but cannot be newly picked", async () => {
    const id = await newDeal({ ownerId: other });
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, other));
    try {
      expect((await activeMembers()).map((o) => o.id)).not.toContain(other);
      expect(await updateDeal(id, actor, input({ title: "Kept", ownerId: other, stageId: st.qualified }), st.lead)).toEqual({ ok: true, id });
      expect((await getDeal(id))?.ownerName).toBe("Other owner");
      expect((await stageChanges(id))[0]).toMatchObject({ fromStageId: st.lead, toStageId: st.qualified });
      const fresh = await newDeal();
      expect(await updateDeal(fresh, actor, input({ ownerId: other }), st.lead)).toEqual({ ok: false, error: "owner_inactive" });
    } finally {
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, other));
    }
  });

  it("lists every pipeline by owner and escaped search; the board drops deals closed over 30 days ago", async () => {
    const t = tag();
    const companyId = await createCompany(actor, { name: `Searchco ${t}`, website: null, phone: null, city: null });
    const mine = await newDeal({ title: `100%_${t}`, stageId: st.proposal, amount: "10", currency: "EUR" });
    const viaCompany = await newDeal({ title: "x", companyId, ownerId: other });
    const old = await newDeal({ title: `old ${t}`, stageId: st.won });
    await db.update(deal).set({ closedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(deal.id, old));

    expect((await listDeals({ q: `100%_${t}` })).rows.map((d) => [d.id, d.pipelineName, d.stageName, d.stageKind])).toEqual([[mine, "Sprzedaż", "Oferta", "open"]]);
    expect((await listDeals({ q: "100%_x" })).total).toBe(0);
    expect((await listDeals({ q: `searchco ${t}` })).rows.map((d) => d.id)).toEqual([viaCompany]);
    const owner = (id: string) => compileView("deal", fieldCatalog("deal", []), { columns: [], sort: [], filters: [{ field: "ownerId", op: "any_of", value: ["me"] }] }, { userId: id, today: "2026-12-18" }).where;
    expect((await listDeals({ q: t, where: owner(other) })).rows.map((d) => d.id)).toEqual([viaCompany]);

    const board = (await boardDeals({ pipelineId: st.id, where: owner(actor) })).deals.map((d) => d.id);
    expect(board).toContain(mine);
    expect(board).not.toContain(viaCompany);
    expect(board).not.toContain(old);
  });
});

describe("pipelines and deals", () => {
  it("the board shows one pipeline; the list shows every pipeline", async () => {
    const r = await renewals();
    const here = await newDeal({ pipelineId: r.id, stageId: r.open });
    const there = await newDeal();
    expect((await boardDeals({ pipelineId: r.id })).deals.map((d) => d.id)).toEqual([here]);
    expect((await boardDeals({ pipelineId: st.id })).deals.map((d) => d.id)).toContain(there);
    expect((await boardDeals({ pipelineId: st.id })).deals.map((d) => d.id)).not.toContain(here);
    expect((await getDeal(here))?.pipelineName).toMatch(/^Odnowienia /);
  });

  it("refuses a move into another pipeline's stage or an archived stage (AC-1), and a stage outside the form's pipeline", async () => {
    const r = await renewals();
    const id = await newDeal();
    expect(await moveDeal(id, r.demo, actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await moveDeal(id, crypto.randomUUID(), actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await createDeal(actor, input({ stageId: r.open }))).toEqual({ ok: false, error: "stage_missing" });
    const inDemo = await newDeal({ pipelineId: r.id, stageId: r.demo });
    expect(await deleteStage(r.demo, r.open, actor)).toMatchObject({ ok: true, moved: 1, archived: true });
    const other = await newDeal({ pipelineId: r.id, stageId: r.open });
    expect(await moveDeal(other, r.demo, actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await updateDeal(other, actor, input({ pipelineId: r.id, stageId: r.demo }), r.open)).toEqual({ ok: false, error: "stage_missing" });
    expect(await stageOf(inDemo)).toBe(r.open);
    expect(await stageOf(id)).toBe(st.lead);
  });

  it("the composite key refuses a raw cross-pipeline stage (SR-002)", async () => {
    const r = await renewals();
    const id = await newDeal();
    await expect(db.update(deal).set({ stageId: r.open }).where(eq(deal.id, id))).rejects.toThrow();
    await expect(db.delete(pipelineStage).where(eq(pipelineStage.id, st.lead))).rejects.toThrow();
  });

  it("an edit moves a deal to another pipeline with one history row; a stage is required", async () => {
    const r = await renewals();
    const id = await newDeal({ stageId: st.proposal });
    const form = { title: "x", amount: "", currency: "PLN", pipelineId: r.id, stageId: "", ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "" };
    expect(dealInput.safeParse(form).error?.issues.map((i) => i.message)).toEqual(["stage_required"]);
    expect(await updateDeal(id, other, input({ pipelineId: r.id, stageId: r.won }), st.proposal)).toEqual({ ok: true, id });
    const found = await getDeal(id);
    expect([found?.pipelineId, found?.stageId, found?.closedAt]).toEqual([r.id, r.won, expect.any(Date)]);
    expect((await stageChanges(id)).map((c) => [c.fromStageId, c.toStageId, c.actorName])).toEqual([
      [st.proposal, r.won, "Other owner"],
      [null, st.proposal, "Deal owner"],
    ]);
  });

  it("closing follows the kind, not the name", async () => {
    const r = await renewals();
    expect(await renameStage(r.won, "Przegrana na pewno", actor)).toEqual({ ok: true });
    const id = await newDeal({ pipelineId: r.id, stageId: r.open });
    await moveDeal(id, r.won, actor, { lostReason: "ignored" });
    const found = await getDeal(id);
    expect([found?.stageName, found?.stageKind, found?.closedAt, found?.lostReason]).toEqual(["Przegrana na pewno", "won", expect.any(Date), null]);
  });

  it("Undo is refused once the stage it would return to is archived (SR-009)", async () => {
    const r = await renewals();
    const id = await newDeal({ pipelineId: r.id, stageId: r.demo });
    const moved = await moveDeal(id, r.open, actor);
    if (!moved.ok) throw new Error(moved.error);
    expect(await deleteStage(r.demo, null, actor)).toMatchObject({ ok: true, archived: true });
    expect(await moveDeal(id, r.demo, actor, { undo: moved.undo })).toEqual({ ok: false, error: "changed" });
    expect(await stageOf(id)).toBe(r.open);
  });
});

/** Two text fields of a record type (the second archived after the first save); removed again by `done`. */
async function customPair(entity: CustomEntity) {
  const make = async () => {
    const r = await createField(actor, { entity, label: `Pole ${entity} ${randomBytes(4).toString("hex")}`, type: "text", options: [], aiFill: false, aiHint: null });
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };
  const [a, b] = [await make(), await make()];
  return { a, b, done: () => db.delete(customField).where(inArray(customField.id, [a, b])) };
}

describe("custom values", () => {
  it("are written with a deal; a save keeps archived fields' values; a write without them changes none", async () => {
    const pair = await customPair("deal");
    const created = await createDeal(actor, input(), db, { [pair.a]: "1", [pair.b]: "2" });
    if (!created.ok) throw new Error(created.error);
    await archiveField(pair.b, actor);
    expect(await updateDeal(created.id, actor, input(), st.lead, db, { [pair.a]: "3" })).toEqual({ ok: true, id: created.id });
    expect(await currentCustom("deal", created.id)).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await updateDeal(created.id, actor, input({ stageId: st.qualified }), st.lead);
    expect((await getDeal(created.id))?.custom).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await pair.done();
  });
});
