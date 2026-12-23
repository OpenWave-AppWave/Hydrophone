import { and, eq, inArray, sql } from "drizzle-orm";
import { note, person } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { noteProposals } from "@/lib/extraction/read";
import { type Cite, type Insight, readDiarization, readInsight, type SpeakerLabel } from "@/lib/insights/schema";
import { hasNewNotes } from "@/lib/insights/sources";
import type { Subject } from "@/lib/queue";

/**
 * 012: what the Insights section shows: the analysis (its state, last good output, next-step proposals) and, for every
 * citation, the passage it points to with a link built here from stored ids (SR-011), never from model text.
 */
export type Passage = {
  key: string;
  // "N3" or "N3:12": the alias the run used.
  alias: string;
  kind: "note" | "turn" | "missing";
  text: string;
  // A recording turn: who spoke (label as stored; the UI names it) and when (seconds).
  speaker?: { id: string; label: SpeakerLabel | null; person: string | null };
  start?: number;
  href: string | null;
  // Set while the recording's audio is kept ("Play from here").
  audio: string | null;
};

export const citeKey = (c: Cite) => `${c.note}:${c.turn ?? ""}`;
const PASSAGE = 300;

// Next-step proposals carry the same citations as `insight.nextSteps`.
async function passages(insight: Insight) {
  const cites = [...insight.summary, ...Object.values(insight.signals), ...insight.risks, ...insight.nextSteps].flatMap((i) => i.cites);
  const ids = [...new Set(cites.map((c) => c.note))];
  if (!ids.length) return {};
  const rows = await db
    .select({
      id: note.id,
      text: sql<string>`left(${note.body}, ${PASSAGE + 1})`,
      diarization: note.diarization,
      personId: note.personId,
      companyId: note.companyId,
      dealId: note.dealId,
      audio: sql<boolean>`${note.audioPath} is not null and ${note.audioDeletedAt} is null`,
    })
    .from(note)
    .where(inArray(note.id, ids));
  // Read once: a transcript may have thousands of turns, and an analysis cites it many times.
  const found = new Map(rows.map((r) => [r.id, { ...r, diarization: readDiarization(r.diarization) }]));
  const labelled = [...found.values()].flatMap((r) => Object.values(r.diarization?.labels ?? {}).flatMap((l) => (l.personId ? [l.personId] : [])));
  const names = new Map(labelled.length ? (await db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName }).from(person).where(inArray(person.id, labelled))).map((p) => [p.id, fullName(p)]) : []);
  const out: Record<string, Passage> = {};
  for (const c of cites) {
    const key = citeKey(c);
    if (out[key]) continue;
    const n = insight.sources.indexOf(c.note) + 1;
    const alias = `N${n || "?"}${c.turn ? `:${c.turn}` : ""}`;
    const row = found.get(c.note);
    if (!row) {
      out[key] = { key, alias, kind: "missing", text: "", href: null, audio: null };
      continue;
    }
    const href = `${row.dealId ? `/deals/${row.dealId}` : row.personId ? `/people/${row.personId}` : `/companies/${row.companyId}`}#note-${row.id}`;
    const audio = row.audio ? `/api/voice-notes/${row.id}/audio` : null;
    const turn = c.turn ? row.diarization?.turns[c.turn - 1] : undefined;
    if (c.turn && turn) {
      const label = row.diarization?.labels[turn.speaker] ?? null;
      out[key] = { key, alias, kind: "turn", text: turn.text.slice(0, PASSAGE * 2), speaker: { id: turn.speaker, label, person: label?.personId ? (names.get(label.personId) ?? null) : null }, start: turn.start, href, audio };
    } else {
      const text = row.text ?? "";
      out[key] = { key, alias, kind: "note", text: text.length > PASSAGE ? `${text.slice(0, PASSAGE)}…` : text, href, audio: null };
    }
  }
  return out;
}

/** The record's analysis for its page, or null before the first Analyse. */
export async function insightFor(subject: Subject) {
  const [row] = await db
    .select({ id: note.id, status: note.extractionStatus, error: note.extractionError, version: note.extractionVersion, insight: note.insight })
    .from(note)
    .where(and(eq(note.kind, "analysis"), subject.type === "deal" ? eq(note.dealId, subject.id) : eq(note.personId, subject.id)));
  if (!row) return null;
  const insight = readInsight(row.insight);
  const [proposals, newNotes] = await Promise.all([noteProposals(row.id), insight ? hasNewNotes(subject) : false]);
  return { ...row, insight, proposals, newNotes, passages: insight ? await passages(insight) : {} };
}
export type InsightView = NonNullable<Awaited<ReturnType<typeof insightFor>>>;
