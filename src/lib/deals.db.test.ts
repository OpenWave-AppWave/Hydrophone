import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customField, deal, dealStageChange, note, user } from "@/db/schema";
import { createCompany, deleteCompany } from "@/lib/companies";
import type { CustomEntity } from "@/lib/crm-constants";
import { dealInput } from "@/lib/crm-input";
import { archiveField, createField, currentCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { boardDeals, createDeal, dealsFor, dealTimeline, deleteDeal, getDeal, listDeals, moveDeal, stageChanges, updateDeal } from "@/lib/deals";
import { addNote } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { activeMembers, createMember } from "@/lib/team";

const tag = () => randomBytes(4).toString("hex");
let actor = "";
let other = "";
const input = (fields: Record<string, string> = {}) =>
  dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", stage: "lead", ownerId: actor, companyId: "", personId: "", expectedClose: "", lostReason: "", ...fields });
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

beforeAll(async () => {
  actor = await member("Deal owner");
  other = await member("Other owner");
});

afterAll(async () => {
  await db.$client.end();
});

describe("deals", () => {
  it("a title alone makes a deal in Lead with no amount, recorded as its first stage", async () => {
    const id = await newDeal();
    const found = await getDeal(id);
    expect([found?.stage, found?.amountMinor, found?.currency, found?.ownerName, found?.closedAt]).toEqual(["lead", null, "PLN", "Deal owner", null]);
    expect((await stageChanges(id)).map((c) => [c.fromStage, c.toStage, c.actorName])).toEqual([[null, "lead", "Deal owner"]]);
  });

  it("a move records one change with who made it; the same stage records nothing", async () => {
    const id = await newDeal({ amount: "24 000,50" });
    expect((await getDeal(id))?.amountMinor).toBe(2_400_050);
    expect(await moveDeal(id, "proposal", other)).toMatchObject({ ok: true, undo: { from: "lead", to: "proposal" } });
    expect(await moveDeal(id, "proposal", other)).toMatchObject({ ok: true, undo: { from: "proposal", to: "proposal" } });
    const changes = await stageChanges(id);
    expect(changes.map((c) => [c.fromStage, c.toStage, c.actorName])).toEqual([
      ["lead", "proposal", "Other owner"],
      [null, "lead", "Deal owner"],
    ]);
  });

  it("Won and Lost set the closed date, Lost keeps its reason, an open stage clears both", async () => {
    const id = await newDeal();
    await moveDeal(id, "won", actor);
    expect((await getDeal(id))?.closedAt).toBeInstanceOf(Date);
    await moveDeal(id, "lost", actor, { lostReason: "Too expensive" });
    expect((await getDeal(id))?.lostReason).toBe("Too expensive");
    await moveDeal(id, "negotiation", actor);
    const reopened = await getDeal(id);
    expect([reopened?.closedAt, reopened?.lostReason]).toEqual([null, null]);
  });

  it("Undo only reverts a deal still in the stage it was moved to; a deleted deal cannot move", async () => {
    const id = await newDeal();
    const first = await moveDeal(id, "qualified", actor);
    await moveDeal(id, "proposal", other);
    if (!first.ok) throw new Error(first.error);
    expect(await moveDeal(id, "lead", actor, { undo: first.undo })).toEqual({ ok: false, error: "changed" });
    await deleteDeal(id);
    expect(await moveDeal(id, "won", actor)).toEqual({ ok: false, error: "not_found" });
  });

  it("Undo restores the closed date and lost reason the move replaced", async () => {
    const id = await newDeal();
    await moveDeal(id, "lost", actor, { lostReason: "Budget cut" });
    const lost = await getDeal(id);
    const reopen = await moveDeal(id, "proposal", actor);
    if (!reopen.ok) throw new Error(reopen.error);
    expect(await moveDeal(id, "lost", actor, { undo: reopen.undo })).toMatchObject({ ok: true });
    const back = await getDeal(id);
    expect([back?.stage, back?.lostReason, back?.closedAt]).toEqual(["lost", "Budget cut", lost?.closedAt]);

    const toWon = await moveDeal(id, "won", actor);
    if (!toWon.ok) throw new Error(toWon.error);
    const won = await getDeal(id);
    const toOpen = await moveDeal(id, "negotiation", actor);
    if (!toOpen.ok) throw new Error(toOpen.error);
    await moveDeal(id, "won", actor, { undo: toOpen.undo });
    expect((await getDeal(id))?.closedAt).toEqual(won?.closedAt);
    // Undoing the move into Won brings back Lost with its reason too.
    await moveDeal(id, "lost", actor, { undo: toWon.undo });
    expect((await getDeal(id))?.lostReason).toBe("Budget cut");
  });

  it("the edit form cannot revert a move made after it was opened", async () => {
    const id = await newDeal();
    await moveDeal(id, "proposal", other);
    expect(await updateDeal(id, actor, input({ title: "Stale" }), "lead")).toEqual({ ok: false, error: "changed" });
    expect((await getDeal(id))?.stage).toBe("proposal");
    expect(await updateDeal(id, actor, input({ title: "Fresh", stage: "proposal" }), "proposal")).toEqual({ ok: true, id });
  });

  it("the database refuses amounts outside 0 to one billion", async () => {
    const id = await newDeal();
    await expect(db.update(deal).set({ amountMinor: -1 }).where(eq(deal.id, id))).rejects.toThrow();
    await expect(db.update(deal).set({ amountMinor: 100_000_000_001 }).where(eq(deal.id, id))).rejects.toThrow();
  });

  it("concurrent moves serialize: each records the stage it really left", async () => {
    const id = await newDeal();
    await Promise.all([moveDeal(id, "qualified", actor), moveDeal(id, "proposal", actor), moveDeal(id, "won", actor)]);
    const changes = (await stageChanges(id)).reverse().slice(1);
    expect(changes).toHaveLength(3);
    for (let i = 1; i < changes.length; i++) expect(changes[i].fromStage).toBe(changes[i - 1].toStage);
    expect((await getDeal(id))?.stage).toBe(changes.at(-1)?.toStage);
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
    expect((await dealsFor({ companyId })).map((d) => d.id)).toEqual([id]);
    expect((await dealsFor({ personId: p.id })).map((d) => d.id)).toEqual([id]);
    await deleteCompany(companyId);
    await deletePerson(p.id);
    const found = await getDeal(id);
    expect([found?.companyId, found?.personId]).toEqual([null, null]);
  });

  it("deleting a deal deletes its notes and stage history", async () => {
    const id = await newDeal();
    await moveDeal(id, "won", actor);
    expect(await addNote(actor, { dealId: id }, "Signed")).toBe(true);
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
      expect(await updateDeal(id, actor, input({ title: "Kept", ownerId: other, stage: "qualified" }), "lead")).toEqual({ ok: true, id });
      expect((await getDeal(id))?.ownerName).toBe("Other owner");
      expect((await stageChanges(id))[0]).toMatchObject({ fromStage: "lead", toStage: "qualified" });
      const fresh = await newDeal();
      expect(await updateDeal(fresh, actor, input({ ownerId: other }), "lead")).toEqual({ ok: false, error: "owner_inactive" });
    } finally {
      await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, other));
    }
  });

  it("filters by owner, stage and escaped search; the board drops deals closed over 30 days ago", async () => {
    const t = tag();
    const companyId = await createCompany(actor, { name: `Searchco ${t}`, website: null, phone: null, city: null });
    const mine = await newDeal({ title: `100%_${t}`, stage: "proposal", amount: "10", currency: "EUR" });
    const viaCompany = await newDeal({ title: "x", companyId, ownerId: other });
    const old = await newDeal({ title: `old ${t}`, stage: "won" });
    await db.update(deal).set({ closedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(deal.id, old));

    expect((await listDeals({ q: `100%_${t}` })).rows.map((d) => d.id)).toEqual([mine]);
    expect((await listDeals({ q: "100%_x" })).total).toBe(0);
    expect((await listDeals({ q: `searchco ${t}` })).rows.map((d) => d.id)).toEqual([viaCompany]);
    expect((await listDeals({ q: t, ownerId: other })).rows.map((d) => d.id)).toEqual([viaCompany]);
    expect((await listDeals({ q: t, stage: "proposal" })).rows.map((d) => d.id)).toEqual([mine]);
    expect((await listDeals({ q: t, stage: "won" })).rows.map((d) => d.id)).toEqual([old]);

    const board = (await boardDeals({ ownerId: actor })).map((d) => d.id);
    expect(board).toContain(mine);
    expect(board).not.toContain(viaCompany);
    expect(board).not.toContain(old);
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
    expect(await updateDeal(created.id, actor, input(), "lead", db, { [pair.a]: "3" })).toEqual({ ok: true, id: created.id });
    expect(await currentCustom("deal", created.id)).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await updateDeal(created.id, actor, input({ stage: "qualified" }), "lead");
    expect((await getDeal(created.id))?.custom).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await pair.done();
  });
});
