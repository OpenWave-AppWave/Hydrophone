import { and, count, desc, eq, gt, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { company, deal, dealStageChange, person, pipeline, pipelineStage, user, voiceChange } from "@/db/schema";
import type { StageKind } from "@/lib/crm-constants";
import type { DealInput } from "@/lib/crm-input";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import type { Subject } from "@/lib/queue";
import { deleteWithVoiceFiles, forgetInProposals, listNotes } from "@/lib/notes";
import { type ListOptions, PAGE_SIZE } from "@/lib/people";
import { logoHash } from "@/lib/logo/store";
import { lockStage } from "@/lib/pipelines";
import { actorIsActive, type Conn, isForeignKeyViolation, type Tx } from "@/lib/team";
import { deleteDoneTasks } from "@/lib/tasks";

/** Won and Lost columns of the board show deals closed this recently; older ones are in the list. */
const BOARD_CLOSED_DAYS = 30;

type DealError = "not_found" | "changed" | "company_missing" | "person_missing" | "person_not_in_company" | "owner_inactive" | "stage_missing";
export type DealResult = { ok: true; id: string } | { ok: false; error: DealError };

const columns = {
  id: deal.id,
  title: deal.title,
  amountMinor: deal.amountMinor,
  currency: deal.currency,
  pipelineId: deal.pipelineId,
  pipelineName: pipeline.name,
  stageId: deal.stageId,
  stageName: pipelineStage.name,
  stageKind: pipelineStage.kind,
  ownerId: deal.ownerId,
  ownerName: user.name,
  companyId: deal.companyId,
  companyName: company.name,
  personId: deal.personId,
  personFirstName: person.firstName,
  personLastName: person.lastName,
  expectedClose: deal.expectedClose,
  closedAt: deal.closedAt,
  lostReason: deal.lostReason,
  createdAt: deal.createdAt,
  updatedAt: deal.updatedAt,
  custom: deal.custom,
};

const joined = (where: SQL | undefined) =>
  db
    .select(columns)
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .where(where);

// What a view's filter may name: the deal and its stage, pipeline, company, person and owner (009).
const matching = (where: SQL | undefined) =>
  db
    .select({
      id: deal.id,
      stageId: deal.stageId,
      currency: deal.currency,
      amountMinor: deal.amountMinor,
      rank: sql<number>`row_number() over (partition by ${deal.stageId} order by ${deal.updatedAt} desc, ${deal.id} desc)`.as("rank"),
    })
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .where(where)
    .as("matching");

/**
 * Every pipeline, by the view's `orderBy` (default: newest changes first); `q` matches the title or the company name,
 * `where` is the view's compiled filter (009).
 */
export async function listDeals({ q, page = 1, where, orderBy }: ListOptions) {
  const pattern = q && escapeLike(q);
  const all = and(pattern ? or(ilike(deal.title, pattern), ilike(company.name, pattern)) : undefined, where);
  const found = matching(all);
  const [rows, [{ total }]] = await Promise.all([
    joined(all)
      .orderBy(...(orderBy ?? [desc(deal.updatedAt), desc(deal.id)]))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(found),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** Cards per board column; the column header still counts and sums every deal of the stage (T026a). */
export const BOARD_COLUMN_CAP = 50;

/**
 * One pipeline's open deals plus those closed in the last 30 days that match the view's `where`, newest changes first,
 * at most 50 per stage; `stats` counts and sums (per currency, minor units) every matching deal per stage.
 */
export async function boardDeals({ pipelineId, where }: { pipelineId: string; where?: SQL }) {
  const recent = sql`now() - make_interval(days => ${BOARD_CLOSED_DAYS})`;
  const found = matching(and(eq(deal.pipelineId, pipelineId), or(eq(pipelineStage.kind, "open"), gt(deal.closedAt, recent)), where));
  const [deals, stats] = await Promise.all([
    joined(inArray(deal.id, db.select({ id: found.id }).from(found).where(lte(found.rank, BOARD_COLUMN_CAP)))).orderBy(desc(deal.updatedAt), desc(deal.id)),
    db
      .select({ stageId: found.stageId, currency: found.currency, count: count(), sum: sql<number>`coalesce(sum(${found.amountMinor}), 0)`.mapWith(Number), priced: count(found.amountMinor) })
      .from(found)
      .groupBy(found.stageId, found.currency),
  ]);
  return { deals, stats };
}

export type DealRow = Awaited<ReturnType<typeof boardDeals>>["deals"][number];
export type StageStat = Awaited<ReturnType<typeof boardDeals>>["stats"][number];

export async function getDeal(id: string) {
  const [row] = await db
    .select({ ...columns, companyLogo: logoHash })
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .where(eq(deal.id, id));
  return row ?? null;
}

/** For the person and company pages, newest changes first. */
export function dealsFor(parent: { personId: string } | { companyId: string }) {
  return db
    .select({ id: deal.id, title: deal.title, pipelineName: pipeline.name, stageName: pipelineStage.name, stageKind: pipelineStage.kind, pipelineId: deal.pipelineId, stageId: deal.stageId, amountMinor: deal.amountMinor, currency: deal.currency })
    .from(deal)
    .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
    .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
    .where("personId" in parent ? eq(deal.personId, parent.personId) : eq(deal.companyId, parent.companyId))
    .orderBy(desc(deal.updatedAt), desc(deal.id));
}

/** Stage changes with who made them, newest first; names come from `stageLabels()` (archived stages too). */
export function stageChanges(dealId: string) {
  return db
    .select({ id: dealStageChange.id, fromStageId: dealStageChange.fromStageId, toStageId: dealStageChange.toStageId, actorId: dealStageChange.actorId, actorName: user.name, originKind: dealStageChange.originKind, originName: dealStageChange.originName, createdAt: dealStageChange.createdAt })
    .from(dealStageChange)
    .leftJoin(user, eq(user.id, dealStageChange.actorId))
    .where(eq(dealStageChange.dealId, dealId))
    .orderBy(desc(dealStageChange.createdAt), desc(dealStageChange.id));
}

/** Notes and stage changes on one list, newest first. */
export async function dealTimeline(dealId: string) {
  const [notes, changes] = await Promise.all([listNotes({ dealId }), stageChanges(dealId)]);
  return [...notes, ...changes.map((c) => ({ kind: "stage" as const, ...c }))].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
}

// Taken after the row lock, so the history orders as the moves really happened (now() is the transaction start).
const afterLock = sql<Date>`clock_timestamp()`;

/** Won/Lost set the closed date (and Lost its reason), an open stage clears both (FR-004: by kind, never by name). */
const closing = (kind: StageKind, lostReason: string | null) => ({
  closedAt: kind === "open" ? null : new Date(),
  lostReason: kind === "lost" ? lostReason : null,
});

// The person must work at the picked company; locked so a concurrent move to another company cannot slip past.
async function checkLinks(tx: Tx, input: Pick<DealInput, "companyId" | "personId" | "ownerId">, keepOwner: string | null): Promise<DealError | null> {
  if (input.personId) {
    const [found] = await tx.select({ companyId: person.companyId }).from(person).where(eq(person.id, input.personId)).for("share");
    if (!found) return "person_missing";
    if (input.companyId && found.companyId !== input.companyId) return "person_not_in_company";
  }
  // A deactivated owner may stay on a deal, but nobody can be made its new owner.
  if (input.ownerId && input.ownerId !== keepOwner && !(await actorIsActive(tx, input.ownerId))) return "owner_inactive";
  return null;
}

// The callers set lostReason and closedAt from the stage (`closing`).
const fields = ({ amount, ...rest }: DealInput) => ({ ...rest, amountMinor: amount });

async function saved(work: () => Promise<DealResult>): Promise<DealResult> {
  try {
    return await work();
  } catch (error) {
    if (isForeignKeyViolation(error)) return { ok: false, error: "company_missing" };
    throw error;
  }
}

/** `custom`: the form's custom values; without it the stored ones stay untouched. */
export function createDeal(actor: Actor, input: DealInput, conn: Conn = db, custom?: CustomValues) {
  return saved(() =>
    conn.transaction(async (tx): Promise<DealResult> => {
      const stage = await lockStage(tx, input.stageId, input.pipelineId);
      if (!stage) return { ok: false, error: "stage_missing" };
      const problem = await checkLinks(tx, input, null);
      if (problem) return { ok: false, error: problem };
      const [row] = await tx
        .insert(deal)
        .values({ ...fields(input), ...closing(stage.kind, input.lostReason), createdById: memberOf(actor) })
        .returning({ id: deal.id });
      await tx.insert(dealStageChange).values({ dealId: row.id, fromStageId: null, toStageId: input.stageId, actorId: memberOf(actor), ...originOf(actor) });
      if (custom) await saveCustom(tx, "deal", row.id, custom);
      return { ok: true, id: row.id };
    }),
  );
}

/**
 * Saves the form; a different stage, of this or another pipeline (FR-007), is recorded like a move. `loadedStageId`:
 * the stage the form was opened with, so a save cannot silently revert someone else's move.
 */
export function updateDeal(id: string, actor: Actor, input: DealInput, loadedStageId: string, conn: Conn = db, custom?: CustomValues) {
  return saved(() =>
    conn.transaction(async (tx): Promise<DealResult> => {
      // The stage before the deal, in the order a stage deletion takes them (no deadlock).
      const stage = await lockStage(tx, input.stageId, input.pipelineId);
      const [current] = await tx.select({ stageId: deal.stageId, ownerId: deal.ownerId, closedAt: deal.closedAt }).from(deal).where(eq(deal.id, id)).for("update");
      if (!current) return { ok: false, error: "not_found" };
      if (current.stageId !== loadedStageId) return { ok: false, error: "changed" };
      if (!stage) return { ok: false, error: "stage_missing" };
      const problem = await checkLinks(tx, input, current.ownerId);
      if (problem) return { ok: false, error: problem };
      const moved = current.stageId !== input.stageId;
      const close = closing(stage.kind, input.lostReason);
      await tx
        .update(deal)
        .set({ ...fields(input), lostReason: close.lostReason, closedAt: moved ? close.closedAt : current.closedAt, updatedAt: new Date() })
        .where(eq(deal.id, id));
      if (moved) await tx.insert(dealStageChange).values({ dealId: id, fromStageId: current.stageId, toStageId: input.stageId, actorId: memberOf(actor), ...originOf(actor), createdAt: afterLock });
      if (custom) await saveCustom(tx, "deal", id, custom);
      return { ok: true, id };
    }),
  );
}

/** What a move replaced (stage ids), so Undo can put it back exactly (closed date, lost reason). */
export type MoveUndo = { from: string; to: string; closedAt: string | null; lostReason: string | null };

/**
 * Moves a deal within its pipeline (FR-005) and records the change, in one transaction with the row locked, so
 * concurrent moves serialize and each records its own from-stage. Same stage: nothing happens. A stage of another
 * pipeline or an archived one is `stage_missing`. `undo`: refuse unless the deal is still in `undo.to` and `undo.from`
 * is still active in its pipeline (SR-009), then restore `undo.from` with its old closed date and lost reason. `conn`: an
 * outer transaction (014: one confirm writes several records together); this one becomes a savepoint in it.
 */
export async function moveDeal(id: string, stageId: string, actor: Actor, { lostReason = null, undo, conn = db }: { lostReason?: string | null; undo?: MoveUndo; conn?: Conn } = {}) {
  return conn.transaction(async (tx) => {
    const stage = await lockStage(tx, stageId);
    const [current] = await tx.select({ stageId: deal.stageId, pipelineId: deal.pipelineId, closedAt: deal.closedAt, lostReason: deal.lostReason }).from(deal).where(eq(deal.id, id)).for("update");
    if (!current) return { ok: false, error: "not_found" } as const;
    if (undo && (current.stageId !== undo.to || stageId !== undo.from)) return { ok: false, error: "changed" } as const;
    if (!stage || stage.pipelineId !== current.pipelineId) return { ok: false, error: undo ? "changed" : "stage_missing" } as const;
    const replaced: MoveUndo = { from: current.stageId, to: stageId, closedAt: current.closedAt?.toISOString() ?? null, lostReason: current.lostReason };
    if (current.stageId === stageId) return { ok: true, undo: replaced } as const;
    const values = undo ? { closedAt: undo.closedAt ? new Date(undo.closedAt) : null, lostReason: undo.lostReason } : closing(stage.kind, lostReason);
    await tx
      .update(deal)
      .set({ stageId, ...values, updatedAt: new Date() })
      .where(eq(deal.id, id));
    await tx.insert(dealStageChange).values({ dealId: id, fromStageId: current.stageId, toStageId: stageId, actorId: memberOf(actor), ...originOf(actor), createdAt: afterLock });
    return { ok: true, undo: replaced } as const;
  });
}

/** Final; its notes, stage history and done tasks go with it, open tasks stay unlinked. `purged` collects the analyses that cited the deal's notes (012), for the caller to queue. */
export function deleteDeal(id: string, purged?: Subject[]) {
  return deleteWithVoiceFiles({ dealId: id }, async (tx) => {
    await deleteDoneTasks(tx, { dealId: id });
    const rows = await tx.delete(deal).where(eq(deal.id, id)).returning({ id: deal.id });
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    await forgetInProposals(tx, id);
    return rows.length > 0;
  }, purged);
}

/** For the Deals page's first-run empty state. */
export const dealCount = () => db.$count(deal);

/** For the Voice inbox's assign select. shortcut: every deal in one native select; a search field once there are thousands. */
export function dealOptions() {
  return db.select({ id: deal.id, title: deal.title }).from(deal).orderBy(sql`lower(${deal.title})`);
}
