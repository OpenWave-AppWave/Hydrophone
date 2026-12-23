import { sameSession } from "@/lib/team";
import { and, eq } from "drizzle-orm";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import { company, deal, person } from "@/db/schema";
import { chatTools as requestTools, type ToolChatMessage, type ToolChoice } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { cancelPending, type ConfirmError, confirmPending, pendingView, proposeChange, undoAssistantChange, UNDO_MS } from "@/lib/assistant/confirm";
import { addCounters, beginTurn, type ConversationState, conversationFor, holdSentences, recordTurn } from "@/lib/assistant/conversations";
import type { AssistantEvent } from "@/lib/assistant/events";
import { matchConfirmation, matchGoodbye, normalise } from "@/lib/assistant/match";
import { assistantMessages } from "@/lib/assistant/prompt";
import { refOf } from "@/lib/assistant/refs";
import { BRIEF_CAP, SPEECH_CAP, sentences } from "@/lib/assistant/sentences";
import { chatTools, runTool, type ToolResult, toolMessage } from "@/lib/assistant/tools";
import { fullName } from "@/lib/crm-input";
import { db } from "@/lib/db";

/**
 * 014 (FR-011, FR-012, FR-019, FR-020), the cascaded engine: one turn of the conversation. Matcher turns (yes, no,
 * undo, goodbye) run first and call no model; then the turn is counted and the model runs with the tools, at most 3 tool
 * calls and 4 requests, 15 s per request and 30 s for the turn. The answer goes out as events: tool progress, cards,
 * navigation, the pending change and the sentences to speak. On a propose turn the model's text is dropped and the
 * read-back is the answer. Logs hold ids and counters only.
 */
export const MAX_TOOL_CALLS = 3;
export const MAX_REQUESTS = 4;
export const TURN_MS = 30_000;
export const MIN_TEXT = 2;

type Emit = (event: AssistantEvent) => void;
type Chat = typeof requestTools;
const MESSAGES = { pl, en } as const;
type Values = Record<string, string | number>;
/** Keys built from codes at run time (both message files hold every one); `as never` lifts the typed-key check. */
export function translator(locale: "pl" | "en") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] });
  return (key: string, values?: Values) => t(`assistant.server.${key}` as never, values as never) as string;
}
const ERROR_CODES = new Set(["invalid_key", "quota_exceeded", "no_zdr_endpoint", "unreachable", "timeout", "model_not_found", "rate_limited", "invalid_output", "not_configured"]);

/** Speaks (and shows) template sentences: matcher answers, limits, errors. */
export function say(state: ConversationState, emit: Emit, text: string, readback = false, cap = SPEECH_CAP) {
  for (const s of holdSentences(state, sentences(text, cap).map((p) => ({ ...p, readback })))) emit({ type: "say", seq: s.seq, text: s.text, readback, speak: s.speak });
}

/**
 * The contract 015 uses (SR-002, FR-011): the conversation's binding, the per-turn cap of 3 calls, the tool's run and the
 * bookkeeping of what it produced (a proposed change becomes the pending one). Returns the result and the events the
 * caller emits; never throws for a refused call.
 */
export async function callTool(conversationId: string, memberId: string, name: string, rawArgs: string): Promise<{ result: ToolResult; events: AssistantEvent[] }> {
  const state = conversationFor(conversationId, memberId);
  if (!state) return { result: { data: { error: "not_found" } }, events: [] };
  if (state.turnTools >= MAX_TOOL_CALLS) return { result: { data: { error: "tool_limit" } }, events: [] };
  state.turnTools += 1;
  const result = await runTool({ memberId, conversationId, locale: state.locale, now: new Date(), refs: state.refs }, name, rawArgs);
  const events: AssistantEvent[] = [];
  if (result.kind && /^[a-z_]{1,40}$/.test(name)) events.push({ type: "tool", name, kind: result.kind });
  if (result.card) events.push({ type: "card", card: result.card });
  if (result.href) events.push({ type: "navigate", href: result.href, label: (result.label ?? "").slice(0, 300) });
  if (result.pending) {
    const { pending, replaced } = proposeChange(state, result.pending);
    if (replaced) events.push({ type: "card", card: { kind: "cancelled", pendingId: replaced, reason: "replaced" } });
    events.push({ type: "pending", pending: pendingView(pending) });
    // FR-017: the model learns only that a change waits and what is read back.
    return { result: { ...result, data: { pending: true, readback: pending.readback } }, events };
  }
  return { result, events };
}

/** FR-010, A-14: the record of the page the member is on, validated, as the conversation's context with a ref. */
export async function setPage(state: ConversationState, page: { type: "person" | "company" | "deal"; id: string } | null | undefined) {
  if (!page) return;
  if (state.page?.type === page.type && state.page.id === page.id) return;
  const [row] =
    page.type === "person"
      ? await db.select({ firstName: person.firstName, lastName: person.lastName }).from(person).where(eq(person.id, page.id)).then((r) => r.map((p) => ({ label: fullName(p) })))
      : page.type === "company"
        ? await db.select({ label: company.name }).from(company).where(eq(company.id, page.id))
        : await db.select({ label: deal.title }).from(deal).where(and(eq(deal.id, page.id)));
  if (!row) return;
  refOf(state.refs, page.type, page.id, row.label);
  state.page = { type: page.type, id: page.id, label: row.label };
}

type Options = { signal?: AbortSignal; chat?: Chat; now?: () => number };

export type MatchOutcome =
  | { kind: "confirmed"; card: Extract<AssistantEvent, { type: "card" }>["card"] }
  | { kind: "refused"; error: Exclude<ConfirmError, "not_heard">; pendingId: string }
  | { kind: "cancelled"; pendingId: string }
  | { kind: "undone"; ok: boolean }
  | { kind: "goodbye" };

/**
 * Matcher turns (FR-020), shared with 015's realtime `turn` op: yes, no, undo and goodbye are decided here, without the
 * model and without counting; null is a normal turn. Past the heard window "tak" is a normal turn too.
 */
export async function matchTurn(state: ConversationState, memberId: string, text: string, via: "voice" | "typed", now: number): Promise<MatchOutcome | null> {
  const answer = via === "voice" ? matchConfirmation(text, state.locale) : null;
  const pending = state.pending && state.pending.expiresAt > now ? state.pending : null;
  if (pending && answer === "yes") {
    const result = await confirmPending(state.id, memberId, "voice", text, pending.id, now);
    if (result.ok) return { kind: "confirmed", card: result.card };
    if (result.error !== "not_heard") return { kind: "refused", error: result.error, pendingId: pending.id };
  }
  if (pending && answer === "no") {
    cancelPending(state.id, memberId, pending.id);
    return { kind: "cancelled", pendingId: pending.id };
  }
  if (answer === "undo" && state.lastUndo && now - state.lastUndo.at <= UNDO_MS) {
    const result = await undoAssistantChange(state.lastUndo.token, memberId, now, state.sessionId ? sameSession({ id: memberId }, { id: state.sessionId }) : undefined);
    state.lastUndo = null;
    return { kind: "undone", ok: result.ok };
  }
  return matchGoodbye(text, state.locale) ? { kind: "goodbye" } : null;
}

/** The cascaded rendering of a matcher turn: template sentences; true when the turn is done. */
async function matched(state: ConversationState, memberId: string, text: string, via: "voice" | "typed", emit: Emit, now: number) {
  const outcome = await matchTurn(state, memberId, text, via, now);
  if (!outcome) return false;
  const t = translator(state.locale);
  switch (outcome.kind) {
    case "confirmed":
      emit({ type: "card", card: outcome.card });
      say(state, emit, t("saved"));
      break;
    case "refused":
      say(state, emit, outcome.error === "tap_only" ? t("tapOnly") : t(`confirm.${outcome.error}`));
      if (outcome.error !== "tap_only") emit({ type: "card", card: { kind: "cancelled", pendingId: outcome.pendingId, reason: outcome.error } });
      break;
    case "cancelled":
      emit({ type: "card", card: { kind: "cancelled", pendingId: outcome.pendingId, reason: "cancelled" } });
      say(state, emit, t("cancelled"));
      break;
    case "undone":
      say(state, emit, outcome.ok ? t("undone") : t("undoChanged"));
      break;
    case "goodbye":
      say(state, emit, t("goodbye"));
      break;
  }
  emit({ type: "done", turnsLeft: state.turnsLeft, ...(outcome.kind === "goodbye" && { ended: "goodbye" as const }) });
  return true;
}

/** One turn: matcher, count, model loop, answer. `emit` writes one NDJSON line per event. */
export async function runTurn(conversationId: string, memberId: string, text: string, via: "voice" | "typed", emit: Emit, { signal, chat = requestTools, now = Date.now }: Options = {}) {
  const state = conversationFor(conversationId, memberId);
  if (!state) {
    emit({ type: "error", code: "not_found" });
    return;
  }
  const t = translator(state.locale);
  if (normalise(text).length < MIN_TEXT) return emit({ type: "done", turnsLeft: state.turnsLeft });
  if (await matched(state, memberId, text, via, emit, now())) return;

  const begin = await beginTurn(conversationId, memberId, text, via);
  if (!begin.ok) {
    if (begin.error === "not_found") return emit({ type: "error", code: "not_found" });
    emit({ type: "card", card: { kind: "notice", code: begin.error } });
    say(state, emit, t(`limits.${begin.error}`));
    return emit({ type: "done", turnsLeft: state.turnsLeft, ...(via === "voice" && { ended: "limit" as const }) });
  }

  const { assistant } = await aiConfig();
  if (!assistant.key) {
    emit({ type: "error", code: "assistant_no_key" });
    say(state, emit, t("errors.not_configured"));
    return emit({ type: "done", turnsLeft: state.turnsLeft });
  }
  const turnSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(TURN_MS)]) : AbortSignal.timeout(TURN_MS);
  const messages: ToolChatMessage[] = assistantMessages(state, text, new Date(now()));
  const turnMessages: ToolChatMessage[] = [];
  let cost = 0;
  let calls = 0;
  let invalid = 0;
  let proposed: string | null = null;
  let brief = false;
  let answer = "";
  let toolChoice: ToolChoice = "auto";
  try {
    for (let request = 0; request < MAX_REQUESTS; request++) {
      if (request === MAX_REQUESTS - 1) toolChoice = "none";
      const reply = await chat({ provider: "openrouter", key: assistant.key }, assistant.model, messages, chatTools(), { toolChoice, signal: turnSignal });
      cost += reply.cost;
      if (!reply.toolCalls.length) {
        answer = reply.content;
        break;
      }
      const call: ToolChatMessage = { role: "assistant", content: reply.content || null, tool_calls: reply.toolCalls };
      messages.push(call);
      turnMessages.push(call);
      for (const c of reply.toolCalls) {
        let data: unknown = { error: "tool_limit" };
        if (calls < MAX_TOOL_CALLS) {
          calls += 1;
          const { result, events } = await callTool(conversationId, memberId, c.function.name, c.function.arguments);
          events.forEach(emit);
          if (result.invalid) invalid += 1;
          if (result.pending) proposed = state.pending?.readback ?? null;
          if (c.function.name === "morning_brief" || c.function.name === "meeting_brief") brief = true;
          data = result.data;
        }
        const message: ToolChatMessage = { role: "tool", tool_call_id: c.id, content: toolMessage(data) };
        messages.push(message);
        turnMessages.push(message);
      }
      // FR-035: arguments refused twice in one turn end it.
      if (invalid >= 2) throw new AiError("invalid_output", cost);
      if (calls >= MAX_TOOL_CALLS) toolChoice = "none";
    }
  } catch (error) {
    const code = error instanceof AiError ? error.code : turnSignal.aborted ? "timeout" : null;
    if (!code) throw error;
    cost += error instanceof AiError ? error.cost : 0;
    await addCounters(conversationId, { toolCalls: calls, llmCost: cost }).catch(() => undefined);
    console.info(`assistant ${conversationId} turn error ${code} tools=${calls}`);
    emit({ type: "error", code: ERROR_CODES.has(code) ? code : "bad_response" });
    say(state, emit, t(`errors.${ERROR_CODES.has(code) ? code : "bad_response"}`));
    // The member's words stay in the context; the failed answer does not.
    recordTurn(conversationId, memberId, { role: "user", text });
    return emit({ type: "done", turnsLeft: state.turnsLeft });
  }

  // FR-019: a propose turn answers with the read-back only; the model's own words are dropped.
  const final = proposed ?? (answer.trim() || t("empty"));
  recordTurn(conversationId, memberId, { role: "user", text });
  state.history.push(...turnMessages.map((message) => ({ turn: state.turn, message })));
  recordTurn(conversationId, memberId, { role: "assistant", text: final });
  say(state, emit, final, Boolean(proposed), brief ? BRIEF_CAP : SPEECH_CAP);
  await addCounters(conversationId, { toolCalls: calls, llmCost: cost });
  console.info(`assistant ${conversationId} turn tools=${calls} cost=${cost.toFixed(5)}`);
  emit({ type: "done", turnsLeft: state.turnsLeft });
}
