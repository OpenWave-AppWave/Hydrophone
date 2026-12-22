import { and, eq, inArray } from "drizzle-orm";
import { note, RECEIVED_KINDS } from "@/db/schema";
import { db } from "@/lib/db";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import type { Conn } from "@/lib/team";

type Common = { /** The deal it came with. Not a foreign key: the entry stays with the person when the deal goes. */ dealId: string; /** The sending app's member: display text only. */ sentBy: string | null; /** As the lead gave it: no company is made of it (FR-019). */ company?: string | null; /** An amount in a currency the app does not hold. */ amount?: string | null; /** Name and phone the lead gave, when the person with its address is called otherwise here. */ writer?: string | null };
export type ReceivedEmail = Common & { type: "email"; subject: string; from: string; receivedAt: string; /** False: the sender could be forged. */ verified: boolean; truncated: boolean };
export type ReceivedAdLead = Common & {
  type: "ad_lead";
  createdAt: string;
  platform: string | null;
  organic: boolean;
  form: string | null;
  campaign: string | null;
  adset: string | null;
  ad: string | null;
  answers: { question: string; answer: string }[];
};
/** 017: `note.received`: what a connected app sent with a person, from an event already checked against the contract. */
export type Received = ReceivedEmail | ReceivedAdLead;

/**
 * Adds an entry a connected app sent to the person's timeline, and so to its deal's. `body`: an email's text. Written by
 * strangers: shown as plain text and never read by AI (`AI_NOTE_KINDS`).
 */
export async function saveReceived(conn: Conn, actor: Exclude<Actor, string>, personId: string, received: Received, body = "") {
  const [row] = await conn
    .insert(note)
    .values({ kind: received.type, personId, received, body, authorId: memberOf(actor), ...originOf(actor) })
    .returning({ id: note.id });
  return row.id;
}

/** Final (no Undo): its link to the source stays as a marker, so sending it again does not bring it back. */
export async function deleteReceived(id: string) {
  const rows = await db.delete(note).where(and(eq(note.id, id), inArray(note.kind, RECEIVED_KINDS))).returning({ id: note.id });
  return rows.length > 0;
}
