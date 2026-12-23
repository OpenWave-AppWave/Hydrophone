import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, assistantConversation, user } from "@/db/schema";
import { ENGINES } from "@/lib/assistant/realtime";
import { db } from "@/lib/db";
import type { Conn } from "@/lib/team";
import { actorIsActive, type Allowed } from "@/lib/team";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 014 (FR-030, FR-032): the assistant's turn budget per member and Europe/Warsaw day, `app_setting` `assistant`.
 * 0 turns the assistant off (its button is hidden). No row: 150. 015 adds its `engine` key to the same value.
 */
export const DEFAULT_TURNS_PER_DAY = 150;
export const assistantSchema = z.strictObject({ turnsPerDay: z.number().int().min(0).max(1_000), engine: z.enum(ENGINES).optional() });
export type AssistantValue = z.infer<typeof assistantSchema>;

export async function assistantSetting() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "assistant"));
  const parsed = row ? assistantSchema.safeParse(JSON.parse(row.value)) : undefined;
  return {
    turnsPerDay: parsed?.success ? parsed.data.turnsPerDay : DEFAULT_TURNS_PER_DAY,
    // 015 (FR-001): no value is the cascaded engine.
    engine: (parsed?.success && parsed.data.engine) || "cascaded",
    updatedAt: row?.updatedAt,
    updatedBy: row?.updatedBy,
  };
}

export async function saveAssistantSetting(value: AssistantValue, memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)) {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return false;
    const row = { value: JSON.stringify(value), updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "assistant", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "assistant_saved", actorId: memberId, detail: `${value.turnsPerDay} turns/day, engine ${value.engine ?? "cascaded"}` });
    return true;
  });
}

/** Turns the member used today (every conversation since the Warsaw midnight). */
export async function turnsUsedToday(memberId: string, now = new Date(), conn: Conn = db) {
  const [row] = await conn
    .select({ used: sql<number>`coalesce(sum(${assistantConversation.turns}), 0)::int` })
    .from(assistantConversation)
    .where(and(eq(assistantConversation.memberId, memberId), gte(assistantConversation.startedAt, warsawMidnight(warsawToday(now)))));
  return row.used;
}

export const turnsLeftToday = async (memberId: string, turnsPerDay: number, now = new Date(), conn: Conn = db) => Math.max(0, turnsPerDay - (await turnsUsedToday(memberId, now, conn)));
