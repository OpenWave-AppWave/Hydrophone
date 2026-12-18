import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { savedView, savedViewDefault, user } from "@/db/schema";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { isUniqueViolation, type Tx } from "@/lib/team";
import { type ViewConfig, type ViewEntity, viewConfig } from "@/lib/views/config";

/**
 * 009: saved views and members' defaults (FR-006…FR-010, FR-014). Every query carries the list and the visibility
 * rule `shared or owner = me` in its own `where` (SR-003): a view the member may not see behaves exactly like a missing
 * one. Authorship comes only from the caller's session (SR-004).
 */
export type ViewError = "view_not_found" | "view_changed" | "view_name_taken" | "view_limit";
export type ViewResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: ViewError };
/** SR-006: per member and list, and per list. */
export const MAX_PERSONAL = 50;
export const MAX_SHARED = 100;
const UNDO_SECONDS = 60;
const UNDO_AAD = "saved_view:undo";

const fail = (error: ViewError) => ({ ok: false, error }) as const;
const visible = (userId: string) => or(eq(savedView.shared, true), eq(savedView.ownerId, userId));
const updater = alias(user, "updater");

/** The picker: personal views first, then shared, each by name; with who changed it last and whether it is my default. */
export function listViews(entity: ViewEntity, userId: string) {
  return db
    .select({
      id: savedView.id,
      name: savedView.name,
      shared: savedView.shared,
      ownerId: savedView.ownerId,
      config: savedView.config,
      updatedAt: savedView.updatedAt,
      updatedByName: updater.name,
      isDefault: sql<boolean>`${savedViewDefault.viewId} is not null`,
    })
    .from(savedView)
    .leftJoin(updater, eq(updater.id, savedView.updatedById))
    .leftJoin(savedViewDefault, and(eq(savedViewDefault.viewId, savedView.id), eq(savedViewDefault.userId, userId), eq(savedViewDefault.entity, entity)))
    .where(and(eq(savedView.entity, entity), visible(userId)))
    .orderBy(asc(savedView.shared), asc(sql`lower(${savedView.name})`), asc(savedView.id));
}
export type ViewRow = Awaited<ReturnType<typeof listViews>>[number];

export async function getVisibleView(userId: string, entity: ViewEntity, id: string) {
  const [row] = await db
    .select()
    .from(savedView)
    .where(and(eq(savedView.id, id), eq(savedView.entity, entity), visible(userId)));
  return row ?? null;
}

// Creates and sharing in one list run one at a time, so the caps hold under concurrent requests.
const lockList = (tx: Tx, entity: ViewEntity) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('saved_view'), hashtext(${entity}))`);

async function overCap(tx: Tx, entity: ViewEntity, userId: string, shared: boolean) {
  const count = await tx.$count(savedView, and(eq(savedView.entity, entity), shared ? eq(savedView.shared, true) : and(eq(savedView.shared, false), eq(savedView.ownerId, userId))));
  return count >= (shared ? MAX_SHARED : MAX_PERSONAL);
}

// The partial unique indexes decide names (FR-009), so two saves at once cannot both take one.
async function named<R>(work: Promise<R>): Promise<R | { readonly ok: false; readonly error: ViewError }> {
  try {
    return await work;
  } catch (error) {
    if (isUniqueViolation(error)) return fail("view_name_taken");
    throw error;
  }
}

export type ViewInput = { entity: ViewEntity; name: string; shared: boolean; config: ViewConfig };

export function createView(userId: string, input: ViewInput): Promise<ViewResult<{ id: string }>> {
  return named(
    db.transaction(async (tx) => {
      await lockList(tx, input.entity);
      if (await overCap(tx, input.entity, userId, input.shared)) return fail("view_limit");
      const now = new Date();
      const [row] = await tx
        .insert(savedView)
        .values({ ...input, ownerId: userId, updatedById: userId, createdAt: now, updatedAt: now })
        .returning({ id: savedView.id });
      return { ok: true, id: row.id } as const;
    }),
  );
}

/**
 * Changes a view the member sees, only if nobody changed it since `updatedAt` (FR-008). Only the owner makes a shared
 * view personal again (FR-006); for anyone else that view "does not exist".
 */
export function updateView(userId: string, entity: ViewEntity, id: string, updatedAt: Date, patch: { name?: string; config?: ViewConfig; shared?: boolean }): Promise<ViewResult<{ updatedAt: Date }>> {
  return named(
    db.transaction(async (tx) => {
      if (patch.shared !== undefined) await lockList(tx, entity);
      const [current] = await tx
        .select({ shared: savedView.shared, ownerId: savedView.ownerId, updatedAt: savedView.updatedAt })
        .from(savedView)
        .where(and(eq(savedView.id, id), eq(savedView.entity, entity), visible(userId)))
        .for("update");
      if (!current || (current.shared && patch.shared === false && current.ownerId !== userId)) return fail("view_not_found");
      if (current.updatedAt.getTime() !== updatedAt.getTime()) return fail("view_changed");
      if (patch.shared === true && !current.shared && (await overCap(tx, entity, userId, true))) return fail("view_limit");
      // Millisecond stamps (what the browser keeps), always moving forward so each save is a new token.
      const next = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
      await tx
        .update(savedView)
        .set({ ...patch, updatedAt: next, updatedById: userId })
        .where(eq(savedView.id, id));
      return { ok: true, updatedAt: next } as const;
    }),
  );
}

const undoToken = z.object({
  exp: z.number(),
  row: z.object({
    id: z.uuid(),
    entity: z.enum(["person", "company", "deal", "task"]),
    name: z.string(),
    ownerId: z.string(),
    shared: z.boolean(),
    config: viewConfig,
    createdAt: z.coerce.date(),
    updatedAt: z.coerce.date(),
    updatedById: z.string().nullable(),
  }),
  defaults: z.array(z.string()),
});

/**
 * Deletes a view the member sees; the token restores it with the same id, owner, stamps and the defaults that pointed
 * to it (FR-014). Encrypted and bound to its purpose, so its authorship cannot be changed by the client (SR-004).
 */
export async function deleteView(userId: string, entity: ViewEntity, id: string): Promise<ViewResult<{ token: string }>> {
  return db.transaction(async (tx) => {
    const defaults = await tx.select({ userId: savedViewDefault.userId }).from(savedViewDefault).where(eq(savedViewDefault.viewId, id));
    const [row] = await tx
      .delete(savedView)
      .where(and(eq(savedView.id, id), eq(savedView.entity, entity), visible(userId)))
      .returning();
    if (!row) return fail("view_not_found");
    const token = encryptSecret(JSON.stringify({ exp: Date.now() + UNDO_SECONDS * 1000, row, defaults: defaults.map((d) => d.userId) }), UNDO_AAD);
    return { ok: true, token };
  });
}

/** Undo of `deleteView`: a personal view only by its owner; refused once expired or when the token was tampered with. */
export async function restoreView(userId: string, token: string): Promise<ViewResult<{ id: string; entity: ViewEntity }>> {
  let parsed;
  try {
    parsed = undoToken.safeParse(JSON.parse(decryptSecret(token, UNDO_AAD)));
  } catch {
    return fail("view_not_found");
  }
  if (!parsed.success || parsed.data.exp < Date.now()) return fail("view_not_found");
  const { row, defaults } = parsed.data;
  if (!row.shared && row.ownerId !== userId) return fail("view_not_found");
  return named(
    db.transaction(async (tx) => {
      const back = await tx.insert(savedView).values(row).onConflictDoNothing({ target: savedView.id }).returning({ id: savedView.id });
      if (!back.length) return fail("view_not_found");
      // Members who picked another default meanwhile keep it.
      if (defaults.length)
        await tx
          .insert(savedViewDefault)
          .select(tx.select({ userId: user.id, entity: sql<ViewEntity>`${row.entity}`.as("entity"), viewId: sql<string>`${row.id}::uuid`.as("view_id") }).from(user).where(inArray(user.id, defaults)))
          .onConflictDoNothing();
      return { ok: true, id: row.id, entity: row.entity } as const;
    }),
  );
}

/** The member's default view of a list; null removes it. Only a view they see (in the same statement). */
export async function setDefaultView(userId: string, entity: ViewEntity, id: string | null): Promise<ViewResult> {
  if (!id) {
    await db.delete(savedViewDefault).where(and(eq(savedViewDefault.userId, userId), eq(savedViewDefault.entity, entity)));
    return { ok: true };
  }
  const rows = await db
    .insert(savedViewDefault)
    .select(
      db
        .select({ userId: sql<string>`${userId}`.as("user_id"), entity: savedView.entity, viewId: savedView.id })
        .from(savedView)
        .where(and(eq(savedView.id, id), eq(savedView.entity, entity), visible(userId))),
    )
    .onConflictDoUpdate({ target: [savedViewDefault.userId, savedViewDefault.entity], set: { viewId: sql`excluded.view_id` } })
    .returning({ viewId: savedViewDefault.viewId });
  return rows.length ? { ok: true } : fail("view_not_found");
}
