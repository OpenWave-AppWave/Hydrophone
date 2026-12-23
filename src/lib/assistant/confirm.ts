import { actorIsActive, type Allowed, stillSignedIn } from "@/lib/team";
import { and, eq, inArray, TransactionRollbackError } from "drizzle-orm";
import { createTranslator } from "next-intl";
import { z } from "zod";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import { voiceChange } from "@/db/schema";
import { type Applied, ApplyFailed, type ApplyError, applyChange, type ChangeData, type ChangeKind, countWrite, undoChange } from "@/lib/assistant/changes";
import { type ConversationState, conversationFor } from "@/lib/assistant/conversations";
import { type AssistantCard, formatValue, type PendingView } from "@/lib/assistant/events";
import { matchConfirmation } from "@/lib/assistant/match";
import type { RefEntry } from "@/lib/assistant/refs";
import { db, withoutQueryValues } from "@/lib/db";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { decryptSecret, encryptSecret } from "@/lib/secrets";

/**
 * 014 (FR-018–FR-022, SR-006, SR-007, SR-015), shared with 015: the pending change and its confirmation. One pending
 * change per conversation; its read-back comes from templates and the structured change, never from model text. Only
 * `confirmPending` writes: after a tap, or a voice "yes" the server re-matches inside the heard window; it takes the
 * change out of memory first (a second call gets `not_pending`), then applies it in one transaction with history, and
 * returns a sealed Undo token valid 30 s.
 */
export const PENDING_MS = 2 * 60_000;
export const HEARD_WINDOW_MS = 10_000;
// The client posts /heard and the turn over the network: 2 s slack on the server's own clock (FR-020).
export const HEARD_SLACK_MS = 2_000;
export const UNDO_MS = 30_000;
const UNDO_AAD = "assistant:undo";

export type ChangeRow = { record: string; field: string; before: string | null; after: string | null };
export type PendingChange = {
  id: string;
  kind: ChangeKind;
  targets: RefEntry[];
  rows: ChangeRow[];
  requiresTap: boolean;
  data: ChangeData;
  readback: string;
  createdAt: number;
  expiresAt: number;
  heardAt: number | null;
};

const MESSAGES = { pl, en } as const;
type Values = Record<string, string | number>;
/** Keys built from codes at run time (both message files hold every one); `as never` lifts the typed-key check. */
function translator(locale: "pl" | "en") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] });
  return (key: string, values?: Values) => t(`assistant.readback.${key}` as never, values as never) as string;
}

/** FR-019: the read-back from the structured change and the translated templates. */
export function readBack(pending: Pick<PendingChange, "kind" | "rows" | "requiresTap" | "targets">, locale: "pl" | "en") {
  const t = translator(locale);
  const v = (value: string | null) => (value === null ? t("none") : formatValue(value, locale));
  const [first] = pending.rows;
  const field = (name: string) => pending.rows.find((r) => r.field === name);
  let sentence: string;
  switch (pending.kind) {
    case "create_task":
      sentence = t("create_task", { title: first.after ?? "", due: field("due") ? t("due", { date: v(field("due")!.after) }) : "", about: field("about") ? t("about", { record: field("about")!.after ?? "" }) : "" });
      break;
    case "complete_tasks":
      sentence = pending.rows.length === 1 ? t("complete_task", { title: first.record }) : t("complete_tasks", { count: pending.rows.length, titles: pending.rows.map((r) => `„${r.record}”`).join(", ") });
      break;
    case "reschedule_task":
      sentence = t("reschedule_task", { title: first.record, from: v(first.before), to: v(first.after) });
      break;
    case "move_deal":
      sentence = t(field("lostReason") ? "move_deal_lost" : "move_deal", { deal: first.record, from: first.before ?? "", to: first.after ?? "", reason: field("lostReason")?.after ?? "" });
      break;
    case "update_deal":
      sentence = t("update_deal", { deal: first.record, changes: pending.rows.map((r) => t("change", { field: t(`fields.${r.field}`), from: v(r.before), to: v(r.after) })).join(", ") });
      break;
    case "add_note":
      sentence = t("add_note", { record: first.record, text: first.after ?? "" });
      break;
  }
  return `${sentence} ${t(pending.requiresTap ? "tapOnly" : "ask")}`;
}

export const pendingView = (p: PendingChange): PendingView => ({ id: p.id, kind: p.kind, rows: p.rows, readback: p.readback, requiresTap: p.requiresTap, expiresAt: p.expiresAt });

/** Holds a proposed change; a previous one is replaced (its id returned for the "Zastąpione" card). */
export function proposeChange(state: ConversationState, proposed: PendingChange, now = Date.now()) {
  const replaced = state.pending && state.pending.expiresAt > now ? state.pending.id : null;
  const pending = { ...proposed, createdAt: now, expiresAt: now + PENDING_MS, heardAt: null, readback: readBack(proposed, state.locale) };
  state.pending = pending;
  return { pending, replaced };
}

export function pendingFor(id: string, memberId: string, now = Date.now()) {
  const state = conversationFor(id, memberId, now);
  if (!state?.pending) return null;
  if (state.pending.expiresAt <= now) {
    state.pending = null;
    return null;
  }
  return state.pending;
}

/** The read-back finished playing (or, without speech, its card rendered): the voice window starts now (server clock). */
export function markHeard(id: string, memberId: string, pendingId: string, at = Date.now()) {
  const pending = pendingFor(id, memberId, at);
  if (!pending || pending.id !== pendingId) return false;
  pending.heardAt = at;
  return true;
}

/** 015: the spoken read-back did not match the template, so only a tap confirms. Never lowered. */
export function requireTap(id: string, memberId: string, pendingId: string) {
  const pending = pendingFor(id, memberId);
  if (!pending || pending.id !== pendingId) return false;
  pending.requiresTap = true;
  return true;
}

export function cancelPending(id: string, memberId: string, pendingId?: string) {
  const state = conversationFor(id, memberId);
  if (!state?.pending || (pendingId && state.pending.id !== pendingId)) return false;
  state.pending = null;
  return true;
}

export type ConfirmError = ApplyError | "not_found" | "not_pending" | "expired" | "tap_only" | "not_heard";
export type ConfirmResult = { ok: true; card: Extract<AssistantCard, { kind: "applied" }>; undo: string } | { ok: false; error: ConfirmError };

const undoToken = z.object({ c: z.uuid(), m: z.string().max(100), k: z.string(), a: z.object({ stamps: z.array(z.object({ type: z.enum(["task", "deal", "note"]), id: z.uuid(), at: z.string() })), changeIds: z.array(z.uuid()), extra: z.unknown().optional() }), at: z.number() });

/**
 * FR-021, SR-006, SR-007: writes the pending change. `via: "voice"` only from server code (the matcher in `runTurn` or
 * 015's): the transcript must match "yes", the change must not need a tap, and its read-back must have been heard at
 * most 10 s (+2 s slack) ago. A refused voice "yes" leaves the change pending; anything else takes it.
 */
export async function confirmPending(conversationId: string, memberId: string, via: "voice" | "tap", transcript?: string, pendingId?: string, now = Date.now()): Promise<ConfirmResult> {
  const state = conversationFor(conversationId, memberId, now);
  if (!state) return { ok: false, error: "not_found" };
  const pending = state.pending;
  if (!pending || (pendingId && pending.id !== pendingId)) return { ok: false, error: "not_pending" };
  if (pending.expiresAt <= now) {
    state.pending = null;
    return { ok: false, error: "expired" };
  }
  if (via === "voice") {
    if (pending.requiresTap) return { ok: false, error: "tap_only" };
    if (matchConfirmation(transcript ?? "", state.locale) !== "yes") return { ok: false, error: "not_pending" };
    if (pending.heardAt === null || now - pending.heardAt > HEARD_WINDOW_MS + HEARD_SLACK_MS || now < pending.heardAt) return { ok: false, error: "not_heard" };
  }
  // The atomic take: from here on this change can be written by this call only.
  state.pending = null;
  let applied: Applied;
  try {
    applied = await withoutQueryValues(
      db.transaction(async (tx) => {
        // The sign-in the conversation was opened with (the relay has no cookie of its own).
        if (!(await (state.sessionId ? stillSignedIn(tx, memberId, state.sessionId) : actorIsActive(tx, memberId)))) throw new ApplyFailed("not_found");
        const result = await applyChange({ tx, actorId: memberId, conversationId, via }, pending.data);
        await countWrite(tx, conversationId);
        return result;
      }),
    );
  } catch (error) {
    if (error instanceof ApplyFailed) return { ok: false, error: error.code };
    throw error;
  }
  const undo = encryptSecret(JSON.stringify({ c: conversationId, m: memberId, k: pending.kind, a: applied, at: now }), UNDO_AAD);
  state.lastUndo = { token: undo, at: now };
  return { ok: true, undo, card: { kind: "applied", pendingId: pending.id, rows: pending.rows, undo, undoUntil: now + UNDO_MS } };
}

export type UndoResult = { ok: true } | { ok: false; error: "invalid" | "expired" | "changed" };

/**
 * FR-022, SR-015: Undo from the sealed token alone (it works after the conversation ended): the member's own, at most
 * 30 s old, once (its history rows are removed on use), and only while every record still holds what was written.
 */
export async function undoAssistantChange(token: string, memberId: string, now = Date.now(), allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<UndoResult> {
  let undo: z.infer<typeof undoToken>;
  try {
    undo = undoToken.parse(JSON.parse(decryptSecret(token, UNDO_AAD)));
  } catch {
    return { ok: false, error: "invalid" };
  }
  if (undo.m !== memberId) return { ok: false, error: "invalid" };
  if (now - undo.at > UNDO_MS || now < undo.at) return { ok: false, error: "expired" };
  const purged: Subject[] = [];
  const done = await withoutQueryValues(
    db.transaction(async (tx) => {
      if (!(await allowed(tx))) return false;
      const ids = undo.a.changeIds;
      const rows = ids.length ? await tx.select({ id: voiceChange.id }).from(voiceChange).where(and(inArray(voiceChange.id, ids), eq(voiceChange.source, "assistant"), eq(voiceChange.conversationId, undo.c))).for("update") : [];
      if (rows.length !== ids.length) return false;
      if (!(await undoChange(tx, memberId, undo.k as ChangeKind, undo.a as Applied, purged))) {
        tx.rollback();
      }
      await tx.delete(voiceChange).where(inArray(voiceChange.id, ids));
      return true;
    }),
  ).catch((error) => {
    if (error instanceof TransactionRollbackError) return false;
    throw error;
  });
  if (!done) return { ok: false, error: "changed" };
  await queueAnalyses(purged);
  const state = conversationFor(undo.c, memberId, now);
  if (state?.lastUndo?.token === token) state.lastUndo = null;
  return { ok: true };
}
