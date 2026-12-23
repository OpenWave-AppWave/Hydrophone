import { and, desc, eq, ne, notInArray, or, sql } from "drizzle-orm";
import { note, RECEIVED_KINDS, user, voiceChange, voiceProposal } from "@/db/schema";
import { db } from "@/lib/db";
import { forgetSources } from "@/lib/insights/sources";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import type { Subject } from "@/lib/queue";
import { filesOf } from "@/lib/received";
import { deleteAudio } from "@/lib/recordings";
import { type Conn, isForeignKeyViolation, type Tx } from "@/lib/team";

export type NoteParent = { personId: string } | { companyId: string } | { dealId: string };
export type NoteRow = typeof note.$inferInsert;

const parentWhere = (parent: NoteParent) =>
  "personId" in parent ? eq(note.personId, parent.personId) : "companyId" in parent ? eq(note.companyId, parent.companyId) : eq(note.dealId, parent.dealId);

/** The columns a timeline shows for a voice note. */
export const voiceColumns = {
  durationMs: note.durationMs,
  audioMime: note.audioMime,
  recordedAt: note.recordedAt,
  transcriptStatus: note.transcriptStatus,
  transcriptError: note.transcriptError,
  audioDeletedAt: note.audioDeletedAt,
  extractionStatus: note.extractionStatus,
  extractionError: note.extractionError,
  extractionVersion: note.extractionVersion,
  // 012: a recording of a whole conversation and its speaker turns.
  noticeVersion: note.noticeVersion,
  diarization: note.diarization,
};

// A note a confirmed voice note wrote (006). The outer table is named explicitly: Drizzle renders `${note.id}` unqualified.
const fromVoice = sql<boolean>`exists (select 1 from voice_change vc where vc.record_id = "note"."id" and vc.field is null and vc.source = 'note')`;

/**
 * Newest first, with the author's name (kept for deactivated members); never the record's analysis (012), which has its
 * own section. A deal's list also holds the entries that came with it (017), which belong to its person.
 * shortcut: every note at once; page it once timelines grow long.
 */
export function listNotes(parent: NoteParent) {
  return db
    .select({ id: note.id, kind: note.kind, body: note.body, createdAt: note.createdAt, authorId: note.authorId, authorName: user.name, originKind: note.originKind, originName: note.originName, received: note.received, fromVoice, ...voiceColumns })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .where(and("dealId" in parent ? or(parentWhere(parent), sql`${note.received}->>'dealId' = ${parent.dealId}`) : parentWhere(parent), ne(note.kind, "analysis")))
    .orderBy(desc(note.createdAt), desc(note.id));
}

/** The new note's id; false when the person, company or deal no longer exists. `conn`: an outer transaction (014). */
export async function addNote(author: Actor, parent: NoteParent, body: string, conn: Conn = db) {
  try {
    // A savepoint, so a missing parent does not abort the caller's transaction.
    const [row] = await conn.transaction((tx) => tx.insert(note).values({ ...parent, authorId: memberOf(author), ...originOf(author), body }).returning({ id: note.id }));
    return row.id;
  } catch (error) {
    if (isForeignKeyViolation(error)) return false;
    throw error;
  }
}

/**
 * A record's delete (`work`): its voice notes go with it (cascade), and their audio files right after the commit.
 * 012: other records' analyses that cited its notes are cleared in the same transaction; their subjects are added to
 * `purged` for the caller to queue.
 */
export async function deleteWithVoiceFiles(parent: NoteParent, work: (tx: Tx) => Promise<boolean>, purged: Subject[] = []) {
  const { deleted, files } = await db.transaction(async (tx) => {
    const notes = await tx.select({ id: note.id, kind: note.kind, path: note.audioPath }).from(note).where(and(parentWhere(parent), ne(note.kind, "analysis"))).orderBy(note.id).for("update");
    const deleted = await work(tx);
    if (deleted) purged.push(...(await forgetSources(tx, notes.map((n) => n.id), "dealId" in parent ? undefined : Object.values(parent)[0])));
    return { deleted, files: notes.flatMap(filesOf) };
  });
  if (deleted) for (const file of files) await deleteAudio(file);
  return deleted;
}

/**
 * A deleted person, company or deal also leaves what voice notes on other records proposed about them, with the values they
 * held, and the lists to choose from. Not a trigger: Undo deletes a record it made and offers its proposal again.
 */
export async function forgetInProposals(tx: Tx, id: string) {
  await tx.delete(voiceProposal).where(or(eq(voiceProposal.targetId, id), eq(voiceProposal.resultId, id)));
  // A link field names a record with its type in front.
  const refs = sql`${sql.param([id, `person:${id}`, `company:${id}`, `deal:${id}`])}::text[]`;
  await tx.execute(sql`
    update ${voiceProposal} set payload = payload || jsonb_build_object('labels', coalesce(payload -> 'labels', '{}') - ${refs}),
      candidates = (select jsonb_object_agg(c.key, jsonb_set(c.value, '{options}', coalesce((select jsonb_agg(o) from jsonb_array_elements(c.value -> 'options') o where o ->> 'id' <> all(${refs})), '[]'))) from jsonb_each(candidates) c)
    where payload -> 'labels' ?| ${refs} or candidates::text like ${`%${id}%`}`);
}

/**
 * Returns the deleted row so it can be restored by Undo, and the analyses that cited it (cleared here, FR-008: the
 * caller queues them); null when it was already gone. Voice notes: `deleteVoiceNote`; received entries: `deleteReceived`;
 * analyses are never deleted here.
 */
export async function deleteNote(id: string): Promise<{ row: typeof note.$inferSelect; purged: Subject[] } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(note)
      .where(and(eq(note.id, id), notInArray(note.kind, ["voice", "analysis", ...RECEIVED_KINDS])))
      .returning();
    if (!row) return null;
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    return { row, purged: await forgetSources(tx, [id]) };
  });
}

/** Undo: puts a deleted note back with its id, author and time; false when its person, company or deal is gone meanwhile. */
export async function restoreNote(row: NoteRow) {
  try {
    await db.insert(note).values(row).onConflictDoNothing();
    return true;
  } catch (error) {
    if (isForeignKeyViolation(error)) return false;
    throw error;
  }
}
