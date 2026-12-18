import { and, asc, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { deal, note, person } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { readDiarization, type SpeakerLabel } from "@/lib/insights/schema";
import type { Subject } from "@/lib/queue";
import type { Tx } from "@/lib/team";

/**
 * 012 (FR-011, SR-012): who is who in a recording. A speaker is "our team" (the role only, never which member: SR-005),
 * a client (optionally a person offered for the recording's record) or other.
 */
type Parent = { dealId: string | null; personId: string | null };
const CHOICES = 50;

/** The people a client label may name: a deal's contact and the people at its company; a person and their colleagues. */
async function offered(conn: Tx | typeof db, parent: Parent): Promise<SQL | null> {
  if (parent.dealId) {
    const [d] = await conn.select({ personId: deal.personId, companyId: deal.companyId }).from(deal).where(eq(deal.id, parent.dealId));
    if (!d) return null;
    const parts = [d.personId && eq(person.id, d.personId), d.companyId && eq(person.companyId, d.companyId)].filter((c): c is SQL => Boolean(c));
    return parts.length ? or(...parts)! : null;
  }
  if (!parent.personId) return null;
  const [p] = await conn.select({ companyId: person.companyId }).from(person).where(eq(person.id, parent.personId));
  if (!p) return null;
  return p.companyId ? or(eq(person.id, parent.personId), eq(person.companyId, p.companyId))! : eq(person.id, parent.personId);
}

/** The choices for the label form: at most 50, the record's own contact first (never every person in the CRM). */
export async function speakerChoices(parent: Parent) {
  const where = await offered(db, parent);
  if (!where) return [];
  const first = parent.dealId ? sql`${person.id} = (select person_id from deal where id = ${parent.dealId})` : sql`${person.id} = ${parent.personId}`;
  const rows = await db
    .select({ id: person.id, firstName: person.firstName, lastName: person.lastName })
    .from(person)
    .where(where)
    .orderBy(sql`${first} desc`, asc(person.firstName), asc(person.lastName))
    .limit(CHOICES);
  return rows.map((p) => ({ id: p.id, label: fullName(p) }));
}

// `subject`: the record to analyse again, null when the labels are as they were (or the recording has no record).
export type LabelsResult = { ok: true; subject: Subject | null } | { ok: false; error: "not_found" | "invalid" };
const same = (a: Record<string, SpeakerLabel>, b: Record<string, SpeakerLabel>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, l]) => b[k]?.role === l.role && b[k]?.personId === l.personId);

/** Replaces a recording's labels; speakers must be in its turns and people among the offered ones (checked in the same transaction). */
export async function saveSpeakerLabels(noteId: string, labels: Record<string, SpeakerLabel>): Promise<LabelsResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ diarization: note.diarization, dealId: note.dealId, personId: note.personId })
      .from(note)
      .where(and(eq(note.id, noteId), eq(note.kind, "voice"), isNotNull(note.diarization)))
      .for("update");
    const diarization = row && readDiarization(row.diarization);
    if (!row || !diarization) return { ok: false, error: "not_found" } as const;
    const speakers = new Set(diarization.turns.map((t) => t.speaker));
    if (Object.keys(labels).some((s) => !speakers.has(s))) return { ok: false, error: "invalid" } as const;
    const people = [...new Set(Object.values(labels).flatMap((l) => (l.personId ? [l.personId] : [])))];
    for (const l of Object.values(labels)) if (l.personId && l.role !== "client") return { ok: false, error: "invalid" } as const;
    if (people.length) {
      const where = await offered(tx, row);
      const found = where ? await tx.select({ id: person.id }).from(person).where(and(where, inArray(person.id, people))).for("share") : [];
      if (found.length !== people.length) return { ok: false, error: "invalid" } as const;
    }
    await tx
      .update(note)
      .set({ diarization: sql`jsonb_set(${note.diarization}, '{labels}', ${JSON.stringify(labels)}::jsonb)` })
      .where(eq(note.id, noteId));
    if (same(diarization.labels, labels)) return { ok: true, subject: null } as const;
    const subject: Subject | null = row.dealId ? { type: "deal", id: row.dealId } : row.personId ? { type: "person", id: row.personId } : null;
    return { ok: true, subject } as const;
  });
}
