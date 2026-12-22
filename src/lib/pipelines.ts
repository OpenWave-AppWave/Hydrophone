import { and, asc, count, eq, isNull, ne, sql } from "drizzle-orm";
import { cache } from "react";
import { deal, pipeline, pipelineStage } from "@/db/schema";
import { MAX_PIPELINES, MAX_STAGES, type StageKind, type StageOption } from "@/lib/crm-constants";
import { db } from "@/lib/db";
import { type Conn, isUniqueViolation, type Tx } from "@/lib/team";

/**
 * 008: pipelines and their stages, team data any member may change (FR-001). Every deal sits in an active stage of its
 * pipeline (the composite key in the schema); stages and pipelines history mentions are archived, never deleted
 * (SR-004). Management runs one change at a time per pipeline (row locks, see `lockPipeline`); moves of deals share-lock the target
 * stage, so a stage deletion and a move into it serialize (SR-008).
 */
type PipelineStage = StageOption & { deals: number };
type ActivePipeline = { id: string; name: string; stages: PipelineStage[] };
type PipelineError =
  | "not_found"
  | "name_taken"
  | "stage_missing"
  | "pipeline_missing"
  | "last_pipeline"
  | "last_open_stage"
  | "closed_stage_fixed"
  | "target_required"
  | "too_many"
  | "invalid";
export type PipelineResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: PipelineError };

// Open stages by position, then won, then lost (FR-002).
export const kindOrder = sql`case ${pipelineStage.kind} when 'open' then 0 when 'won' then 1 else 2 end`;

/** Active pipelines by position, each with its active stages in board order and how many deals each holds. */
export const activePipelines = cache(async (): Promise<ActivePipeline[]> => {
  const [pipes, stages] = await Promise.all([
    db.select({ id: pipeline.id, name: pipeline.name }).from(pipeline).where(isNull(pipeline.archivedAt)).orderBy(asc(pipeline.position), asc(pipeline.id)),
    db
      .select({ id: pipelineStage.id, name: pipelineStage.name, kind: pipelineStage.kind, pipelineId: pipelineStage.pipelineId, deals: count(deal.id) })
      .from(pipelineStage)
      .leftJoin(deal, eq(deal.stageId, pipelineStage.id))
      .where(isNull(pipelineStage.archivedAt))
      .groupBy(pipelineStage.id)
      .orderBy(kindOrder, asc(pipelineStage.position), asc(pipelineStage.id)),
  ]);
  return pipes.map((p) => ({ ...p, stages: stages.filter((s) => s.pipelineId === p.id) }));
});

type StageLabel = { name: string; kind: StageKind; pipelineName: string; archived: boolean; pipelineArchived: boolean; pipelineId: string };

/** Every stage, archived ones too, for history lines (FR-011). Small table: one query per render. */
export const stageLabels = cache(async (): Promise<Map<string, StageLabel>> => {
  const rows = await db
    .select({
      id: pipelineStage.id,
      name: pipelineStage.name,
      kind: pipelineStage.kind,
      archived: sql<boolean>`${pipelineStage.archivedAt} is not null`,
      pipelineId: pipeline.id,
      pipelineName: pipeline.name,
      pipelineArchived: sql<boolean>`${pipeline.archivedAt} is not null`,
    })
    .from(pipelineStage)
    .innerJoin(pipeline, eq(pipeline.id, pipelineStage.pipelineId))
    // Board order, so pickers built from it list stages as the board does.
    .orderBy(asc(pipeline.position), asc(pipeline.id), kindOrder, asc(pipelineStage.position));
  return new Map(rows.map(({ id, ...label }) => [id, label]));
});

/** The first open stage of the given active pipeline, else of the first active one (FR-008). */
export async function defaultStage(pipelineId?: string | null, conn: Conn = db): Promise<StageOption> {
  const [row] = await conn
    .select({ id: pipelineStage.id, name: pipelineStage.name, kind: pipelineStage.kind, pipelineId: pipelineStage.pipelineId })
    .from(pipelineStage)
    .innerJoin(pipeline, eq(pipeline.id, pipelineStage.pipelineId))
    .where(and(isNull(pipeline.archivedAt), isNull(pipelineStage.archivedAt), eq(pipelineStage.kind, "open")))
    // Compared as text: a malformed id simply matches nothing.
    .orderBy(sql`${pipeline.id}::text <> ${pipelineId ?? ""}`, asc(pipeline.position), asc(pipelineStage.position))
    .limit(1);
  // The last pipeline cannot be archived and keeps an open stage: there is always one.
  return row;
}

/**
 * Share-locks an active stage (of `pipelineId` when given) for a deal write, so it cannot be archived mid-move
 * (SR-001/008). Null: gone, archived or of another pipeline.
 */
export async function lockStage(tx: Tx, stageId: string, pipelineId?: string) {
  const [row] = await tx
    .select({ kind: pipelineStage.kind, pipelineId: pipelineStage.pipelineId })
    .from(pipelineStage)
    .where(and(eq(pipelineStage.id, stageId), isNull(pipelineStage.archivedAt), pipelineId ? eq(pipelineStage.pipelineId, pipelineId) : undefined))
    .for("share");
  return row ?? null;
}

// --- Management (US4, US5) ---

const fail = (error: PipelineError) => ({ ok: false, error }) as const;
const done = { ok: true } as const;

// The partial unique indexes on lower(name) decide, so two saves at once cannot both take a name (SR-005).
async function naming<R>(work: Promise<R>): Promise<R | { readonly ok: false; readonly error: "name_taken" }> {
  try {
    return await work;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "name_taken" } as const;
    throw error;
  }
}

// Changes to the list of pipelines (create, reorder, archive) run one at a time, so caps and positions hold.
const lockList = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('pipeline'))`);

/*
 * Lock modes: management takes `no key update` on the pipeline and on the stages it retires. That blocks a concurrent
 * management change and a move into a retiring stage (`for share` in lockStage), but not the key-share locks the
 * foreign keys of deal and history writes take, so a move out of the stage or a new deal never deadlocks with it.
 */
async function lockPipeline(tx: Tx, id: string) {
  const [row] = await tx.select({ id: pipeline.id }).from(pipeline).where(and(eq(pipeline.id, id), isNull(pipeline.archivedAt))).for("no key update");
  return row ?? null;
}

const activeStages = (tx: Tx, pipelineId: string, lockId?: string) =>
  tx
    .select({ id: pipelineStage.id, kind: pipelineStage.kind })
    .from(pipelineStage)
    .where(and(eq(pipelineStage.pipelineId, pipelineId), isNull(pipelineStage.archivedAt), lockId ? eq(pipelineStage.id, lockId) : undefined))
    .orderBy(asc(pipelineStage.position));
const retiring = (tx: Tx, pipelineId: string, id?: string) => activeStages(tx, pipelineId, id).for("no key update");

const stamp = (actorId: string) => ({ updatedById: actorId, updatedAt: new Date() });

/** `defaults`: the names of the first open, the won and the lost stage, in the member's language. */
export function createPipeline(actorId: string, name: string, defaults: { open: string; won: string; lost: string }): Promise<PipelineResult<{ id: string }>> {
  return naming(
    db.transaction(async (tx) => {
      await lockList(tx);
      const [s] = await tx
        .select({ active: count(), next: sql<number>`coalesce(max(${pipeline.position}) + 1, 0)`.mapWith(Number) })
        .from(pipeline)
        .where(isNull(pipeline.archivedAt));
      if (s.active >= MAX_PIPELINES) return fail("too_many");
      const [row] = await tx.insert(pipeline).values({ name, position: s.next, createdById: actorId, updatedById: actorId }).returning({ id: pipeline.id });
      await tx.insert(pipelineStage).values(
        (["open", "won", "lost"] as const).map((kind, position) => ({ pipelineId: row.id, name: defaults[kind], kind, position, createdById: actorId, updatedById: actorId })),
      );
      return { ok: true, id: row.id } as const;
    }),
  );
}

export async function renamePipeline(id: string, name: string, actorId: string): Promise<PipelineResult> {
  const rows = await naming(
    db
      .update(pipeline)
      .set({ name, ...stamp(actorId) })
      .where(and(eq(pipeline.id, id), isNull(pipeline.archivedAt)))
      .returning({ id: pipeline.id }),
  );
  if (!Array.isArray(rows)) return rows;
  return rows.length ? done : fail("not_found");
}

/** Same set as the active ids, in the new order (SR-005: anything else is `invalid`). */
const sameSet = (ids: string[], active: string[]) => ids.length === active.length && new Set(ids).size === ids.length && ids.every((id) => active.includes(id));

/** The whole list in its new order, so concurrent reorders end in one of the two orders, never a mix. */
export function reorderPipelines(ids: string[], actorId: string): Promise<PipelineResult> {
  return db.transaction(async (tx) => {
    await lockList(tx);
    const active = await tx.select({ id: pipeline.id }).from(pipeline).where(isNull(pipeline.archivedAt));
    if (!sameSet(ids, active.map((p) => p.id))) return fail("invalid");
    for (const [position, id] of ids.entries()) await tx.update(pipeline).set({ position, ...stamp(actorId) }).where(eq(pipeline.id, id));
    return done;
  });
}

/** A new open stage after the other open ones. */
export function addStage(pipelineId: string, name: string, actorId: string): Promise<PipelineResult<{ id: string }>> {
  return naming(
    db.transaction(async (tx) => {
      if (!(await lockPipeline(tx, pipelineId))) return fail("not_found");
      const [s] = await tx
        .select({ active: sql<number>`count(*) filter (where ${pipelineStage.archivedAt} is null)`.mapWith(Number), next: sql<number>`coalesce(max(${pipelineStage.position}) + 1, 0)`.mapWith(Number) })
        .from(pipelineStage)
        .where(eq(pipelineStage.pipelineId, pipelineId));
      if (s.active >= MAX_STAGES) return fail("too_many");
      const [row] = await tx.insert(pipelineStage).values({ pipelineId, name, kind: "open", position: s.next, createdById: actorId, updatedById: actorId }).returning({ id: pipelineStage.id });
      return { ok: true, id: row.id } as const;
    }),
  );
}

/** Any active stage, won and lost too: the kind stays, so closing and badges stay truthful (AC-3). */
export async function renameStage(id: string, name: string, actorId: string): Promise<PipelineResult> {
  const rows = await naming(
    db
      .update(pipelineStage)
      .set({ name, ...stamp(actorId) })
      .where(and(eq(pipelineStage.id, id), isNull(pipelineStage.archivedAt)))
      .returning({ id: pipelineStage.id }),
  );
  if (!Array.isArray(rows)) return rows;
  return rows.length ? done : fail("not_found");
}

/** The pipeline's active open stages in their new order; won and lost stay last (FR-002). */
export function reorderStages(pipelineId: string, ids: string[], actorId: string): Promise<PipelineResult> {
  return db.transaction(async (tx) => {
    if (!(await lockPipeline(tx, pipelineId))) return fail("not_found");
    const open = (await activeStages(tx, pipelineId)).filter((s) => s.kind === "open");
    if (!sameSet(ids, open.map((s) => s.id))) return fail("invalid");
    for (const [position, id] of ids.entries()) await tx.update(pipelineStage).set({ position, ...stamp(actorId) }).where(eq(pipelineStage.id, id));
    return done;
  });
}

/**
 * Moves every deal of the `from` stages to the paired `to` stage of `pipelineId`, one history row each (SR-003).
 * Closing follows the target's kind (FR-004): open clears, the same closed kind keeps the closed date and lost reason,
 * another closed kind closes now. Returns how many deals moved.
 */
async function moveDeals(tx: Tx, actorId: string, pairs: { from: string; to: string }[], pipelineId: string) {
  if (!pairs.length) return 0;
  const map = sql.join(
    pairs.map((p) => sql`(${p.from}::uuid, ${p.to}::uuid)`),
    sql`, `,
  );
  const result = await tx.execute(sql`
    with m(from_id, to_id) as (values ${map}),
    moved as (
      update ${deal} d set stage_id = m.to_id, pipeline_id = ${pipelineId}::uuid,
        closed_at = case when t.kind = 'open' then null when t.kind = f.kind then d.closed_at else now() end,
        lost_reason = case when t.kind = 'lost' then d.lost_reason end,
        updated_at = now()
      from m join ${pipelineStage} f on f.id = m.from_id join ${pipelineStage} t on t.id = m.to_id
      where d.stage_id = m.from_id
      returning d.id, m.from_id, m.to_id)
    insert into deal_stage_change (deal_id, from_stage_id, to_stage_id, actor_id, created_at)
    select id, from_id, to_id, ${actorId}, clock_timestamp() from moved`);
  return result.rowCount ?? 0;
}

// A stage that history (stage changes or voice changes) mentions is archived; one nobody ever used is deleted (FR-009).
const mentioned = (id: string) =>
  sql`(exists (select 1 from deal_stage_change where from_stage_id = ${id}::uuid or to_stage_id = ${id}::uuid)
    or exists (select 1 from voice_change where field = 'stageId' and (before #>> '{}' = ${id}::text or after #>> '{}' = ${id}::text)))`;

async function retire(tx: Tx, id: string, actorId: string) {
  const [archived] = await tx
    .update(pipelineStage)
    .set({ archivedAt: new Date(), ...stamp(actorId) })
    .where(and(eq(pipelineStage.id, id), mentioned(id)))
    .returning({ id: pipelineStage.id });
  if (!archived) await tx.delete(pipelineStage).where(eq(pipelineStage.id, id));
  return Boolean(archived);
}

/**
 * Deletes an open stage (FR-009): its deals first move to `targetId` (an active stage of the same pipeline, required
 * when it holds deals), in one transaction with the stage row locked, so a concurrent move into it either lands first
 * and is carried along, or finds the stage gone (`stage_missing`).
 */
export function deleteStage(id: string, targetId: string | null, actorId: string): Promise<PipelineResult<{ moved: number; archived: boolean }>> {
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ pipelineId: pipelineStage.pipelineId }).from(pipelineStage).where(and(eq(pipelineStage.id, id), isNull(pipelineStage.archivedAt)));
    if (!found || !(await lockPipeline(tx, found.pipelineId))) return fail("not_found");
    const [stage] = await retiring(tx, found.pipelineId, id);
    if (!stage) return fail("not_found");
    const stages = await activeStages(tx, found.pipelineId);
    if (stage.kind !== "open") return fail("closed_stage_fixed");
    if (stages.filter((s) => s.kind === "open").length <= 1) return fail("last_open_stage");
    const [{ held }] = await tx.select({ held: count() }).from(deal).where(eq(deal.stageId, id));
    let moved = 0;
    if (held) {
      if (!targetId) return fail("target_required");
      if (targetId === id || !stages.some((s) => s.id === targetId)) return fail("stage_missing");
      moved = await moveDeals(tx, actorId, [{ from: id, to: targetId }], found.pipelineId);
    }
    return { ok: true, moved, archived: await retire(tx, id, actorId) } as const;
  });
}

/**
 * Archives a pipeline (FR-010): open deals move to `targetStageId` (an open stage of the active pipeline `targetId`),
 * won and lost deals to its won and lost stages keeping their closed dates and reasons, each with a history row. Its
 * stages are retired like deleted ones; the pipeline itself is deleted when none of them had to be archived.
 */
export function archivePipeline(id: string, target: { pipelineId: string; stageId: string } | null, actorId: string, conn: Conn = db): Promise<PipelineResult<{ moved: number }>> {
  return conn.transaction(async (tx) => {
    await lockList(tx);
    if (!(await lockPipeline(tx, id))) return fail("not_found");
    const [{ others }] = await tx.select({ others: count() }).from(pipeline).where(and(isNull(pipeline.archivedAt), ne(pipeline.id, id)));
    if (!others) return fail("last_pipeline");
    const stages = await retiring(tx, id);
    const [{ held }] = await tx.select({ held: count() }).from(deal).where(eq(deal.pipelineId, id));
    let moved = 0;
    if (held) {
      if (!target) return fail("target_required");
      if (target.pipelineId === id || !(await lockPipeline(tx, target.pipelineId))) return fail("pipeline_missing");
      const into = await activeStages(tx, target.pipelineId);
      const to = { open: target.stageId, won: into.find((s) => s.kind === "won")?.id, lost: into.find((s) => s.kind === "lost")?.id };
      if (!into.some((s) => s.id === target.stageId && s.kind === "open") || !to.won || !to.lost) return fail("stage_missing");
      moved = await moveDeals(
        tx,
        actorId,
        stages.map((s) => ({ from: s.id, to: to[s.kind]! })),
        target.pipelineId,
      );
    }
    for (const s of stages) await retire(tx, s.id, actorId);
    // Any stage left (archived now or before) still names this pipeline in history.
    const [{ kept }] = await tx.select({ kept: count() }).from(pipelineStage).where(eq(pipelineStage.pipelineId, id));
    if (kept) await tx.update(pipeline).set({ archivedAt: new Date(), ...stamp(actorId) }).where(eq(pipeline.id, id));
    else await tx.delete(pipeline).where(eq(pipeline.id, id));
    return { ok: true, moved } as const;
  });
}
