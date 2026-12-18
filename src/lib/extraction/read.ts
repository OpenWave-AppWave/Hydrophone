import { asc, desc, eq } from "drizzle-orm";
import { deal, note, user, voiceChange, voiceProposal } from "@/db/schema";
import { db } from "@/lib/db";

/** A voice note's proposals in the order the model gave them. */
export function noteProposals(noteId: string) {
  return db
    .select({
      id: voiceProposal.id,
      position: voiceProposal.position,
      kind: voiceProposal.kind,
      targetId: voiceProposal.targetId,
      payload: voiceProposal.payload,
      candidates: voiceProposal.candidates,
      status: voiceProposal.status,
      resultId: voiceProposal.resultId,
      error: voiceProposal.error,
    })
    .from(voiceProposal)
    .where(eq(voiceProposal.noteId, noteId))
    .orderBy(asc(voiceProposal.position));
}

/** "Changed by voice note" rows of one record, newest first, with who confirmed, the note's record and a deal's currency. */
export function voiceChangesFor(recordId: string) {
  return db
    .select({
      id: voiceChange.id,
      noteId: voiceChange.noteId,
      field: voiceChange.field,
      before: voiceChange.before,
      after: voiceChange.after,
      createdAt: voiceChange.createdAt,
      actorName: user.name,
      notePersonId: note.personId,
      noteCompanyId: note.companyId,
      noteDealId: note.dealId,
      currency: deal.currency,
    })
    .from(voiceChange)
    .leftJoin(user, eq(user.id, voiceChange.actorId))
    .leftJoin(note, eq(note.id, voiceChange.noteId))
    .leftJoin(deal, eq(deal.id, voiceChange.recordId))
    .where(eq(voiceChange.recordId, recordId))
    .orderBy(desc(voiceChange.createdAt), asc(voiceChange.id));
}
