import { and, desc, eq, ne } from "drizzle-orm";
import { note, user } from "@/db/schema";
import { db } from "@/lib/db";
import { deleteAudio } from "@/lib/recordings";
import { isForeignKeyViolation, type Tx } from "@/lib/team";

export type NoteParent = { personId: string } | { companyId: string } | { dealId: string };
export type NoteRow = typeof note.$inferInsert;

const parentWhere = (parent: NoteParent) =>
  "personId" in parent ? eq(note.personId, parent.personId) : "companyId" in parent ? eq(note.companyId, parent.companyId) : eq(note.dealId, parent.dealId);

/** The columns a timeline shows for a voice note. */
export const voiceColumns = {
  durationMs: note.durationMs,
  transcriptStatus: note.transcriptStatus,
  transcriptError: note.transcriptError,
  audioDeletedAt: note.audioDeletedAt,
};

/** Newest first, with the author's name (kept for deactivated members). shortcut: every note at once; page it once timelines grow long. */
export function listNotes(parent: NoteParent) {
  return db
    .select({ id: note.id, kind: note.kind, body: note.body, createdAt: note.createdAt, authorId: note.authorId, authorName: user.name, ...voiceColumns })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .where(parentWhere(parent))
    .orderBy(desc(note.createdAt), desc(note.id));
}

/** False when the person, company or deal no longer exists. */
export async function addNote(authorId: string, parent: NoteParent, body: string) {
  try {
    await db.insert(note).values({ ...parent, authorId, body });
    return true;
  } catch (error) {
    if (isForeignKeyViolation(error)) return false;
    throw error;
  }
}

/** A record's delete (`work`): its voice notes go with it (cascade), and their audio files right after the commit. */
export async function deleteWithVoiceFiles(parent: NoteParent, work: (tx: Tx) => Promise<boolean>) {
  const { deleted, files } = await db.transaction(async (tx) => {
    const files = await tx.select({ path: note.audioPath }).from(note).where(and(parentWhere(parent), eq(note.kind, "voice"))).for("update");
    return { deleted: await work(tx), files };
  });
  for (const { path } of files) if (path) await deleteAudio(path);
  return deleted;
}

/** Returns the deleted row so it can be restored by Undo; null when it was already gone. Voice notes: `deleteVoiceNote`. */
export async function deleteNote(id: string) {
  const [row] = await db
    .delete(note)
    .where(and(eq(note.id, id), ne(note.kind, "voice")))
    .returning();
  return row ?? null;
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
