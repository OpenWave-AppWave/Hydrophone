import { desc, eq } from "drizzle-orm";
import { note, user } from "@/db/schema";
import { db } from "@/lib/db";
import { isForeignKeyViolation } from "@/lib/team";

export type NoteParent = { personId: string } | { companyId: string } | { dealId: string };
export type NoteRow = typeof note.$inferInsert;

const parentWhere = (parent: NoteParent) =>
  "personId" in parent ? eq(note.personId, parent.personId) : "companyId" in parent ? eq(note.companyId, parent.companyId) : eq(note.dealId, parent.dealId);

/** Newest first, with the author's name (kept for deactivated members). shortcut: every note at once; page it once timelines grow long. */
export function listNotes(parent: NoteParent) {
  return db
    .select({ id: note.id, kind: note.kind, body: note.body, createdAt: note.createdAt, authorId: note.authorId, authorName: user.name })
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

/** Returns the deleted row so it can be restored by Undo; null when it was already gone. */
export async function deleteNote(id: string) {
  const [row] = await db.delete(note).where(eq(note.id, id)).returning();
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
