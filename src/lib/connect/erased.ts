import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { externalRef, note, oceanOutbox, oceanProposal, person } from "@/db/schema";
import type { EventData } from "@/lib/ocean/contract";
import { actorIsActive, type Tx } from "@/lib/team";
import { type Reply, refused } from "./inbox";
import { APP_NAMES, lockRef, SENDS, type Sender } from "./receive";

// 017 (US4): a person or a recording deleted in the app that sent it stays here until a member decides ("To confirm").

/** The law asks for an answer much sooner; a decision nobody made must not vanish quietly either. */
const WAIT_MS = 365 * 86_400_000;

const BY_THEM = sql`coalesce(${externalRef.status}, '{}') || '{"erasedBy":"remote"}'`;

export async function receiveErased(tx: Tx, from: Sender, { scope, ref }: EventData<"record.erased">): Promise<Reply<Record<string, never>>> {
  if (scope === "recording" && ref.type === "recording") return recordingErased(tx, from, ref.id);
  if (scope !== "person" || ref.type !== SENDS[from.app]) return refused(400, "invalid");
  // A lead still being saved is waited for, so that its person is not missed.
  await lockRef(tx, from.id, ref);
  const theirs = and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteId, ref.id), isNull(externalRef.erasedAt));
  const done = { ok: true, value: {} } as const;
  const [link] = await tx.select({ personId: externalRef.localId, status: sql<{ erasedBy?: string } | null>`${externalRef.status}` }).from(externalRef).where(and(theirs, eq(externalRef.localType, "person")));
  // K37: not here yet; the lead may still come, late, and is refused then. Its marker needs some id.
  if (!link) await tx.insert(externalRef).values({ connectionId: from.id, remoteType: "person", remoteId: ref.id, localType: "person", localId: randomUUID(), erasedAt: new Date() }).onConflictDoNothing();
  // Told before.
  if (link?.status?.erasedBy) return done;
  // The person before their links, like a deletion here.
  const [there] = link ? await tx.select({ id: person.id }).from(person).where(eq(person.id, link.personId)).for("no key update") : [];
  // Nothing more goes back about this record, also when only its deal is left here. The names it was sent with stay for
  // `forgetInTitles`.
  const marked = await tx.update(externalRef).set({ url: null, status: BY_THEM }).where(and(theirs, sql`${externalRef.localType} <> 'note'`)).returning({ localId: externalRef.localId });
  if (marked.length) await tx.delete(oceanOutbox).where(and(eq(oceanOutbox.connectionId, from.id), eq(oceanOutbox.type, "record.status"), inArray(oceanOutbox.subjectId, marked.map((m) => m.localId)), ne(oceanOutbox.state, "delivered")));
  if (!there) return done;
  // Their recordings stay with the person, and nothing goes back about them either.
  const [lead] = await tx.select({ dealId: externalRef.localId }).from(externalRef).where(and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, ref.type), eq(externalRef.remoteId, ref.id)));
  if (lead) await tx.update(externalRef).set({ status: BY_THEM }).where(and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, "recording"), isNull(externalRef.erasedAt), sql`exists (select 1 from ${note} where ${note.id} = ${externalRef.localId} and ${note.received}->>'dealId' = ${lead.dealId})`));
  await askMembers(tx, from, "person", there.id);
  return done;
}

const askMembers = async (tx: Tx, from: Sender, what: "person" | "note", id: string) => {
  const kind = what === "person" ? "erase_person" : "erase_recording";
  const waiting = and(eq(oceanProposal.subjectId, id), eq(oceanProposal.kind, kind), eq(oceanProposal.state, "pending"));
  if (!(await tx.$count(oceanProposal, waiting))) await tx.insert(oceanProposal).values({ source: "connection", sourceId: from.id, sourceName: APP_NAMES[from.app], kind, subjectType: what, subjectId: id, params: {}, expiresAt: new Date(Date.now() + WAIT_MS) });
};

/** FR-049: a recording deleted there; its copy here waits for a decision like a person. */
async function recordingErased(tx: Tx, from: Sender, id: string): Promise<Reply<Record<string, never>>> {
  await lockRef(tx, from.id, { type: "recording", id });
  const its = and(eq(externalRef.connectionId, from.id), eq(externalRef.remoteType, "recording"), eq(externalRef.remoteId, id));
  await tx.insert(externalRef).values({ connectionId: from.id, remoteType: "recording", remoteId: id, localType: "note", localId: randomUUID(), erasedAt: new Date() }).onConflictDoNothing();
  const [link] = await tx.select({ noteId: externalRef.localId, status: sql<{ erasedBy?: string } | null>`${externalRef.status}` }).from(externalRef).where(and(its, isNull(externalRef.erasedAt)));
  if (link && !link.status?.erasedBy && (await tx.select({ id: note.id }).from(note).where(eq(note.id, link.noteId)).for("no key update")).length) {
    await tx.update(externalRef).set({ status: BY_THEM }).where(and(its, isNull(externalRef.erasedAt)));
    await askMembers(tx, from, "note", link.noteId);
  }
  return { ok: true, value: {} };
}

/** "Delete here too", inside the deletion: who decided so. False: decided already, or they are no member any more. */
export async function decideErasure(tx: Tx, memberId: string, proposalId: string): Promise<boolean> {
  if (!(await actorIsActive(tx, memberId))) return false;
  const rows = await tx.update(oceanProposal).set({ state: "approved", decidedById: memberId, decidedAt: new Date() }).where(and(eq(oceanProposal.id, proposalId), inArray(oceanProposal.kind, ["erase_person", "erase_recording"]), eq(oceanProposal.state, "pending"))).returning({ id: oceanProposal.id });
  return rows.length > 0;
}
