import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { company, note, person, voiceProposal } from "@/db/schema";
import { chatJson } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { db } from "@/lib/db";
import type { Payload } from "@/lib/extraction/schema";
import { type Grounded, ground } from "@/lib/insights/ground";
import { insightMessages } from "@/lib/insights/prompt";
import { answerSchema, type Insight, unknownSignals } from "@/lib/insights/schema";
import { gatherSources } from "@/lib/insights/sources";
import { INSIGHT_OPTIONS, type Subject } from "@/lib/queue";
import { isForeignKeyViolation } from "@/lib/team";
import { RETRYABLE } from "@/lib/voice-notes";
import { warsawToday } from "@/lib/warsaw";

/**
 * 012: the analysis of a deal or person (FR-001…FR-007). It writes only its own note (`kind = 'analysis'`, one per
 * record) and that note's next-step proposals; tasks are created by `confirmProposals` after a member's review
 * (constitution IV, SC-003). `recorded_at` on an analysis is when the last run was asked for or started.
 */
const ofSubject = (s: Subject) => (s.type === "deal" ? { dealId: s.id } : { personId: s.id });
const whereSubject = (s: Subject) => and(eq(note.kind, "analysis"), s.type === "deal" ? eq(note.dealId, s.id) : eq(note.personId, s.id));

/** The record's analysis row, created if missing (the partial unique indexes keep one per record), or null when the record is gone. */
async function upsert(subject: Subject) {
  try {
    const created = await db.insert(note).values({ kind: "analysis", ...ofSubject(subject), extractionStatus: "pending", recordedAt: new Date() }).onConflictDoNothing().returning({ id: note.id });
    return created.length ? ("created" as const) : ("exists" as const);
  } catch (error) {
    if (isForeignKeyViolation(error)) return null;
    throw error;
  }
}

// The longest a run and its retry may take after `recorded_at`, which each of them sets when it starts.
const RUN_MS = (INSIGHT_OPTIONS.expireInSeconds * (INSIGHT_OPTIONS.retryLimit + 1) + INSIGHT_OPTIONS.retryDelay) * 1000;

/**
 * A member taps Analyse (or Retry): the section shows "Analysing…" at once; the caller queues the job. `queued` (is a
 * job of this record waiting or running?) refuses a second paid run while the first is under way: by the job, or by
 * time in the moment before the first request's job is in the queue. Without it the request always counts.
 */
export async function requestAnalysis(subject: Subject, memberId: string, queued?: boolean): Promise<"requested" | "running" | "gone"> {
  const row = await upsert(subject);
  if (!row) return "gone";
  const free = or(ne(note.extractionStatus, "pending"), queued ? undefined : lt(note.recordedAt, new Date(Date.now() - RUN_MS)));
  const rows = await db
    .update(note)
    .set({ extractionStatus: "pending", extractionError: null, authorId: memberId, recordedAt: new Date() })
    .where(and(whereSubject(subject), queued === undefined || row === "created" ? undefined : free))
    .returning({ id: note.id });
  if (rows.length) return "requested";
  return queued === undefined ? "gone" : "running";
}

/** An automatic run that waits for the next hour: one cleared by a deletion says so and offers Retry instead of "Analysing…". */
export const postponed = (subject: Subject) =>
  db.update(note).set({ extractionStatus: "failed", extractionError: "postponed" }).where(and(whereSubject(subject), eq(note.extractionStatus, "pending"), isNull(note.insight)));

type Outcome = { outcome: "proposed" | "none" | "failed" | "skipped"; cost?: number };

/**
 * The worker's `insight` job. Claims the analysis (version + 1, so a review shown before cannot be confirmed), reads
 * the sources, asks the LLM, keeps only cited statements and stores them while the claim still holds. A failure keeps
 * the previous output. `canRetry`: a passing failure (timeout, 5xx) throws so the queue tries once more.
 */
export async function analyse(subject: Subject, { trigger = "manual", canRetry = false }: { trigger?: Insight["trigger"]; canRetry?: boolean } = {}): Promise<Outcome> {
  if (!(await upsert(subject))) return { outcome: "skipped" };
  const [claimed] = await db
    .update(note)
    .set({ extractionStatus: "pending", extractionVersion: sql`${note.extractionVersion} + 1`, recordedAt: new Date(), ...(trigger === "auto" && { authorId: null }) })
    .where(whereSubject(subject))
    .returning({ id: note.id, version: note.extractionVersion });
  if (!claimed) return { outcome: "skipped" };
  const mine = and(eq(note.id, claimed.id), eq(note.extractionStatus, "pending"), eq(note.extractionVersion, claimed.version));
  const fail = async (code: string, cost?: number): Promise<Outcome> => {
    await db.update(note).set({ extractionStatus: "failed", extractionError: code }).where(mine);
    return { outcome: "failed", cost };
  };

  const { llm } = await aiConfig();
  if (!llm.key) return fail("not_configured");
  const gathered = await gatherSources(subject);
  if (!gathered) return { outcome: "skipped" };
  const now = new Date();
  const sent = gathered.sources.map((s) => ({ id: s.id, turns: s.turns }));
  let cost = 0;
  let grounded: Grounded;
  if (!sent.length) {
    // Nothing to read: every signal unknown, no model call.
    grounded = { summary: [], signals: unknownSignals(), risks: [], nextSteps: [], dropped: 0 };
  } else {
    try {
      const answer = await chatJson({ provider: "openrouter", key: llm.key }, llm.model, answerSchema, insightMessages(gathered, now));
      cost = answer.cost;
      grounded = ground(answer.data, sent, warsawToday(now));
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      if (canRetry && RETRYABLE.test(error.code)) {
        if (error.cost) console.log(`insight: ${error.code}, retrying, cost ${error.cost}`);
        throw error;
      }
      return fail(error.code, error.cost);
    }
  }

  const link = `${subject.type}:${subject.id}`;
  const label = gathered.facts.kind === "deal" ? gathered.facts.title : gathered.facts.name;
  const steps = grounded.nextSteps.map((s) => ({ ...s, proposal: randomUUID() }));
  const insight: Insight = { ...grounded, nextSteps: steps, sources: sent.map((s) => s.id), named: gathered.named, omitted: gathered.omitted, trigger, model: llm.model, at: now.toISOString() };
  const stored = await db.transaction(async (tx) => {
    // What was read may have been deleted meanwhile, and nothing stored yet named it. Notes first, as a deletion locks them.
    const [notes, named] = [insight.sources, gathered.named];
    const kept = notes.length ? await tx.select({ id: note.id }).from(note).where(inArray(note.id, notes)).orderBy(note.id).for("key share") : [];
    let missing = named.length;
    for (const table of [person, company]) if (missing) missing -= (await tx.select({ id: table.id }).from(table).where(inArray(table.id, named)).orderBy(table.id).for("key share")).length;
    if (kept.length < notes.length || missing) return "deleted" as const;
    const [row] = await tx
      .update(note)
      .set({ insight, extractionStatus: steps.length ? "proposed" : "none", extractionError: null })
      .where(mine)
      .returning({ id: note.id });
    if (!row) return false;
    // The previous run's proposals go, applied ones too: their tasks stay, and their history is in voice_change.
    await tx.delete(voiceProposal).where(eq(voiceProposal.noteId, claimed.id));
    if (steps.length) {
      await tx.insert(voiceProposal).values(
        steps.map((s, position) => ({
          id: s.proposal,
          noteId: claimed.id,
          position,
          kind: "create_task" as const,
          payload: { values: { title: s.title, dueDate: s.dueDate ?? "", dueTime: "", link }, labels: { [link]: label }, why: s.why, cites: s.cites } satisfies Payload,
        })),
      );
    }
    return true;
  });
  if (stored === "deleted") {
    if (cost) console.log(`insight: a source was deleted meanwhile, reading again, cost ${cost}`);
    return analyse(subject, { trigger, canRetry });
  }
  if (!stored) return { outcome: "skipped", cost };
  return { outcome: steps.length ? "proposed" : "none", cost };
}
