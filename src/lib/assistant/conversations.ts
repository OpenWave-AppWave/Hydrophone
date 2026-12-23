import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { assistantConversation } from "@/db/schema";
import type { ToolChatMessage } from "@/lib/ai/chat";
import type { PendingChange } from "@/lib/assistant/confirm";
import type { EndReason } from "@/lib/assistant/events";
import type { Engine } from "@/lib/assistant/realtime";
import { newRefs, type RefEntry, type Refs } from "@/lib/assistant/refs";
import { assistantSetting } from "@/lib/assistant/settings";
import { db, withoutQueryValues } from "@/lib/db";
import { endSession } from "@/lib/live/sessions";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 014 (FR-009, FR-010, FR-032, FR-033, SR-002): the conversation store, shared with 015. What was said, the refs, the
 * pending change and the sentences to speak live only in this process's memory; `assistant_conversation` holds counters.
 * Every entry point checks that the conversation belongs to the caller (another member's id is `null`, like an unknown
 * one). shortcut: in-memory, correct for the single web container (same as 011's live sessions and rate-limit.ts).
 */
export const MAX_TURNS = 40;
export const MAX_OPEN_PER_MEMBER = 2;
export const MAX_CONVERSATIONS = 100;
export const IDLE_MS = 30 * 60_000;
export const MAX_TTS_CHARS = 12_000;
export const MAX_SEQ = 200;
export const MAX_SENTENCE_CHARS = 250;
export const RETENTION_DAYS = 90;

export type Source = "voice" | "typed" | "realtime";
export type Sentence = { text: string; speak: boolean; readback: boolean; used: boolean };
export type Entry = { turn: number; message: ToolChatMessage };
export type ConversationState = {
  id: string;
  memberId: string;
  // The sign-in it was opened with: the relay has no cookie, so its route asks whether this one still holds.
  sessionId: string | null;
  memberName: string;
  locale: "pl" | "en";
  mode: "voice" | "typed";
  liveSessionId: string | null;
  page: RefEntry | null;
  refs: Refs;
  history: Entry[];
  turn: number;
  // Tool calls of the current turn (FR-011's cap), reset by beginTurn; turns left today as last counted.
  turnTools: number;
  turnsLeft: number;
  inFlight: boolean;
  pending: PendingChange | null;
  lastUndo: { token: string; at: number } | null;
  sentences: Map<number, Sentence>;
  nextSeq: number;
  ttsChars: number;
  startedAt: number;
  seenAt: number;
  // 015: the engine it started with; after a fallback it runs as cascaded (014's /heard works again).
  engine: Engine;
  fellBack: boolean;
  // The last signed sequence number the relay used (SR-001), and what happened on screen since the last relay turn.
  relaySeq: number;
  notes: string[];
};

const conversations = new Map<string, ConversationState>();

/** Ends what idled past 30 minutes (reason `idle`); their rows get the end, their live sessions the charge. */
function sweep(now: number) {
  for (const [id, s] of conversations) if (now - s.seenAt > IDLE_MS) void endConversation(id, s.memberId, "idle").catch(() => undefined);
}

// Being opened: counted from the first check on, or many at once would each find room.
const opening = new Map<string, number>();
/** Takes one of the member's places for a new conversation until `openConversation` ran; null when both are taken. */
export function takePlace(memberId: string, now = Date.now()) {
  sweep(now);
  const waiting = opening.get(memberId) ?? 0;
  if ([...conversations.values()].filter((s) => s.memberId === memberId).length + waiting >= MAX_OPEN_PER_MEMBER) return null;
  opening.set(memberId, waiting + 1);
  return () => {
    const left = opening.get(memberId)! - 1;
    if (left) opening.set(memberId, left);
    else opening.delete(memberId);
  };
}

export function openConversation(init: Pick<ConversationState, "id" | "memberId" | "memberName" | "locale" | "mode" | "liveSessionId" | "page" | "turnsLeft"> & { engine?: Engine; sessionId?: string }, now = Date.now()) {
  sweep(now);
  // Past 100 the least recently active one goes (it ends as idle).
  while (conversations.size >= MAX_CONVERSATIONS) {
    const oldest = [...conversations.values()].sort((a, b) => a.seenAt - b.seenAt)[0];
    void endConversation(oldest.id, oldest.memberId, "idle").catch(() => undefined);
    conversations.delete(oldest.id);
  }
  const state: ConversationState = {
    engine: "cascaded",
    sessionId: null,
    ...init,
    refs: newRefs(),
    history: [],
    turn: 0,
    turnTools: 0,
    inFlight: false,
    pending: null,
    lastUndo: null,
    sentences: new Map(),
    nextSeq: 0,
    ttsChars: 0,
    startedAt: now,
    seenAt: now,
    fellBack: false,
    relaySeq: 0,
    notes: [],
  };
  conversations.set(state.id, state);
  return state;
}

export function conversationFor(id: string, memberId: string, now = Date.now()) {
  const s = conversations.get(id);
  if (!s || s.memberId !== memberId) return null;
  if (now - s.seenAt > IDLE_MS) {
    void endConversation(id, memberId, "idle").catch(() => undefined);
    return null;
  }
  s.seenAt = now;
  return s;
}

export type BeginTurn = { ok: true; turnsLeft: number } | { ok: false; error: "not_found" | "assistant_used_up" | "turn_limit" };

/**
 * FR-032, SR-008: counts one turn: refused past 40 in the conversation or the member's turns per Warsaw day (all their
 * conversations). The check and the increment are one statement under the member's advisory lock, so two tabs cannot
 * pass the cap together.
 */
export async function beginTurn(id: string, memberId: string, _text: string, _source: Source, now = new Date()): Promise<BeginTurn> {
  const state = conversationFor(id, memberId, now.getTime());
  if (!state) return { ok: false, error: "not_found" };
  if (state.turn >= MAX_TURNS) return { ok: false, error: "turn_limit" };
  const { turnsPerDay } = await assistantSetting();
  const midnight = warsawMidnight(warsawToday(now));
  const counted = await withoutQueryValues(
    db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`assistant_turns:${memberId}`}))`);
      const used = sql`(select coalesce(sum(c.turns), 0) from assistant_conversation c where c.member_id = ${memberId} and c.started_at >= ${midnight.toISOString()}::timestamp)`;
      const [row] = await tx
        .update(assistantConversation)
        .set({ turns: sql`${assistantConversation.turns} + 1`, lastSeenAt: now })
        .where(and(eq(assistantConversation.id, id), eq(assistantConversation.memberId, memberId), lt(assistantConversation.turns, MAX_TURNS), sql`${used} < ${turnsPerDay}`))
        .returning({ turns: assistantConversation.turns, used: sql<number>`${used}::int` });
      return row ?? null;
    }),
  );
  if (!counted) {
    if (state.turn < MAX_TURNS) state.turnsLeft = 0;
    return { ok: false, error: state.turn >= MAX_TURNS ? "turn_limit" : "assistant_used_up" };
  }
  state.turn += 1;
  state.turnTools = 0;
  // `used` was read before this increment.
  state.turnsLeft = Math.max(0, turnsPerDay - counted.used - 1);
  return { ok: true, turnsLeft: state.turnsLeft };
}

/** Adds a member or assistant message to the conversation's context (memory only, FR-009). */
export function recordTurn(id: string, memberId: string, { role, text }: { role: "user" | "assistant"; text: string; source?: Source }) {
  const state = conversationFor(id, memberId);
  if (!state) return false;
  state.history.push({ turn: state.turn, message: { role, content: text } });
  return true;
}

/** LLM cost and tool calls of a turn, one update (FR-033). */
export async function addCounters(id: string, { toolCalls, llmCost }: { toolCalls: number; llmCost: number }) {
  if (!toolCalls && !llmCost) return;
  await db
    .update(assistantConversation)
    .set({ toolCalls: sql`${assistantConversation.toolCalls} + ${toolCalls}`, llmCost: sql`${assistantConversation.llmCost} + ${llmCost}` })
    .where(eq(assistantConversation.id, id));
}

/** Holds sentences to speak; each gets a sequence number the client asks for once (SR-009). */
export function holdSentences(state: ConversationState, list: { text: string; speak: boolean; readback?: boolean }[]) {
  return list.map((s) => {
    const seq = state.nextSeq;
    if (seq <= MAX_SEQ) {
      state.sentences.set(seq, { text: s.text, speak: s.speak && s.text.length <= MAX_SENTENCE_CHARS, readback: Boolean(s.readback), used: false });
      state.nextSeq += 1;
    }
    return { seq: Math.min(seq, MAX_SEQ), ...s, speak: s.speak && seq <= MAX_SEQ };
  });
}

export type TakeSentence = { ok: true; text: string; readback: boolean } | { ok: false; error: "not_found" | "used" | "speech_limit" };

/** The sentence to synthesize, once per sequence number, within 12 000 characters per conversation (SR-009). */
export async function takeSentence(id: string, memberId: string, seq: number): Promise<TakeSentence> {
  const state = conversationFor(id, memberId);
  const sentence = state?.sentences.get(seq);
  if (!state || !sentence || !sentence.speak) return { ok: false, error: "not_found" };
  if (sentence.used) return { ok: false, error: "used" };
  if (state.ttsChars + sentence.text.length > MAX_TTS_CHARS) return { ok: false, error: "speech_limit" };
  sentence.used = true;
  state.ttsChars += sentence.text.length;
  await db
    .update(assistantConversation)
    .set({ ttsChars: sql`least(${MAX_TTS_CHARS}, ${assistantConversation.ttsChars} + ${sentence.text.length})` })
    .where(eq(assistantConversation.id, id));
  return { ok: true, text: sentence.text, readback: sentence.readback };
}

/**
 * Ends a conversation once: the row's end and reason, the live session charged with 011's clamp (relay-measured seconds
 * preferred) and outcome `assistant`, and the memory dropped (a pending change with it, unwritten).
 */
export async function endConversation(id: string, memberId: string, reason: EndReason) {
  const state = conversations.get(id);
  if (state && state.memberId !== memberId) return false;
  conversations.delete(id);
  const [row] = await withoutQueryValues(
    db
      .update(assistantConversation)
      .set({ endedAt: new Date(), endReason: reason, lastSeenAt: new Date() })
      .where(and(eq(assistantConversation.id, id), eq(assistantConversation.memberId, memberId), isNull(assistantConversation.endedAt)))
      .returning({ liveSessionId: assistantConversation.liveSessionId }),
  );
  if (!row) return false;
  if (row.liveSessionId) await withoutQueryValues(endSession(row.liveSessionId, memberId, "assistant"));
  return true;
}

/** The daily cleanup: counter rows are kept 90 days (FR-033). */
export async function cleanupConversations(now = new Date()) {
  const rows = await db
    .delete(assistantConversation)
    .where(lt(assistantConversation.startedAt, new Date(now.getTime() - RETENTION_DAYS * 86_400_000)))
    .returning({ id: assistantConversation.id });
  return rows.length;
}

export const MAX_NOTES = 5;
/** 015 (FR-015): something the member did on screen (tap confirm, cancel, Undo), told to the realtime model next turn. */
export function noteForModel(state: ConversationState, note: string) {
  if (state.engine !== "realtime" || state.fellBack) return;
  state.notes = [...state.notes, note].slice(-MAX_NOTES);
}

/** Tests only: the store's size and a way to forget everything. */
export const heldConversations = () => conversations.size;
export const forgetAll = () => conversations.clear();
