import { eq } from "drizzle-orm";
import { z } from "zod";
import { assistantConversation } from "@/db/schema";
import { aiConfig } from "@/lib/ai/settings";
import { ttsFormat } from "@/lib/ai/speech";
import { conversationFor, openConversation, takePlace } from "@/lib/assistant/conversations";
import { fail, guard, ok } from "@/lib/assistant/http";
import { setPage } from "@/lib/assistant/loop";
import type { Engine } from "@/lib/assistant/realtime";
import { realtimeAvailable } from "@/lib/assistant/realtime-gate";
import { recordFallback } from "@/lib/assistant/relay-ops";
import { assistantSetting, turnsLeftToday } from "@/lib/assistant/settings";
import { db, withoutQueryValues } from "@/lib/db";
import { mintLive } from "@/lib/live/mint";

const body = z.strictObject({
  mode: z.enum(["voice", "typed"]),
  parentType: z.enum(["person", "company", "deal"]).optional(),
  parentId: z.uuid().optional(),
  // "Mów" in a typed conversation: its own new live session (FR-027, FR-031).
  conversationId: z.uuid().optional(),
});

/**
 * 014 (FR-002, FR-031, FR-035, plan Flow 1): opens a conversation. Refusals in order: assistant off, no OpenRouter key,
 * turns used up today, two conversations already open. A voice conversation mints a 011 live session with purpose
 * `assistant`; a refused mint opens it typed with the 011 reason. Says whether answers can be spoken.
 */
export async function POST(request: Request) {
  const guarded = await guard(request, body, { limit: ["assistant-open", 20] });
  if ("response" in guarded) return guarded.response;
  const { body: input } = guarded;
  const member = { ...guarded.member, sessionId: guarded.sessionId };
  if (input.conversationId) return listen(member, input.conversationId.toLowerCase());
  const { turnsPerDay, engine: wanted } = await withoutQueryValues(assistantSetting());
  if (turnsPerDay === 0) return fail("assistant_off", 409);
  const config = await aiConfig();
  if (!config.assistant.key) return fail("assistant_no_key", 409);
  const turnsLeft = await withoutQueryValues(turnsLeftToday(member.id, turnsPerDay));
  if (turnsLeft === 0) return fail("assistant_used_up", 409);
  const givePlaceBack = takePlace(member.id);
  if (!givePlaceBack) return fail("assistant_busy", 409);
  try {
    return await open(member, input, { config, wanted, turnsLeft });
  } finally {
    givePlaceBack();
  }
}

type Member = { id: string; name: string; locale?: string | null; sessionId: string };
async function open(member: Member, input: z.output<typeof body>, { config, wanted, turnsLeft }: { config: Awaited<ReturnType<typeof aiConfig>>; wanted: Engine; turnsLeft: number }) {
  // 015 (FR-003): a voice conversation starts realtime when the setting asks for it and the gate passes; typed never.
  let engine: Engine = "cascaded";
  const askedRealtime = input.mode === "voice" && wanted === "realtime";
  if (askedRealtime && (await withoutQueryValues(realtimeAvailable())).ok) engine = "realtime";

  const [row] = await withoutQueryValues(db.insert(assistantConversation).values({ memberId: member.id, mode: input.mode, engine }).returning({ id: assistantConversation.id }));
  const parent = { personId: input.parentType === "person" ? (input.parentId ?? null) : null, companyId: input.parentType === "company" ? (input.parentId ?? null) : null, dealId: input.parentType === "deal" ? (input.parentId ?? null) : null };
  let mode = input.mode;
  const mint = mode === "voice" ? await withoutQueryValues(mintLive(member, parent, "assistant", engine === "realtime")) : null;
  if (mint?.ok) await withoutQueryValues(db.update(assistantConversation).set({ liveSessionId: mint.sessionId }).where(eq(assistantConversation.id, row.id)));
  else if (mint) {
    mode = "typed";
    engine = "cascaded";
    await withoutQueryValues(db.update(assistantConversation).set({ mode, engine }).where(eq(assistantConversation.id, row.id)));
  }
  const fallback = askedRealtime && engine === "cascaded" ? ("unavailable" as const) : null;
  if (fallback) await recordFallback(row.id, fallback);
  const { tts } = config;
  const speech = !tts.key ? { available: false, reason: tts.state === "unreadable" ? "unreadable" : "not_configured" } : !tts.voice ? { available: false, reason: "voice_required" } : { available: true, sampleRate: ttsFormat(tts).sampleRate };
  const locale = member.locale === "en" ? "en" : "pl";
  const state = openConversation({ id: row.id, memberId: member.id, memberName: member.name, locale, mode, liveSessionId: mint?.ok ? mint.sessionId : null, page: null, turnsLeft, engine, sessionId: member.sessionId });
  if (input.parentType && input.parentId) await withoutQueryValues(setPage(state, { type: input.parentType, id: input.parentId }));
  console.info(`assistant ${row.id} open ${mode} ${engine}${fallback ? ` fallback ${fallback}` : ""}${mint && !mint.ok ? ` live_refused ${mint.error}` : ""}`);
  return ok({ conversationId: row.id, mode, engine, ...(fallback && { fallback }), live: mint?.ok ? mint : null, ...(mint && !mint.ok && { liveRefusal: mint }), tts: speech, turnsLeft }, 201);
}

/** Typed → voice: a live session for the member's own typed conversation; a refusal keeps it typed with the reason. */
async function listen(member: Omit<Member, "name">, id: string) {
  const state = conversationFor(id, member.id);
  if (!state) return fail("not_found", 404);
  if (state.liveSessionId) return fail("busy", 409);
  const mint = await withoutQueryValues(mintLive(member, { personId: null, companyId: null, dealId: null }, "assistant"));
  if (!mint.ok) return ok({ live: null, liveRefusal: mint });
  state.liveSessionId = mint.sessionId;
  state.mode = "voice";
  await withoutQueryValues(db.update(assistantConversation).set({ liveSessionId: mint.sessionId }).where(eq(assistantConversation.id, id)));
  return ok({ live: mint });
}
