import { and, desc, eq, gte, inArray, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { AI_NOTE_KINDS, company, deal, note, person, pipeline, pipelineStage, task, voiceProposal } from "@/db/schema";
import { aiConfig } from "@/lib/ai/settings";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { readDiarization, type SpeakerLabel, QUIET_MS, SOURCE_BUDGET, SWEEP_LIMIT, type Turn } from "@/lib/insights/schema";
import type { Subject } from "@/lib/queue";
import { speakerNumber } from "@/lib/insights/speakers";
import type { Tx } from "@/lib/team";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 012: what an analysis reads (FR-002) and when it runs by itself (FR-006). Sources are typed notes, task-done notes
 * and transcribed voice notes and recordings; never analyses or untranscribed notes. Authors and members are never
 * named (SR-003): recording turns say "Our team", "Client (Name)", "Other" or "Speaker n".
 */
export type SourceType = "typed" | "voice" | "recording";
export type Source = { id: string; at: Date; type: SourceType; text: string; turns: number | null };
export type Facts =
  | { kind: "deal"; title: string; pipeline: string; stage: string; amountMinor: number | null; currency: string; expectedClose: string | null; contact: { name: string; title: string | null } | null; company: string | null }
  | { kind: "person"; name: string; title: string | null; company: string | null };
export type Gathered = { facts: Facts; tasks: { title: string; dueDate: string | null }[]; sources: Source[]; omitted: number; named: string[] };

export const CUT_MARKER = "[… middle of the transcript left out …]";

/** Recording turns as `[i] Label: text` lines (1-based i, what `N<k>:<i>` cites). */
export function renderTurns(turns: Turn[], labels: Record<string, SpeakerLabel>, names: Map<string, string>) {
  return turns
    .map((t, i) => {
      const label = labels[t.speaker];
      const who =
        label?.role === "member" ? "Our team" : label?.role === "client" ? (label.personId && names.get(label.personId) ? `Client (${names.get(label.personId)})` : "Client") : label?.role === "other" ? "Other" : `Speaker ${speakerNumber(t.speaker)}`;
      return `[${i + 1}] ${who}: ${t.text}`;
    })
    .join("\n");
}

/** Keeps the start and the end of an over-long text, with a visible marker in the middle. */
export function cutMiddle(text: string, max: number) {
  if (text.length <= max) return text;
  const half = Math.floor((max - CUT_MARKER.length - 2) / 2);
  return `${text.slice(0, half)}\n${CUT_MARKER}\n${text.slice(text.length - half)}`;
}

/**
 * The newest notes that fit the budget (input newest first), returned oldest first so N1 is the oldest sent. The
 * newest one alone over the budget is cut in the middle; the first older one that does not fit ends the list.
 */
export function pickSources<T extends { text: string }>(newestFirst: T[], budget = SOURCE_BUDGET) {
  const picked: T[] = [];
  let left = budget;
  for (const source of newestFirst) {
    if (source.text.length <= left) picked.push(source);
    else if (!picked.length) picked.push({ ...source, text: cutMiddle(source.text, budget) });
    else break;
    left -= picked.at(-1)!.text.length;
  }
  return { sources: picked.reverse(), omitted: newestFirst.length - picked.length };
}

// A note an analysis may read: typed, task done, or a transcribed voice note with text (FR-002).
const AI_KINDS = sql.raw(AI_NOTE_KINDS.map((k) => `'${k}'`).join(", "));
// 017 (FR-048): a recording a connected app sent only after a member allowed it.
const ELIGIBLE = and(or(inArray(note.kind, AI_NOTE_KINDS), and(eq(note.kind, "recording"), sql`${note.received}->>'aiAllowedAt' is not null`)), sql`coalesce(${note.body}, '') <> ''`, or(ne(note.kind, "voice"), eq(note.transcriptStatus, "done")));

/** The notes in an analysis's scope: a deal's own, and its contact's and company's from its creation day on; a person's own and their deals'. */
async function scopeOf(subject: Subject): Promise<{ facts: Facts; where: SQL; tasks: SQL; named: (string | null)[] } | null> {
  if (subject.type === "deal") {
    const [d] = await db
      .select({
        title: deal.title,
        pipeline: pipeline.name,
        stage: pipelineStage.name,
        amountMinor: deal.amountMinor,
        currency: deal.currency,
        expectedClose: deal.expectedClose,
        personId: deal.personId,
        firstName: person.firstName,
        lastName: person.lastName,
        jobTitle: person.title,
        companyId: deal.companyId,
        company: company.name,
        createdAt: deal.createdAt,
      })
      .from(deal)
      .innerJoin(pipeline, eq(pipeline.id, deal.pipelineId))
      .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
      .leftJoin(person, eq(person.id, deal.personId))
      .leftJoin(company, eq(company.id, deal.companyId))
      .where(eq(deal.id, subject.id));
    if (!d) return null;
    const since = warsawMidnight(warsawToday(d.createdAt));
    const linked = [d.personId && eq(note.personId, d.personId), d.companyId && eq(note.companyId, d.companyId)].filter((c): c is SQL => Boolean(c));
    return {
      facts: {
        kind: "deal",
        title: d.title,
        pipeline: d.pipeline,
        stage: d.stage,
        amountMinor: d.amountMinor,
        currency: d.currency,
        expectedClose: d.expectedClose,
        contact: d.firstName === null ? null : { name: fullName({ firstName: d.firstName, lastName: d.lastName }), title: d.jobTitle },
        company: d.company,
      },
      where: or(eq(note.dealId, subject.id), linked.length ? and(or(...linked), gte(note.createdAt, since)) : undefined)!,
      tasks: eq(task.dealId, subject.id),
      named: [d.personId, d.companyId],
    };
  }
  const [p] = await db
    .select({ firstName: person.firstName, lastName: person.lastName, title: person.title, companyId: person.companyId, company: company.name })
    .from(person)
    .leftJoin(company, eq(company.id, person.companyId))
    .where(eq(person.id, subject.id));
  if (!p) return null;
  const deals = db.select({ id: deal.id }).from(deal).where(eq(deal.personId, subject.id));
  return {
    facts: { kind: "person", name: fullName(p), title: p.title, company: p.company },
    where: or(eq(note.personId, subject.id), inArray(note.dealId, deals))!,
    tasks: eq(task.personId, subject.id),
    named: [p.companyId],
  };
}

/** Facts, open tasks and the notes to send, or null when the deal or person is gone. */
export async function gatherSources(subject: Subject): Promise<Gathered | null> {
  const scope = await scopeOf(subject);
  if (!scope) return null;
  const newest = db
    .select({
      id: note.id,
      // The characters of the notes newer than this one, each with a little for its heading.
      newer: sql<number>`coalesce(sum(length(${note.body}) + 40) over (order by ${note.createdAt} desc, ${note.id} desc rows between unbounded preceding and 1 preceding), 0)`.mapWith(Number).as("newer"),
      total: sql<number>`count(*) over ()`.mapWith(Number).as("total"),
    })
    .from(note)
    .where(and(ELIGIBLE, scope.where))
    .as("newest");
  const [rows, tasks] = await Promise.all([
    // Only the newest ones the budget can hold: a record may have more text than the worker has memory.
    db
      .select({ id: note.id, kind: note.kind, body: note.body, createdAt: note.createdAt, recordedAt: note.recordedAt, diarization: note.diarization, total: newest.total })
      .from(newest)
      .innerJoin(note, eq(note.id, newest.id))
      .where(lt(newest.newer, SOURCE_BUDGET))
      .orderBy(desc(note.createdAt), desc(note.id)),
    db
      .select({ title: task.title, dueDate: task.dueDate })
      .from(task)
      .where(and(scope.tasks, sql`${task.doneAt} is null`))
      .orderBy(task.dueDate, task.createdAt)
      .limit(50),
  ]);
  const diarized = rows.map((r) => readDiarization(r.diarization));
  const personIds = [...new Set(diarized.flatMap((d) => Object.values(d?.labels ?? {}).flatMap((l) => (l.personId ? [l.personId] : []))))];
  const names = new Map(
    personIds.length ? (await db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName }).from(person).where(inArray(person.id, personIds))).map((p) => [p.id, fullName(p)]) : [],
  );
  const all: Source[] = rows.map((r, i) => {
    const d = diarized[i];
    const type: SourceType = r.kind === "voice" || r.kind === "recording" ? (d ? "recording" : "voice") : "typed";
    const text = d?.turns.length ? renderTurns(d.turns, d.labels, names) : r.kind === "task_done" ? `Task done: ${r.body}` : r.body!;
    return { id: r.id, at: r.recordedAt ?? r.createdAt, type, text, turns: d ? d.turns.length : null };
  });
  const { sources } = pickSources(all);
  return { facts: scope.facts, tasks, sources, omitted: (rows[0]?.total ?? 0) - sources.length, named: [...new Set([...names.keys(), ...scope.named.filter((id) => id !== null)])] };
}

/**
 * Notes an analysis has not read (FR-006, FR-007): eligible, not among its sources, and either new since its last run
 * or, when the last run sent every note, newly eligible (transcribed, assigned, restored). After a failed run only
 * notes newer than that run count, so a failing provider is not asked again every minute.
 */
const uncovered = (scopeNotes: SQL, only = sql``) => sql`exists (
  select 1 from note n
  where (n.kind in (${AI_KINDS}) or (n.kind = 'recording' and n.received->>'aiAllowedAt' is not null)) and coalesce(n.body, '') <> '' and (n.kind <> 'voice' or n.transcript_status = 'done')
    and (${scopeNotes}) ${only}
    and not coalesce(a.insight->'sources' ? n.id::text, false)
    and (a.id is null
      or (a.extraction_status = 'failed' and n.created_at > a.recorded_at)
      or (a.extraction_status <> 'failed' and (coalesce((a.insight->>'omitted')::int, 0) = 0 or n.created_at > a.recorded_at))))`;
// 017 (SR-016): an API key, a connected app or an AI client starts no paid analysis: not with a note of its own, not by
// creating or linking many deals to a record a member writes about (then only notes on the deal itself count), and not by
// reopening a deal (then only newer ones do).
const BY_ORIGIN = "select 1 from voice_change v where v.record_id = d.id and v.origin_kind is not null";
const BY_MEMBER = sql.raw(`and n.origin_kind is null
  and (n.deal_id = d.id or not exists (${BY_ORIGIN} and (v.field is null or v.field in ('personId', 'companyId'))))
  and not exists (${BY_ORIGIN} and v.field = 'closedAt' and v.after is null and v.created_at >= n.created_at)`);
// Raw SQL (outer aliases `d` for the deal, `a` for its analysis), so it can be correlated in the sweep.
const DEAL_NOTES = sql.raw(`n.deal_id = d.id or ((n.person_id = d.person_id or n.company_id = d.company_id)
  and n.created_at >= ((date_trunc('day', (d.created_at at time zone 'UTC') at time zone 'Europe/Warsaw') at time zone 'Europe/Warsaw') at time zone 'UTC'))`);
const PERSON_NOTES = sql.raw(`n.person_id = p.id or n.deal_id in (select id from deal where person_id = p.id)`);

/** "New notes since this analysis" (FR-007) for the Insights section. */
export async function hasNewNotes(subject: Subject) {
  const query =
    subject.type === "deal"
      ? sql`select ${uncovered(DEAL_NOTES)} as due from deal d left join note a on a.deal_id = d.id and a.kind = 'analysis' where d.id = ${subject.id}`
      : sql`select ${uncovered(PERSON_NOTES)} as due from person p left join note a on a.person_id = p.id and a.kind = 'analysis' where p.id = ${subject.id}`;
  const { rows } = await db.execute<{ due: boolean }>(query);
  return Boolean(rows[0]?.due);
}

/**
 * The automatic runs due now (FR-006): open deals (stage kind `open`) with a note the analysis has not read, whose
 * newest note is at least 3 minutes old and at most 7 days; plus analyses left `pending` over 10 minutes (a lost job).
 * At most 20 per call, the most recently active first; none without a language model.
 */
export async function dueAnalyses(now = new Date()): Promise<string[]> {
  if (!(await aiConfig()).llm.key) return [];
  const at = sql`(${now.toISOString()}::timestamptz at time zone 'UTC')`;
  const { rows } = await db.execute<{ id: string }>(sql`
    select d.id from deal d
    join pipeline_stage s on s.id = d.stage_id and s.kind = 'open'
    left join note a on a.deal_id = d.id and a.kind = 'analysis'
    cross join lateral (
      select max(n.created_at) as newest from note n
      where n.kind in (${AI_KINDS}) and coalesce(n.body, '') <> '' and (n.kind <> 'voice' or n.transcript_status = 'done') and (${DEAL_NOTES}) ${BY_MEMBER}
    ) last
    where (a.extraction_status = 'pending' and a.recorded_at < ${at} - interval '10 minutes')
      or ((a.id is null or a.extraction_status <> 'pending')
        and last.newest between ${at} - interval '7 days' and ${at} - ${sql.raw(`interval '${QUIET_MS / 1000} seconds'`)}
        and ${uncovered(DEAL_NOTES, BY_MEMBER)})
    order by last.newest desc nulls last, d.id
    limit ${SWEEP_LIMIT}`);
  return rows.map((r) => r.id);
}

/**
 * FR-008: deleted notes (one, or all of a deleted record, or a reopened task's "done" entry) take what analyses said
 * from them: their output and next steps are cleared in the caller's transaction and they wait for a new
 * run (the caller queues it). The version moves on, so a run that read a note while it existed cannot store its
 * output. Confirmed tasks stay. `gone`: a deleted person or company, whose name an analysis of another record may repeat.
 */
export async function forgetSources(tx: Tx, noteIds: string[], gone?: string): Promise<Subject[]> {
  if (!noteIds.length && !gone) return [];
  const rows = await tx
    .update(note)
    .set({ insight: null, extractionStatus: "pending", extractionError: null, extractionVersion: sql`${note.extractionVersion} + 1`, recordedAt: new Date() })
    .where(and(eq(note.kind, "analysis"), or(sql`${note.insight}->'sources' ?| ${sql.param(noteIds)}::text[]`, gone ? sql`${note.insight}->'named' ? ${gone}::text` : undefined)))
    .returning({ id: note.id, dealId: note.dealId, personId: note.personId });
  if (!rows.length) return [];
  await tx.delete(voiceProposal).where(inArray(voiceProposal.noteId, rows.map((r) => r.id)));
  return rows.map((r) => (r.dealId ? { type: "deal", id: r.dealId } : { type: "person", id: r.personId! }));
}
