import { asc, desc, eq, ilike, type SQL, sql } from "drizzle-orm";
import { company, deal, note, person, user, voiceChange, voiceProposal } from "@/db/schema";
import { db, withoutQueryValues } from "@/lib/db";
import type { Option, RecordType } from "@/lib/extraction/schema";
import { escapeLike } from "@/lib/like";
import { nameSql } from "@/lib/people";

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;
export const SEARCH_LIMIT = 20;
export type RecordHit = Option & { type: RecordType };

const TABLE = { person, company, deal };
const LABEL: Record<RecordType, SQL> = { person: nameSql, company: sql`${company.name}`, deal: sql`${deal.title}` };

/**
 * Records of the given types whose name contains `q` (case-insensitive, `%`/`_`/`\` literal), for the record pickers of
 * proposed changes: names starting with `q` first, at most `limit` in all, shared evenly between the types.
 */
export async function searchRecords(types: RecordType[], q: string, limit = SEARCH_LIMIT): Promise<RecordHit[]> {
  const text = q.trim().slice(0, SEARCH_MAX);
  if (text.length < SEARCH_MIN || !types.length) return [];
  const each = Math.ceil(limit / types.length);
  const prefix = escapeLike(text).slice(1);
  const found = await Promise.all(
    types.map(async (type) => {
      // Each table has a uuid `id`; the cast lets one query shape serve all three.
      const table = TABLE[type] as unknown as typeof person;
      const label = LABEL[type];
      const rows = await withoutQueryValues(
        db
          .select({ id: table.id, label: sql<string>`${label}` })
          .from(table)
          .where(ilike(label, escapeLike(text)))
          .orderBy(sql`(${label}) ilike ${prefix} desc`, asc(sql`lower(${label})`), asc(table.id))
          .limit(each),
      );
      return rows.map((r) => ({ type, id: r.id, label: r.label }));
    }),
  );
  return found.flat().slice(0, limit);
}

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

/** "Changed by voice note" (014 "by the assistant", 016 "Edited") rows of one record, newest first, with who confirmed, the note's record and a deal's currency. */
export function voiceChangesFor(recordId: string) {
  return db
    .select({
      id: voiceChange.id,
      noteId: voiceChange.noteId,
      field: voiceChange.field,
      before: voiceChange.before,
      after: voiceChange.after,
      createdAt: voiceChange.createdAt,
      actorId: voiceChange.actorId,
      actorName: user.name,
      // 014: changes the assistant wrote, and how the member confirmed them.
      source: voiceChange.source,
      confirmedVia: voiceChange.confirmedVia,
      // 017: the key, app or AI client it came from.
      originKind: voiceChange.originKind,
      originId: voiceChange.originId,
      originName: voiceChange.originName,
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
