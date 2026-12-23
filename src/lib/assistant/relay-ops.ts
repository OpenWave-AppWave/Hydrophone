import { and, eq, isNull, sql } from "drizzle-orm";
import { assistantConversation } from "@/db/schema";
import { markHeard, pendingFor, pendingView, requireTap } from "@/lib/assistant/confirm";
import { addCounters, beginTurn, type ConversationState, holdSentences, recordTurn } from "@/lib/assistant/conversations";
import type { AssistantEvent } from "@/lib/assistant/events";
import { callTool, MAX_TOOL_CALLS, matchTurn, say, translator } from "@/lib/assistant/loop";
import { systemPrompt } from "@/lib/assistant/prompt";
import { COST_CAP_USD, type FallbackReason, REALTIME_RULES, REALTIME_VOICE_CONFIRM, readBackMatches, type RelayAnswer, type RelayOp, realtimeTools } from "@/lib/assistant/realtime";
import { formatValue } from "@/lib/assistant/events";
import { split } from "@/lib/assistant/sentences";
import { TOOL_DEFINITIONS, toolMessage } from "@/lib/assistant/tools";
import { db, withoutQueryValues } from "@/lib/db";

/**
 * 015 (FR-009, FR-013–FR-015, FR-021, FR-023, SR-002, SR-004): what the relay may ask web to do for a realtime
 * conversation, on 014's store and tool layer. The model never decides a write: a turn runs 014's matchers first, a tool
 * goes through `callTool`, a spoken read-back opens the voice window only when it matched the template. The route
 * (`/api/assistant/[id]/relay`) has already checked the signature, the member and the engine.
 */
type Answer<K extends RelayOp["op"]> = RelayAnswer<K>;
type Op<K extends RelayOp["op"]> = Extract<RelayOp, { op: K }>;

// Notes are for the model only: English, plain.
const NOTES = {
  confirmed: "Hydrophone note: the member confirmed the pending change by voice. It is saved.",
  tapOnly: "Hydrophone note: the member said yes, but this change can only be confirmed by tapping Confirm on screen. Nothing is saved yet.",
  failed: (error: string) => `Hydrophone note: the change could not be saved (${error}). Nothing was written.`,
  cancelled: "Hydrophone note: the member cancelled the pending change. Nothing was saved.",
  undone: "Hydrophone note: the last saved change was undone.",
  undoFailed: "Hydrophone note: the last change could not be undone because the record changed since.",
} as const;
export const TAP_NOTES = {
  confirmed: "Hydrophone note: the member confirmed the pending change by tapping. It is saved.",
  cancelled: "Hydrophone note: the member cancelled the pending change by tapping. Nothing was saved.",
  undone: "Hydrophone note: the member tapped Undo. The last saved change was undone.",
} as const;

export function start(state: ConversationState, now = new Date()): Answer<"start"> {
  return { instructions: `${systemPrompt(state, now)}\n\n${REALTIME_RULES[state.locale]}`, locale: state.locale, tools: realtimeTools(TOOL_DEFINITIONS) };
}

/** FR-008, FR-009: matchers first (not counted), then 014's `beginTurn`; plus the notes of what happened on screen. */
export async function turn(state: ConversationState, memberId: string, text: string, now = Date.now()): Promise<Answer<"turn"> | null> {
  const notes = state.notes;
  state.notes = [];
  const events: AssistantEvent[] = [];
  const done = (ended?: "goodbye" | "limit") => events.push({ type: "done", turnsLeft: state.turnsLeft, ...(ended && { ended }) });
  const outcome = text.trim() ? await matchTurn(state, memberId, text, "voice", now) : null;
  if (outcome) {
    if (outcome.kind === "goodbye") {
      done("goodbye");
      return { action: "goodbye", notes, events };
    }
    if (outcome.kind === "confirmed") {
      events.push({ type: "card", card: outcome.card });
      notes.push(NOTES.confirmed);
    } else if (outcome.kind === "refused") {
      if (outcome.error !== "tap_only") events.push({ type: "card", card: { kind: "cancelled", pendingId: outcome.pendingId, reason: outcome.error } });
      notes.push(outcome.error === "tap_only" ? NOTES.tapOnly : NOTES.failed(outcome.error));
    } else if (outcome.kind === "cancelled") {
      events.push({ type: "card", card: { kind: "cancelled", pendingId: outcome.pendingId, reason: "cancelled" } });
      notes.push(NOTES.cancelled);
    } else notes.push(outcome.ok ? NOTES.undone : NOTES.undoFailed);
    done();
    return { action: outcome.kind, notes: notes.slice(-5), events };
  }
  const begin = await beginTurn(state.id, memberId, text, "realtime");
  if (!begin.ok) {
    if (begin.error === "not_found") return null;
    events.push({ type: "card", card: { kind: "notice", code: begin.error } });
    // A caption only: the realtime engine never fetches /speech.
    say(state, (event) => events.push(event.type === "say" ? { ...event, speak: false } : event), translator(state.locale)(`limits.${begin.error}`));
    done("limit");
    return { action: "limit", notes: [], events };
  }
  if (text.trim()) recordTurn(state.id, memberId, { role: "user", text, source: "realtime" });
  done();
  return { action: "respond", notes: notes.slice(-5), events };
}

/** FR-013: one function call through 014's `callTool`; a proposed change comes back with its read-back (FR-014). */
export async function tool(state: ConversationState, memberId: string, { name, arguments: args }: Op<"tool">): Promise<Answer<"tool">> {
  const { result, events } = await callTool(state.id, memberId, name, args);
  const { data } = result;
  const refused = typeof data === "object" && data !== null && "error" in data && data.error === "tool_limit";
  if (!refused) await addCounters(state.id, { toolCalls: 1, llmCost: 0 });
  const pending = result.pending && state.pending ? state.pending : null;
  return {
    output: toolMessage(result.data),
    events,
    readBack: pending ? { pendingId: pending.id, text: pending.readback } : null,
    toolsExhausted: refused || state.turnTools >= MAX_TOOL_CALLS,
  };
}

/** FR-010, FR-023: the reply's words into the history, its cost onto the row, and 014 `say` events as captions. */
export async function reply(state: ConversationState, memberId: string, { text, readBack, costUsd }: Op<"reply">): Promise<Answer<"reply">> {
  if (text.trim()) recordTurn(state.id, memberId, { role: "assistant", text, source: "realtime" });
  const [row] = await withoutQueryValues(
    db
      .update(assistantConversation)
      .set({ realtimeCost: sql`${assistantConversation.realtimeCost} + ${costUsd}`, lastSeenAt: new Date() })
      .where(eq(assistantConversation.id, state.id))
      .returning({ cost: assistantConversation.realtimeCost }),
  );
  const readback = readBack !== null;
  const events: AssistantEvent[] = holdSentences(
    state,
    split(text).map((sentence) => ({ text: sentence, speak: false, readback })),
  )
    .slice(0, 40)
    .map((s) => ({ type: "say", seq: s.seq, text: s.text, readback, speak: false }));
  return { capReached: (row?.cost ?? 0) >= COST_CAP_USD, events };
}

/** FR-014, SR-004: the read-back played to the end; the voice window opens only when its words match the template. */
export function heard(state: ConversationState, memberId: string, { pendingId, transcript }: Op<"heard">, now = Date.now()): Answer<"heard"> {
  const pending = pendingFor(state.id, memberId, now);
  if (!pending || pending.id !== pendingId) return { voice: false, events: [] };
  if (REALTIME_VOICE_CONFIRM && !pending.requiresTap && readBackMatches(transcript, pending.readback, pending.rows.flatMap((r) => [r.record, r.after ? formatValue(r.after, state.locale) : ""]))) {
    markHeard(state.id, memberId, pendingId, now);
    return { voice: true, events: [] };
  }
  requireTap(state.id, memberId, pendingId);
  return { voice: false, events: [{ type: "pending", pending: pendingView(pending) }] };
}

/** FR-018: the conversation continues cascaded; the first reason and time stay on the row. */
export async function fallback(state: ConversationState, reason: FallbackReason) {
  state.fellBack = true;
  await recordFallback(state.id, reason);
  return {};
}

/** The first fallback of a conversation (also the start's `unavailable`), for Integrations and the breaker display. */
export async function recordFallback(id: string, reason: FallbackReason) {
  await withoutQueryValues(
    db
      .update(assistantConversation)
      .set({ fallbackReason: reason, fallbackAt: new Date() })
      .where(and(eq(assistantConversation.id, id), isNull(assistantConversation.fallbackAt))),
  );
}
