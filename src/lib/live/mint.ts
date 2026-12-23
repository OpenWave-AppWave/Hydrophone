import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { liveSession } from "@/db/schema";
import { AiError, type AiErrorCode, aiRequest, readJson, realtimeUrl, relayUrl } from "@/lib/ai/providers";
import { aiConfig, providerKey } from "@/lib/ai/settings";
import { keyterms } from "@/lib/ai/transcribe";
import { db } from "@/lib/db";
import type { NoteParentIds } from "@/lib/extraction/context";
import { liveMinutes, liveVoiceSetting, relayAllowed, secondsLeftToday } from "@/lib/live/settings";
import { newState, remember } from "@/lib/live/sessions";
import { recentNames } from "@/lib/voice-notes";
import { hashTicket } from "@/relay/ticket";

/**
 * 011 (FR-001, SR-001, SR-010): opens a live session for the member: path (a) a single-use ElevenLabs token capped to
 * the reserved seconds, path (b) a single-use relay ticket (only its SHA-256 stored, 30 s to use it). Refusals are
 * codes; the browser then records in batch mode with one notice (FR-020).
 */
export const MIN_SECONDS = 5;
export const MAX_SECONDS = 600;
export const TICKET_SECONDS = 30;

export type Mint =
  | { ok: true; transport: "elevenlabs"; sessionId: string; token: string; url: string; keyterms: string[]; secondsLeft: number }
  | { ok: true; transport: "relay"; sessionId: string; ticket: string; url: string; secondsLeft: number; sampleRate?: 16000 | 24000 }
  | { ok: false; error: "live_off" | "live_used_up" | "live_unavailable" | AiErrorCode; reason?: "no_key" | "zdr" };

/**
 * `purpose` (014): an assistant conversation's listening session; it is not a 011 note session (no `remember`).
 * `realtime` (015): the relay path whatever the speech provider (the relay uses the OpenRouter key; the gate checked
 * it), with 24 kHz audio.
 */
export async function mintLive(member: { id: string; locale?: string | null; sessionId?: string }, parent: NoteParentIds, purpose: "note" | "assistant" = "note", realtime = false): Promise<Mint> {
  const { stt } = await aiConfig();
  const sttKey = realtime ? (await providerKey("openrouter")).key : stt.key;
  if (!sttKey) return { ok: false, error: "live_unavailable", reason: "no_key" };
  const transport = realtime || stt.provider !== "elevenlabs" ? "relay" : "elevenlabs";
  const setting = await liveVoiceSetting();
  const minutes = liveMinutes(setting, transport);
  if (minutes === 0) return { ok: false, error: "live_off" };
  if (transport === "relay" && !(await relayAllowed(sttKey, setting))) return { ok: false, error: "live_unavailable", reason: "zdr" };
  const language = member.locale === "en" ? "en" : "pl";
  const ticket = transport === "relay" ? randomBytes(32).toString("base64url") : null;

  // The reservation, one mint per member at a time: parallel tabs see each other's open reservations (FR-019).
  const reservation = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`live_session:${member.id}`}))`);
    const left = await secondsLeftToday(member.id, minutes, new Date(), tx);
    if (left < MIN_SECONDS) return null;
    const reserved = Math.min(MAX_SECONDS, left);
    const [row] = await tx
      .insert(liveSession)
      .values({ memberId: member.id, sessionId: member.sessionId, reservedSeconds: reserved, transport, language, purpose, ...(ticket && { ticketHash: hashTicket(ticket), ticketExpiresAt: sql`now() + make_interval(secs => ${TICKET_SECONDS})` }) })
      .returning({ id: liveSession.id });
    return { id: row.id, left, reserved };
  });
  if (!reservation) return { ok: false, error: "live_used_up" };
  const { id, left, reserved } = reservation;

  if (ticket) {
    if (purpose === "note") remember(newState(id, member.id, parent, reserved));
    return { ok: true, transport: "relay", sessionId: id, ticket, url: relayUrl(), secondsLeft: left, ...(realtime && { sampleRate: 24000 as const }) };
  }
  let token: string;
  try {
    ({ token } = await readJson(
      await aiRequest({ provider: "elevenlabs", key: sttKey, eu: stt.eu }, `/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${reserved}`, { json: {} }),
      z.object({ token: z.string().min(1).max(2_000) }),
    ));
  } catch (error) {
    // No token, no session: the reservation is given back.
    await db.delete(liveSession).where(eq(liveSession.id, id));
    if (error instanceof AiError) return { ok: false, error: error.code };
    throw error;
  }
  if (purpose === "note") remember(newState(id, member.id, parent, reserved));
  const query = new URLSearchParams({ model_id: "scribe_v3_live", audio_format: "pcm_16000", language_code: language, commit_strategy: "vad", token });
  return { ok: true, transport: "elevenlabs", sessionId: id, token, url: `${realtimeUrl("elevenlabs", stt.eu)}?${query}`, keyterms: keyterms(await recentNames()), secondsLeft: left };
}
