import { createHash } from "node:crypto";
import { and, desc, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { assistantConversation } from "@/db/schema";
import { aiRequest, readJson } from "@/lib/ai/providers";
import { providerKey } from "@/lib/ai/settings";
import { COUNTED_REASONS, REALTIME_MODEL, REALTIME_PROVIDER_NAME } from "@/lib/assistant/realtime";
import { db } from "@/lib/db";
import { liveMinutes, liveVoiceSetting, relayAllowed, zdrListed } from "@/lib/live/settings";

/**
 * 015 (FR-002, FR-019, US4): whether the realtime engine may start, and what Integrations shows about it. Five checks:
 * the OpenRouter key decrypts, the realtime model is listed for it, its Azure endpoint is ZDR-listed, 011's relay gate
 * passes for Scribe, and live minutes are above 0. The two network checks are cached 10 minutes per key; failures are
 * not cached. There is no non-ZDR opt-in for realtime.
 */
export type GateReason = "no_key" | "not_listed" | "not_zdr" | "relay_gate" | "live_off";
export type Gate = { ok: true; key: string } | { ok: false; reason: GateReason };

const models = z.object({ data: z.array(z.object({ id: z.string().max(200) })).max(1_000) });
const listedCache = new Map<string, number>();
const CACHE_MS = 600_000;

/** `GET /api/alpha/realtime/models` (the base is `…/api/v1`, so one level up): is the model available to this key? */
export async function realtimeListed(key: string, now = Date.now()) {
  const id = createHash("sha256").update(key).digest("base64url");
  const at = listedCache.get(id);
  if (at !== undefined && now - at < CACHE_MS) return true;
  try {
    const response = await aiRequest({ provider: "openrouter", key }, "/../alpha/realtime/models", { timeoutMs: 5_000 });
    const listed = (await readJson(response, models)).data.some((m) => m.id === REALTIME_MODEL);
    if (!listed) return false;
    if (listedCache.size > 50) listedCache.clear();
    listedCache.set(id, now);
    return true;
  } catch {
    return false;
  }
}

export async function realtimeAvailable(): Promise<Gate> {
  const { key } = await providerKey("openrouter");
  if (!key) return { ok: false, reason: "no_key" };
  const setting = await liveVoiceSetting();
  if (liveMinutes(setting, "relay") === 0) return { ok: false, reason: "live_off" };
  const [listed, zdr, relay] = await Promise.all([realtimeListed(key), zdrListed(key, REALTIME_MODEL, REALTIME_PROVIDER_NAME), relayAllowed(key, setting)]);
  if (!listed) return { ok: false, reason: "not_listed" };
  if (!zdr) return { ok: false, reason: "not_zdr" };
  if (!relay) return { ok: false, reason: "relay_gate" };
  return { ok: true, key };
}

export const PAUSE_MS = 30 * 60_000;
export const PAUSE_FAILURES = 3;

/** Integrations: availability, the last fallback, and "paused" (≥ 3 counted fallbacks in the last 30 minutes). */
export async function realtimeStatus(now = new Date()) {
  const [gate, last, counted] = await Promise.all([
    realtimeAvailable(),
    db
      .select({ reason: assistantConversation.fallbackReason, at: assistantConversation.fallbackAt })
      .from(assistantConversation)
      .where(isNotNull(assistantConversation.fallbackAt))
      .orderBy(desc(assistantConversation.fallbackAt))
      .limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(assistantConversation)
      .where(and(gte(assistantConversation.fallbackAt, new Date(now.getTime() - PAUSE_MS)), inArray(assistantConversation.fallbackReason, [...COUNTED_REASONS]))),
  ]);
  const fallback = last[0]?.reason && last[0].at ? { reason: last[0].reason, at: last[0].at } : null;
  return { available: gate.ok, reason: gate.ok ? null : gate.reason, lastFallback: fallback, paused: counted[0].count >= PAUSE_FAILURES };
}
