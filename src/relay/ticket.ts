import { createHash } from "node:crypto";
import { and, eq, exists, gt, isNull, or, sql } from "drizzle-orm";
import { assistantConversation, liveSession, session, user } from "@/db/schema";
import { db, withoutQueryValues } from "@/lib/db";
import { ticketSchema } from "@/relay/protocol";

/**
 * 011 (SR-010): relay tickets. Only the SHA-256 (base64url) of a ticket is stored; consuming it is one atomic update
 * that also needs an unexpired ticket, a session neither connected nor ended, an active member and the sign-in it was made with, so a ticket works
 * once and only for its own member and session.
 */
export const hashTicket = (ticket: string) => createHash("sha256").update(ticket).digest("base64url");

/** 015: an assistant session carries its conversation and engine (null for notes). */
export type Consumed = { id: string; memberId: string; reservedSeconds: number; language: "pl" | "en"; purpose: "note" | "assistant"; conversationId?: string | null; engine?: "cascaded" | "realtime" | null };

export async function consumeTicket(ticket: string): Promise<Consumed | null> {
  // Malformed tickets never reach the database.
  if (!ticketSchema.safeParse(ticket).success) return null;
  const [row] = await withoutQueryValues(
    db
      .update(liveSession)
      .set({ ticketHash: null, connectedAt: sql`now()`, lastSeenAt: sql`now()` })
      .from(user)
      .where(
        and(
          eq(liveSession.ticketHash, hashTicket(ticket)),
          gt(liveSession.ticketExpiresAt, sql`now()`),
          isNull(liveSession.endedAt),
          isNull(liveSession.connectedAt),
          eq(user.id, liveSession.memberId),
          isNull(user.deactivatedAt),
          or(isNull(liveSession.sessionId), exists(db.select({ one: sql`1` }).from(session).where(and(eq(session.id, liveSession.sessionId), gt(session.expiresAt, sql`now()`))))),
        ),
      )
      .returning({ id: liveSession.id, memberId: liveSession.memberId, reservedSeconds: liveSession.reservedSeconds, language: liveSession.language, purpose: liveSession.purpose }),
  );
  if (!row) return null;
  if (row.purpose !== "assistant") return { ...row, conversationId: null, engine: null };
  const [conversation] = await withoutQueryValues(
    db.select({ id: assistantConversation.id, engine: assistantConversation.engine }).from(assistantConversation).where(eq(assistantConversation.liveSessionId, row.id)).limit(1),
  );
  return { ...row, conversationId: conversation?.id ?? null, engine: conversation?.engine ?? null };
}

/** On close: the seconds from `ready` to close, capped at the reservation (FR-027), and the last activity. */
export async function recordMeasured(id: string, seconds: number) {
  await withoutQueryValues(
    db
      .update(liveSession)
      .set({ measuredSeconds: sql`least(${liveSession.reservedSeconds}, ${Math.max(0, Math.ceil(seconds))})`, lastSeenAt: sql`now()` })
      .where(eq(liveSession.id, id)),
  );
}
