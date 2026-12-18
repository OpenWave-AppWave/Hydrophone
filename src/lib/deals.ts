import { and, count, desc, eq, gt, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { company, deal, dealStageChange, person, user, voiceChange } from "@/db/schema";
import { DEAL_STAGES, type Stage } from "@/lib/crm-constants";
import type { DealInput } from "@/lib/crm-input";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { escapeLike } from "@/lib/like";
import { deleteWithVoiceFiles, listNotes } from "@/lib/notes";
import { PAGE_SIZE } from "@/lib/people";
import { actorIsActive, type Conn, isForeignKeyViolation, type Tx } from "@/lib/team";
import { deleteDoneTasks } from "@/lib/tasks";

const CLOSED_STAGES: readonly Stage[] = ["won", "lost"];
const OPEN_STAGES = DEAL_STAGES.filter((s) => !CLOSED_STAGES.includes(s));
/** Won and Lost columns of the board show deals closed this recently; older ones are in the list. */
const BOARD_CLOSED_DAYS = 30;

type DealError = "not_found" | "changed" | "company_missing" | "person_missing" | "person_not_in_company" | "owner_inactive";
export type DealResult = { ok: true; id: string } | { ok: false; error: DealError };

const columns = {
  id: deal.id,
  title: deal.title,
  amountMinor: deal.amountMinor,
  currency: deal.currency,
  stage: deal.stage,
  ownerId: deal.ownerId,
  ownerName: user.name,
  companyId: deal.companyId,
  companyName: company.name,
  personId: deal.personId,
  personFirstName: person.firstName,
  personLastName: person.lastName,
  expectedClose: deal.expectedClose,
  closedAt: deal.closedAt,
  updatedAt: deal.updatedAt,
};

const joined = (where: SQL | undefined) =>
  db
    .select(columns)
    .from(deal)
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .where(where);

/** Newest changes first; `q` matches the title or the company name; `ownerId` narrows to one member's deals. */
export async function listDeals({ q, stage, ownerId, page = 1 }: { q?: string; stage?: Stage; ownerId?: string; page?: number }) {
  const pattern = q && escapeLike(q);
  const where = and(
    pattern ? or(ilike(deal.title, pattern), ilike(company.name, pattern)) : undefined,
    stage ? eq(deal.stage, stage) : undefined,
    ownerId ? eq(deal.ownerId, ownerId) : undefined,
  );
  const [rows, [{ total }]] = await Promise.all([
    joined(where)
      .orderBy(desc(deal.updatedAt), desc(deal.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(deal).leftJoin(company, eq(company.id, deal.companyId)).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/**
 * Every open deal plus those closed in the last 30 days, newest changes first; the board sums the cards per stage and
 * currency. shortcut: no limit (fine for a small team's few hundred open deals); page columns if that grows.
 */
export function boardDeals({ ownerId }: { ownerId?: string }) {
  const recent = sql`now() - make_interval(days => ${BOARD_CLOSED_DAYS})`;
  return joined(and(or(inArray(deal.stage, OPEN_STAGES), gt(deal.closedAt, recent)), ownerId ? eq(deal.ownerId, ownerId) : undefined)).orderBy(
    desc(deal.updatedAt),
    desc(deal.id),
  );
}

export type DealRow = Awaited<ReturnType<typeof boardDeals>>[number];

export async function getDeal(id: string) {
  const [row] = await db
    .select({ ...columns, lostReason: deal.lostReason, custom: deal.custom, createdAt: deal.createdAt })
    .from(deal)
    .leftJoin(company, eq(company.id, deal.companyId))
    .leftJoin(person, eq(person.id, deal.personId))
    .leftJoin(user, eq(user.id, deal.ownerId))
    .where(eq(deal.id, id));
  return row ?? null;
}

/** For the person and company pages, newest changes first. */
export function dealsFor(parent: { personId: string } | { companyId: string }) {
  return db
    .select({ id: deal.id, title: deal.title, stage: deal.stage, amountMinor: deal.amountMinor, currency: deal.currency })
    .from(deal)
    .where("personId" in parent ? eq(deal.personId, parent.personId) : eq(deal.companyId, parent.companyId))
    .orderBy(desc(deal.updatedAt), desc(deal.id));
}

/** Stage changes with who made them, newest first. */
export function stageChanges(dealId: string) {
  return db
    .select({ id: dealStageChange.id, fromStage: dealStageChange.fromStage, toStage: dealStageChange.toStage, actorId: dealStageChange.actorId, actorName: user.name, createdAt: dealStageChange.createdAt })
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

/** Won/Lost set the closed date (and Lost its reason), an open stage clears both. */
const closing = (stage: Stage, lostReason: string | null) => ({
  closedAt: CLOSED_STAGES.includes(stage) ? new Date() : null,
  lostReason: stage === "lost" ? lostReason : null,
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
export function createDeal(actorId: string, input: DealInput, conn: Conn = db, custom?: CustomValues) {
  return saved(() =>
    conn.transaction(async (tx): Promise<DealResult> => {
      const problem = await checkLinks(tx, input, null);
      if (problem) return { ok: false, error: problem };
      const [row] = await tx
        .insert(deal)
        .values({ ...fields(input), ...closing(input.stage, input.lostReason), createdById: actorId })
        .returning({ id: deal.id });
      await tx.insert(dealStageChange).values({ dealId: row.id, fromStage: null, toStage: input.stage, actorId });
      if (custom) await saveCustom(tx, "deal", row.id, custom);
      return { ok: true, id: row.id };
    }),
  );
}

/** Saves the form; a different stage is recorded like a move. `loadedStage`: the stage the form was opened with, so a
 * save cannot silently revert someone else's move. */
export function updateDeal(id: string, actorId: string, input: DealInput, loadedStage: Stage, conn: Conn = db, custom?: CustomValues) {
  return saved(() =>
    conn.transaction(async (tx): Promise<DealResult> => {
      const [current] = await tx.select({ stage: deal.stage, ownerId: deal.ownerId, closedAt: deal.closedAt }).from(deal).where(eq(deal.id, id)).for("update");
      if (!current) return { ok: false, error: "not_found" };
      if (current.stage !== loadedStage) return { ok: false, error: "changed" };
      const problem = await checkLinks(tx, input, current.ownerId);
      if (problem) return { ok: false, error: problem };
      const moved = current.stage !== input.stage;
      const close = closing(input.stage, input.lostReason);
      await tx
        .update(deal)
        .set({ ...fields(input), lostReason: close.lostReason, closedAt: moved ? close.closedAt : current.closedAt, updatedAt: new Date() })
        .where(eq(deal.id, id));
      if (moved) await tx.insert(dealStageChange).values({ dealId: id, fromStage: current.stage, toStage: input.stage, actorId, createdAt: afterLock });
      if (custom) await saveCustom(tx, "deal", id, custom);
      return { ok: true, id };
    }),
  );
}

/** What a move replaced, so Undo can put it back exactly (closed date, lost reason). */
export type MoveUndo = { from: Stage; to: Stage; closedAt: string | null; lostReason: string | null };

/**
 * Moves a deal and records the change, in one transaction with the row locked, so concurrent moves serialize and each
 * records its own from-stage. Same stage: nothing happens. `undo`: refuse unless the deal is still in `undo.to`, then
 * restore `undo.from` with its old closed date and lost reason.
 */
export async function moveDeal(id: string, stage: Stage, actorId: string, { lostReason = null, undo }: { lostReason?: string | null; undo?: MoveUndo } = {}) {
  return db.transaction(async (tx) => {
    const [current] = await tx.select({ stage: deal.stage, closedAt: deal.closedAt, lostReason: deal.lostReason }).from(deal).where(eq(deal.id, id)).for("update");
    if (!current) return { ok: false, error: "not_found" } as const;
    if (undo && (current.stage !== undo.to || stage !== undo.from)) return { ok: false, error: "changed" } as const;
    const replaced: MoveUndo = { from: current.stage, to: stage, closedAt: current.closedAt?.toISOString() ?? null, lostReason: current.lostReason };
    if (current.stage === stage) return { ok: true, undo: replaced } as const;
    const values = undo ? { closedAt: undo.closedAt ? new Date(undo.closedAt) : null, lostReason: undo.lostReason } : closing(stage, lostReason);
    await tx
      .update(deal)
      .set({ stage, ...values, updatedAt: new Date() })
      .where(eq(deal.id, id));
    await tx.insert(dealStageChange).values({ dealId: id, fromStage: current.stage, toStage: stage, actorId, createdAt: afterLock });
    return { ok: true, undo: replaced } as const;
  });
}

/** Final; its notes, stage history and done tasks go with it, open tasks stay unlinked. */
export function deleteDeal(id: string) {
  return deleteWithVoiceFiles({ dealId: id }, async (tx) => {
    await deleteDoneTasks(tx, { dealId: id });
    const rows = await tx.delete(deal).where(eq(deal.id, id)).returning({ id: deal.id });
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    return rows.length > 0;
  });
}

/** For the Deals page's first-run empty state. */
export const dealCount = () => db.$count(deal);

/** For the Voice inbox's assign select. shortcut: every deal in one native select; a search field once there are thousands. */
export function dealOptions() {
  return db.select({ id: deal.id, title: deal.title }).from(deal).orderBy(sql`lower(${deal.title})`);
}
