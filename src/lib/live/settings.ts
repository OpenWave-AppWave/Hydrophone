import { createHash } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, liveSession, user } from "@/db/schema";
import { aiRequest } from "@/lib/ai/providers";
import { db } from "@/lib/db";
import type { Conn } from "@/lib/team";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * 011: the "Live voice" setting (FR-018): live minutes per member and Warsaw day, 0–600, and the owner's explicit
 * opt-in for path (b) when zero data retention cannot be confirmed (SR-015). Usage per day (FR-019).
 *
 * The T001 gate (research.md, 2026-12-18): path (b) `elevenlabs/scribe-v3-live` is in OpenRouter's ZDR endpoint list →
 * 60 minutes by default; path (a) could not be checked (no ElevenLabs key), so whether live transcripts can be deleted
 * from the ElevenLabs history is unknown → 0 minutes by default with the notice, until a member sets the minutes.
 */
export type LiveTransport = "elevenlabs" | "relay";
export const LIVE_DEFAULT_MINUTES: Record<LiveTransport, number> = { elevenlabs: 0, relay: 60 };
/** The T001 check that failed for path (a): live transcripts may stay in the ElevenLabs history. */
export const HISTORY_UNVERIFIED = true;
export const LIVE_MODEL = "elevenlabs/scribe-v3-live";
// A token lives 15 minutes (SR-002): a session that old without an end can no longer be in use.
const OPEN_SECONDS = 15 * 60;

export const liveVoiceSchema = z.strictObject({ minutesPerDay: z.number().int().min(0).max(600), allowNonZdr: z.boolean().optional() });
export type LiveVoiceValue = z.infer<typeof liveVoiceSchema>;

/** The saved value (null minutes: no row, the gate default applies), with who changed it last. */
export async function liveVoiceSetting() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "live_voice"));
  const parsed = row ? liveVoiceSchema.safeParse(JSON.parse(row.value)) : undefined;
  return { minutesPerDay: parsed?.success ? parsed.data.minutesPerDay : null, allowNonZdr: Boolean(parsed?.success && parsed.data.allowNonZdr), updatedAt: row?.updatedAt, updatedBy: row?.updatedBy };
}

/** Minutes per member and day on a path: the saved value, or the gate default. */
export const liveMinutes = (setting: { minutesPerDay: number | null }, transport: LiveTransport) => setting.minutesPerDay ?? LIVE_DEFAULT_MINUTES[transport];

export async function saveLiveVoiceSetting(value: LiveVoiceValue, memberId: string) {
  await db.transaction(async (tx) => {
    const row = { value: JSON.stringify(value), updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "live_voice", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "live_voice_saved", actorId: memberId, detail: `${value.minutesPerDay} min/day${value.allowNonZdr ? ", without confirmed ZDR" : ""}` });
  });
}

/**
 * Seconds of live preview the member has used today (Europe/Warsaw day, FR-019): each session counts the relay's
 * measured seconds (path b, FR-027; written when the relay socket closes, which may be after Stop), else its charged
 * seconds; a session still open (younger than the token lifetime plus its cap) its whole reservation, so parallel tabs
 * cannot reserve past the day's minutes; a session never finished min(reserved, last activity − start + 60 s).
 */
export async function secondsUsedToday(memberId: string, now = new Date(), conn: Conn = db) {
  const open = sql`${liveSession.endedAt} is null and ${liveSession.startedAt} > ${now.toISOString()}::timestamp - make_interval(secs => ${OPEN_SECONDS} + ${liveSession.reservedSeconds})`;
  const [row] = await conn
    .select({
      used: sql<number>`coalesce(sum(coalesce(${liveSession.measuredSeconds}, ${liveSession.chargedSeconds}, case when ${open} then ${liveSession.reservedSeconds} else least(${liveSession.reservedSeconds}, extract(epoch from ${liveSession.lastSeenAt} - ${liveSession.startedAt})::int + 60) end)), 0)::int`,
    })
    .from(liveSession)
    .where(and(eq(liveSession.memberId, memberId), gte(liveSession.startedAt, warsawMidnight(warsawToday(now)))));
  return row.used;
}

export const secondsLeftToday = async (memberId: string, minutesPerDay: number, now = new Date(), conn: Conn = db) => Math.max(0, minutesPerDay * 60 - (await secondsUsedToday(memberId, now, conn)));

/** The daily cleanup: usage rows are needed for today's minutes only; kept 90 days for cost questions. */
export async function cleanupLiveSessions(now = new Date()) {
  const rows = await db.delete(liveSession).where(lt(liveSession.startedAt, new Date(now.getTime() - 90 * 86_400_000))).returning({ id: liveSession.id });
  return rows.length;
}

const zdrList = z.object({ data: z.array(z.object({ model_id: z.string().max(200).nullish(), provider_name: z.string().max(200).nullish() })).max(10_000) });
type ZdrEntry = z.infer<typeof zdrList>["data"][number];
// Per OpenRouter key (a different account has its own data policy): the parsed list, fetched at most every 10 minutes.
const zdrCache = new Map<string, { data: ZdrEntry[]; at: number }>();

/**
 * SR-015, 015 FR-002: true when OpenRouter lists `model` under a provider matching `provider` among its
 * zero-data-retention endpoints. A failed check is not cached and counts as not confirmed.
 */
export async function zdrListed(key: string, model: string, provider: RegExp, now = Date.now()) {
  const id = createHash("sha256").update(key).digest("base64url");
  const cached = zdrCache.get(id);
  let data = cached && now - cached.at < 600_000 ? cached.data : null;
  if (!data) {
    try {
      // The whole endpoint list (over a thousand entries, near 2 MB): read without readJson's 2 MB cap, from the fixed host.
      const response = await aiRequest({ provider: "openrouter", key }, "/endpoints/zdr", { timeoutMs: 5_000 });
      if (Number(response.headers.get("content-length") ?? 0) > 16 * 1024 * 1024) return false;
      data = zdrList.parse(await response.json()).data;
    } catch {
      return false;
    }
    if (zdrCache.size > 50) zdrCache.clear();
    zdrCache.set(id, { data, at: now });
  }
  return data.some((e) => e.model_id === model && provider.test(e.provider_name ?? ""));
}

/** The live model's ElevenLabs endpoint, the only one the relay allows for Scribe. */
export const zdrAllowed = (key: string, now = Date.now()) => zdrListed(key, LIVE_MODEL, /^elevenlabs$/i, now);

/** The path (b) gate: ZDR confirmed, or the owner opted in knowingly. */
export const relayAllowed = async (key: string, setting: { allowNonZdr: boolean }) => setting.allowNonZdr || zdrAllowed(key);
