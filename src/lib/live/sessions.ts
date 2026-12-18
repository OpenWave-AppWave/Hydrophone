import { and, eq, isNull, sql } from "drizzle-orm";
import { LIVE_OUTCOMES, liveSession } from "@/db/schema";
import { chatJson } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { aiFields } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { buildContext, currentValues, duplicates, type ExtractionContext, type NoteParentIds } from "@/lib/extraction/context";
import { normalise } from "@/lib/extraction/normalise";
import type { Answer } from "@/lib/extraction/schema";
import { assignKeys } from "@/lib/live/keys";
import { type KeyedProposal, liveMessages, mergeContext } from "@/lib/live/prompt";
import { type LiveAnswer, liveAnswerSchema } from "@/lib/live/schema";

/**
 * 011: live session state in server memory (FR-004, FR-008, FR-010, SR-005): the session's aliases, its keyed
 * proposals and, after Stop, the final transcript and proposals the upload stores with the note. Nothing here is
 * written to disk; `live_session` holds only usage and counters.
 * shortcut: in-memory, correct for the single web container (same as rate-limit.ts); move to Postgres if web scales out.
 */
export const MAX_SESSIONS = 200;
export const IDLE_MS = 30 * 60_000;
export const RUN_GAP_MS = 10_000;
export const MAX_RUNS = 20;
export const MAX_TEXT = 20_000;
// A token lives 15 minutes (SR-002); the session's own cap comes on top.
const TOKEN_MS = 15 * 60_000;

export type LiveState = {
  id: string;
  memberId: string;
  parent: NoteParentIds;
  startedAt: number;
  reservedSeconds: number;
  context: ExtractionContext | null;
  proposals: KeyedProposal[];
  counter: number;
  answer: LiveAnswer | null;
  // The text of the last run started, and whether it gave proposals.
  lastText: string;
  lastOk: boolean;
  runs: number;
  lastRunAt: number;
  inFlight: Promise<unknown> | null;
  // After Stop: what the upload stores; `proposals: null` means the 006 extraction runs on the saved note instead.
  final: { text: string; proposals: KeyedProposal[] | null } | null;
  finishing: Promise<unknown> | null;
  seenAt: number;
};

const sessions = new Map<string, LiveState>();

function sweep(now: number) {
  for (const [id, s] of sessions) if (now - s.seenAt > IDLE_MS) sessions.delete(id);
}

/** Holds a new session; past MAX_SESSIONS the least recently active one is dropped (it falls back to 005/006). */
export function remember(state: LiveState, now = Date.now()) {
  sweep(now);
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
  sessions.set(state.id, state);
}

/** The member's own live session, or null (another member's, expired, or past the token lifetime plus its cap). */
export function sessionFor(id: string, memberId: string, now = Date.now()) {
  sweep(now);
  const s = sessions.get(id);
  if (!s || s.memberId !== memberId || now - s.startedAt > TOKEN_MS + s.reservedSeconds * 1000) return null;
  s.seenAt = now;
  // Most recently active last, so the cap drops the oldest first.
  sessions.delete(id);
  sessions.set(id, s);
  return s;
}

export const forget = (id: string) => sessions.delete(id);
export const heldSessions = () => sessions.size;

export const newState = (id: string, memberId: string, parent: NoteParentIds, reservedSeconds: number, now = Date.now()): LiveState => ({
  id,
  memberId,
  parent,
  startedAt: now,
  reservedSeconds,
  context: null,
  proposals: [],
  counter: 0,
  answer: null,
  lastText: "",
  lastOk: true,
  runs: 0,
  lastRunAt: 0,
  inFlight: null,
  final: null,
  finishing: null,
  seenAt: now,
});

/** FR-010 on the server: one run in flight, ≥ 10 s between run starts, ≤ 20 runs before Stop. */
export function checkRun(s: LiveState, now = Date.now()): "in_flight" | "too_soon" | "too_many" | null {
  if (s.inFlight) return "in_flight";
  if (s.runs >= MAX_RUNS) return "too_many";
  if (s.lastRunAt && now - s.lastRunAt < RUN_GAP_MS) return "too_soon";
  return null;
}

/**
 * FR-019 charging: the relay's measured seconds when it recorded them, otherwise the browser's reported audio seconds
 * clamped to [0, min(reserved, time since mint)].
 */
export function chargeSeconds({ reserved, startedAt, now, reported, measured }: { reserved: number; startedAt: Date; now: Date; reported: number; measured: number | null }) {
  if (measured !== null) return Math.min(reserved, Math.max(0, measured));
  const since = Math.ceil((now.getTime() - startedAt.getTime()) / 1000);
  return Math.max(0, Math.min(Math.ceil(reported), reserved, since));
}

export type RunResult = { llm: false } | { llm: true; proposals: KeyedProposal[] };

/**
 * One live extraction (FR-007): the 006 context merged into the session's aliases, the live prompt with the previous
 * proposals, the answer normalised like 006 and keyed. Cost and runs go onto the session row (numbers only). The run's
 * slot (FR-010) is taken before the first await, so parallel requests see it in flight.
 */
export function runLive(s: LiveState, text: string, final = false): Promise<RunResult> {
  if (!final) s.runs += 1;
  s.lastRunAt = Date.now();
  s.lastText = text;
  const work = (async (): Promise<RunResult> => {
    const { llm } = await aiConfig();
    if (!llm.key) return { llm: false };
    let cost = 0;
    try {
      const [fresh, ai] = await Promise.all([buildContext(text, s.parent), aiFields()]);
      const context = mergeContext(s.context, fresh);
      s.context = context;
      const custom = Object.values(ai).some((fields) => fields.length);
      const stages = context.stages.map((stage) => stage.alias) as [string, ...string[]];
      const answer = await chatJson({ provider: "openrouter", key: llm.key! }, llm.model, liveAnswerSchema(stages, ai), liveMessages(text, context, s.proposals, new Date(s.startedAt), custom));
      cost = answer.cost;
      const stored = await normalise(answer.data as unknown as Answer, context, { current: (type, id) => currentValues(db, type, id), duplicates }, ai);
      const keyed = assignKeys(
        s.proposals,
        stored.map((p) => ({ ...p, answerKey: answer.data.proposals[p.position]?.key ?? null })),
        s.counter,
      );
      s.proposals = keyed.proposals;
      s.counter = keyed.counter;
      s.answer = answer.data;
      s.lastOk = true;
      return { llm: true as const, proposals: s.proposals };
    } catch (error) {
      s.lastOk = false;
      if (error instanceof AiError) cost = error.cost;
      throw error;
    } finally {
      await db
        .update(liveSession)
        .set({ llmRuns: sql`${liveSession.llmRuns} + 1`, llmCost: sql`${liveSession.llmCost} + ${cost}`, lastSeenAt: new Date() })
        .where(eq(liveSession.id, s.id));
    }
  })();
  s.inFlight = work;
  return work.finally(() => {
    if (s.inFlight === work) s.inFlight = null;
  });
}

/**
 * After Stop (FR-004, FR-010): the final run only if the transcript changed since the last run (or that run failed).
 * Sets `final`; a failed final run leaves `proposals: null`, so the saved note gets the 006 extraction instead.
 */
export async function finalRun(s: LiveState, text: string) {
  if (s.inFlight) await s.inFlight.catch(() => undefined);
  if (!text.trim()) {
    s.final = { text, proposals: [] };
    return;
  }
  if (text === s.lastText && s.lastOk && s.runs > 0) {
    s.final = { text, proposals: s.proposals };
    return;
  }
  try {
    const result = await runLive(s, text, true);
    s.final = { text, proposals: result.llm ? result.proposals : [] };
  } catch (error) {
    if (!(error instanceof AiError)) console.error(`live final run failed (${error instanceof Error ? error.name : "unknown"})`);
    s.final = { text, proposals: null };
  }
}

/** The final transcript and proposals for the uploading member's note (SR-002), waiting for a final run in progress. */
export async function takeFinal(id: string, memberId: string) {
  const s = sessionFor(id, memberId);
  if (!s) return null;
  if (s.finishing) await s.finishing.catch(() => undefined);
  return s.final;
}

/** Ends the session row: charged seconds (FR-019), the outcome and the last activity; once. */
export async function endSession(id: string, memberId: string, outcome: (typeof LIVE_OUTCOMES)[number], reportedSeconds: number) {
  const now = new Date();
  const [row] = await db
    .select({ reserved: liveSession.reservedSeconds, startedAt: liveSession.startedAt, measured: liveSession.measuredSeconds })
    .from(liveSession)
    .where(and(eq(liveSession.id, id), eq(liveSession.memberId, memberId), isNull(liveSession.endedAt)));
  if (!row) return false;
  const charged = chargeSeconds({ reserved: row.reserved, startedAt: row.startedAt, now, reported: reportedSeconds, measured: row.measured });
  const ended = await db
    .update(liveSession)
    .set({ endedAt: now, lastSeenAt: now, chargedSeconds: charged, outcome, ticketHash: null })
    .where(and(eq(liveSession.id, id), isNull(liveSession.endedAt)))
    .returning({ id: liveSession.id });
  return ended.length > 0;
}
