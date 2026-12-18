import { randomBytes } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deal, dealStageChange, pipeline, pipelineStage } from "@/db/schema";
import { MAX_STAGES } from "@/lib/crm-constants";
import { dealInput } from "@/lib/crm-input";
import { createDeal, getDeal, moveDeal, stageChanges } from "@/lib/deals";
import { db } from "@/lib/db";
import {
  activePipelines,
  addStage,
  archivePipeline,
  createPipeline,
  deleteStage,
  renamePipeline,
  renameStage,
  reorderPipelines,
  reorderStages,
  stageLabels,
} from "@/lib/pipelines";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";

const tag = () => randomBytes(4).toString("hex");
const DEFAULTS = { open: "Nowy", won: "Wygrana", lost: "Przegrana" };
let actor = "";
let st: Sales;
const created: string[] = [];

async function newPipeline(name = `Partnerzy ${tag()}`) {
  const result = await createPipeline(actor, name, DEFAULTS);
  if (!result.ok) throw new Error(result.error);
  created.push(result.id);
  return result.id;
}
const find = async (id: string) => (await activePipelines()).find((p) => p.id === id);
async function stageIds(pipelineId: string) {
  const p = (await find(pipelineId))!;
  return Object.fromEntries(p.stages.map((s) => [s.name, s.id]));
}
async function newDeal(pipelineId: string, stageId: string, fields: Record<string, string> = {}) {
  const result = await createDeal(
    actor,
    dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", pipelineId, stageId, ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "", ...fields }),
  );
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
const lastChange = async (dealId: string) => (await stageChanges(dealId))[0];

beforeAll(async () => {
  const member = await createMember(`pipelines.${tag()}@db-test.example`, "Pipeline admin", `db-test-${tag()}${tag()}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
  st = await sales();
});

afterAll(async () => {
  for (const id of created) if (await find(id)) await archivePipeline(id, { pipelineId: st.id, stageId: st.lead }, actor);
  await db.$client.end();
});

describe("pipelines", () => {
  it("a new pipeline comes last with an open, a won and a lost stage", async () => {
    const id = await newPipeline();
    const all = await activePipelines();
    expect(all.at(-1)?.id).toBe(id);
    expect((await find(id))!.stages.map((s) => [s.name, s.kind, s.deals])).toEqual([
      ["Nowy", "open", 0],
      ["Wygrana", "won", 0],
      ["Przegrana", "lost", 0],
    ]);
    const [row] = await db.select().from(pipeline).where(eq(pipeline.id, id));
    expect([row.createdById, row.updatedById]).toEqual([actor, actor]);
  });

  it("names are unique among active siblings, case-insensitively (SR-005)", async () => {
    const name = `Odnowienia ${tag()}`;
    const a = await newPipeline(name);
    expect(await createPipeline(actor, name.toUpperCase(), DEFAULTS)).toEqual({ ok: false, error: "name_taken" });
    const b = await newPipeline();
    expect(await renamePipeline(b, name.toLowerCase(), actor)).toEqual({ ok: false, error: "name_taken" });
    expect(await addStage(a, "nowy", actor)).toEqual({ ok: false, error: "name_taken" });
    expect(await addStage(a, "Demo", actor)).toMatchObject({ ok: true });
    // Another pipeline may use the same stage name.
    expect(await addStage(b, "Demo", actor)).toMatchObject({ ok: true });
    const s = await stageIds(a);
    expect(await renameStage(s.Demo, "WYGRANA", actor)).toEqual({ ok: false, error: "name_taken" });
    expect(await renameStage(s.Wygrana, "Podpisana", actor)).toEqual({ ok: true });
    expect(await renamePipeline(crypto.randomUUID(), "x", actor)).toEqual({ ok: false, error: "not_found" });
  });

  it("open stages reorder as an exact set; won and lost stay last (SR-005, AC-8)", async () => {
    const id = await newPipeline();
    await addStage(id, "Demo", actor);
    await addStage(id, "Umowa", actor);
    const s = await stageIds(id);
    expect(await reorderStages(id, [s.Umowa, s.Nowy], actor)).toEqual({ ok: false, error: "invalid" });
    expect(await reorderStages(id, [s.Umowa, s.Nowy, s.Demo, s.Wygrana], actor)).toEqual({ ok: false, error: "invalid" });
    expect(await reorderStages(id, [s.Umowa, s.Nowy, st.lead], actor)).toEqual({ ok: false, error: "invalid" });
    expect(await reorderStages(id, [s.Umowa, s.Nowy, s.Nowy], actor)).toEqual({ ok: false, error: "invalid" });
    expect(await reorderStages(id, [s.Umowa, s.Nowy, s.Demo], actor)).toEqual({ ok: true });
    expect((await find(id))!.stages.map((x) => x.name)).toEqual(["Umowa", "Nowy", "Demo", "Wygrana", "Przegrana"]);
  });

  it("pipelines reorder as an exact set of the active ones", async () => {
    await newPipeline();
    const ids = (await activePipelines()).map((p) => p.id);
    expect(await reorderPipelines(ids.slice(1), actor)).toEqual({ ok: false, error: "invalid" });
    const reversed = [ids[0], ...ids.slice(1).reverse()];
    expect(await reorderPipelines(reversed, actor)).toEqual({ ok: true });
    expect((await activePipelines()).map((p) => p.id)).toEqual(reversed);
    expect(await reorderPipelines(ids, actor)).toEqual({ ok: true });
  });

  it("an empty stage nobody used is deleted for good; won, lost and the last open stage stay", async () => {
    const id = await newPipeline();
    await addStage(id, "Pusty", actor);
    const s = await stageIds(id);
    expect(await deleteStage(s.Pusty, null, actor)).toEqual({ ok: true, moved: 0, archived: false });
    expect(await db.select().from(pipelineStage).where(eq(pipelineStage.id, s.Pusty))).toEqual([]);
    expect(await deleteStage(s.Wygrana, null, actor)).toEqual({ ok: false, error: "closed_stage_fixed" });
    expect(await deleteStage(s.Przegrana, null, actor)).toEqual({ ok: false, error: "closed_stage_fixed" });
    expect(await deleteStage(s.Nowy, null, actor)).toEqual({ ok: false, error: "last_open_stage" });
  });

  it("deleting a busy stage needs a target; its deals move with one history row each and the stage is archived (AC-2)", async () => {
    const id = await newPipeline();
    await addStage(id, "Demo", actor);
    await addStage(id, "Umowa", actor);
    const s = await stageIds(id);
    const deals = [await newDeal(id, s.Demo), await newDeal(id, s.Demo), await newDeal(id, s.Demo)];
    expect(await deleteStage(s.Demo, null, actor)).toEqual({ ok: false, error: "target_required" });
    expect(await deleteStage(s.Demo, s.Demo, actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await deleteStage(s.Demo, st.proposal, actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await deleteStage(s.Demo, s.Umowa, actor)).toEqual({ ok: true, moved: 3, archived: true });
    for (const d of deals) {
      expect((await getDeal(d))?.stageId).toBe(s.Umowa);
      expect(await lastChange(d)).toMatchObject({ fromStageId: s.Demo, toStageId: s.Umowa, actorName: "Pipeline admin" });
      expect(await stageChanges(d)).toHaveLength(2);
    }
    expect((await find(id))!.stages.map((x) => x.name)).toEqual(["Nowy", "Umowa", "Wygrana", "Przegrana"]);
    expect((await stageLabels()).get(s.Demo)).toMatchObject({ name: "Demo", archived: true });
    // The name is free again.
    expect(await addStage(id, "Demo", actor)).toMatchObject({ ok: true });
  });

  it("deleting into a closed stage closes the deals", async () => {
    const id = await newPipeline();
    await addStage(id, "Demo", actor);
    const s = await stageIds(id);
    const d = await newDeal(id, s.Demo);
    expect(await deleteStage(s.Demo, s.Wygrana, actor)).toMatchObject({ ok: true, moved: 1 });
    expect((await getDeal(d))?.closedAt).toBeInstanceOf(Date);
  });

  it("archiving a pipeline moves open, won and lost deals by kind, keeping closed dates and reasons (US5-5)", async () => {
    const id = await newPipeline();
    const s = await stageIds(id);
    const open = await newDeal(id, s.Nowy);
    const won = await newDeal(id, s.Wygrana);
    const lost = await newDeal(id, s.Przegrana, { lostReason: "Za drogo" });
    const before = await Promise.all([won, lost].map(getDeal));
    expect(await archivePipeline(id, null, actor)).toEqual({ ok: false, error: "target_required" });
    expect(await archivePipeline(id, { pipelineId: st.id, stageId: st.won }, actor)).toEqual({ ok: false, error: "stage_missing" });
    expect(await archivePipeline(id, { pipelineId: id, stageId: s.Nowy }, actor)).toEqual({ ok: false, error: "pipeline_missing" });
    expect(await archivePipeline(id, { pipelineId: st.id, stageId: st.qualified }, actor)).toEqual({ ok: true, moved: 3 });
    const after = await Promise.all([open, won, lost].map(getDeal));
    expect(after.map((d) => [d?.pipelineId, d?.stageId])).toEqual([
      [st.id, st.qualified],
      [st.id, st.won],
      [st.id, st.lost],
    ]);
    expect([after[1]?.closedAt, after[2]?.closedAt, after[2]?.lostReason]).toEqual([before[0]?.closedAt, before[1]?.closedAt, "Za drogo"]);
    expect(await lastChange(lost)).toMatchObject({ fromStageId: s.Przegrana, toStageId: st.lost, actorName: "Pipeline admin" });
    expect(await find(id)).toBeUndefined();
    const labels = await stageLabels();
    expect(labels.get(s.Nowy)).toMatchObject({ archived: true, pipelineArchived: true });
    expect(await db.select({ id: pipeline.id }).from(pipeline).where(and(eq(pipeline.id, id), isNotNull(pipeline.archivedAt)))).toHaveLength(1);
  });

  it("an unused pipeline is deleted with its stages; the last active pipeline stays (US5-4)", async () => {
    const id = await newPipeline();
    const s = await stageIds(id);
    expect(await archivePipeline(id, null, actor)).toEqual({ ok: true, moved: 0 });
    expect(await db.select().from(pipeline).where(eq(pipeline.id, id))).toEqual([]);
    expect(await db.select().from(pipelineStage).where(eq(pipelineStage.id, s.Nowy))).toEqual([]);
    // Alone among active pipelines (the others archived only inside this rolled-back transaction).
    await expect(
      db.transaction(async (tx) => {
        await tx.update(pipeline).set({ archivedAt: new Date() }).where(sql`${pipeline.id} <> ${st.id} and ${pipeline.archivedAt} is null`);
        expect(await archivePipeline(st.id, null, actor, tx)).toEqual({ ok: false, error: "last_pipeline" });
        tx.rollback();
      }),
    ).rejects.toThrow();
    expect((await activePipelines()).some((p) => p.id === st.id)).toBe(true);
  });

  it(`refuses a stage over ${MAX_STAGES} per pipeline (AC-4)`, async () => {
    const id = await newPipeline();
    for (let i = 3; i < MAX_STAGES; i++) expect(await addStage(id, `Etap ${i}`, actor)).toMatchObject({ ok: true });
    expect(await addStage(id, "Jeden za dużo", actor)).toEqual({ ok: false, error: "too_many" });
  });

  it("a move into a stage racing its deletion never leaves a deal in an archived stage (SR-008, AC-9)", async () => {
    const id = await newPipeline();
    for (let round = 0; round < 5; round++) {
      await addStage(id, `Demo ${round}`, actor);
      const s = await stageIds(id);
      const demo = s[`Demo ${round}`];
      const busy = await newDeal(id, demo);
      const mover = await newDeal(id, s.Nowy);
      const [move, removal] = await Promise.all([moveDeal(mover, demo, actor), deleteStage(demo, s.Nowy, actor)]);
      expect(removal).toMatchObject({ ok: true, archived: true });
      expect([true, "stage_missing"]).toContain(move.ok || move.error);
      // Carried along when the move landed first, untouched otherwise.
      expect((await getDeal(mover))?.stageId).toBe(s.Nowy);
      expect((await getDeal(busy))?.stageId).toBe(s.Nowy);
      if (move.ok) expect((await lastChange(mover)).fromStageId).toBe(demo);
    }
    const stranded = await db
      .select({ id: deal.id })
      .from(deal)
      .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
      .where(isNotNull(pipelineStage.archivedAt));
    expect(stranded).toEqual([]);
    expect(await db.select().from(dealStageChange).where(eq(dealStageChange.actorId, actor))).not.toHaveLength(0);
  });
});
