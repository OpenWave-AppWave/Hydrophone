"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AI_PROVIDERS, type AiFunctions, type AiProvider, functionsSchema } from "@/lib/ai/models";
import { removeKey, saveFunctions, saveKey } from "@/lib/ai/settings";
import { type TestResult, testFunction } from "@/lib/ai/test";
import { realtimeAvailable } from "@/lib/assistant/realtime-gate";
import { assistantSchema, assistantSetting, saveAssistantSetting } from "@/lib/assistant/settings";
import { connect, createCode, disconnect, testConnection } from "@/lib/connect/connections";
import { sendAgain } from "@/lib/connect/outbox";
import { createKey, type KeyInput, revokeKey } from "@/lib/connect/keys";
import { decodeTokens } from "@/lib/connect/tokens";
import { withoutQueryValues } from "@/lib/db";
import { liveVoiceSchema, saveLiveVoiceSetting } from "@/lib/live/settings";
import { HOSTNAME } from "@/lib/net-guard";
import { revokeGrant } from "@/lib/oauth-grants";
import { queueTranscription } from "@/lib/queue";
import { mayStartPaid } from "@/lib/paid";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { removeGusKey, saveGusKey, saveResearchSettings } from "@/lib/research/settings";
import { requireMember } from "@/lib/session";
import { clearSmtp, confirmSmtp, saveSmtp, sendSystemMail } from "@/lib/system-mail";
import { provePassword, sameSession } from "@/lib/team";
import { retentionSchema, saveRecordingRetention, resumeTranscriptions } from "@/lib/voice-notes";

// Header-safe one-line text: no control characters (CR/LF would split mail headers).
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const smtpInput = z.object({
  host: z.string().trim().toLowerCase().max(253).regex(HOSTNAME),
  // 465 or 587: the connection guard refuses other ports (and private addresses) when it logs in.
  port: z.coerce.number().int().min(1).max(65535),
  username: line(254),
  password: z.string().max(500).regex(/^[^\p{Cc}]*$/u),
  fromEmail: z.email().max(254),
  fromName: line(100),
});
export type SmtpInput = z.input<typeof smtpInput>;

/** 017: makes an API key; the answer is the only place the key itself appears. */
export async function createApiKeyAction(input: KeyInput, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`api-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => createKey(by.id, by.sessionId, input, allowed));
  revalidatePath("/integrations");
  return result;
}

export async function revokeApiKeyAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeKey(user.id, id));
  revalidatePath("/integrations");
  return result;
}

/** 017: ends an AI assistant's sign-in; it stops working at once. */
export async function disconnectAssistantAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeGrant(user.id, id));
  revalidatePath("/integrations");
  return result;
}

/** 017: a one-time code for another Ocean app; the answer is the only place the code itself appears. */
export async function createConnectionCodeAction(app: string, address: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-code:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ app: z.string(), address: z.string().max(300) }).safeParse({ app, address });
  if (!parsed.success) return { ok: false, error: "invalid_address" } as const;
  return withOwnPassword(ownPassword, (by, allowed) => createCode(by.id, by.sessionId, parsed.data.app, parsed.data.address, allowed));
}

/** Connects with the address and code another Ocean app gave; waits for it. */
export async function connectAppAction(app: string, address: string, code: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-connect:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ app: z.string(), address: z.string().max(300), code: z.string().max(300) }).safeParse({ app, address, code });
  if (!parsed.success) return { ok: false, error: "code_invalid" } as const;
  return withOwnPassword(ownPassword, (by, allowed) => connect(by.id, by.sessionId, parsed.data.app, parsed.data.address, parsed.data.code, allowed));
}

export async function testAppConnectionAction(id: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-connect:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(testConnection(id));
}

export async function disconnectAppAction(id: string) {
  const { user } = await requireMember();
  return withoutQueryValues(disconnect(user.id, id));
}

/** 017 (FR-023): what could not be delivered for three days goes out again within a minute. */
export async function sendAgainAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(sendAgain(user.id, id));
  revalidatePath("/integrations");
  return result;
}

const MAX_DECODE = 20_000;
/** 017 (FR-037): shows a member what the tokens in an AI client's text stand for; nothing is stored. */
export async function decodeTokensAction(text: string) {
  const { user } = await requireMember();
  if (!allow(`decode:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().max(MAX_DECODE).safeParse(text);
  if (!parsed.success) return { ok: false, error: "text_too_long" } as const;
  return { ok: true, ...(await withoutQueryValues(decodeTokens(parsed.data))) } as const;
}

/** Logs in to the SMTP server for system mail (password reset links, invites) before saving it. */
export async function saveSmtpAction(input: SmtpInput, ownPassword: string) {
  const { user, session } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" } as const;
  const parsed = smtpInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "smtp_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  const result = await withoutQueryValues(saveSmtp(parsed.data, { id: user.id, sessionId: session.id }, own.data));
  revalidatePath("/", "layout");
  return result;
}

/** Answers for a server whose member lost access or changed their password: mail goes out through it again. */
export async function confirmSmtpAction(ownPassword: string, seen: string) {
  const { user, session } = await requireMember();
  const parsed = z.object({ ownPassword: z.string().max(1024), seen: z.string().max(40) }).safeParse({ ownPassword, seen });
  if (!parsed.success) return { ok: false, error: "wrong_password" } as const;
  const result = await withoutQueryValues(confirmSmtp({ id: user.id, sessionId: session.id }, parsed.data.ownPassword, parsed.data.seen));
  revalidatePath("/", "layout");
  return result;
}

/** Waits on the network: the team is told through the server that goes. */
export async function clearSmtpAction() {
  const { user, session } = await requireMember();
  const result = await withoutQueryValues(clearSmtp(user.id, sameSession(user, session)));
  revalidatePath("/", "layout");
  return result;
}

/** Sends a short test message to the signed-in member through the saved server. */
export async function sendSmtpTestAction() {
  const { user } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const t = await getTranslations("integrations.smtp.test");
  const failure = await withoutQueryValues(sendSystemMail({ to: user.email, subject: t("subject"), text: t("body"), html: { preheader: t("body"), heading: t("heading"), paragraphs: [t("body")], footer: t("footer") } }));
  return failure ? ({ ok: false, error: failure } as const) : ({ ok: true, to: user.email } as const);
}

const aiKeyInput = z.object({ provider: z.enum(AI_PROVIDERS), key: z.string().trim().min(10).max(300).regex(/^[\x21-\x7e]+$/), eu: z.boolean().optional() });

/** Checks a speech or AI provider key with a read-only call before saving it encrypted. */
export async function saveAiKeyAction(input: z.input<typeof aiKeyInput>, ownPassword: string) {
  const { user, session } = await requireMember();
  if (!allow(`ai-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = aiKeyInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "ai_key_invalid" } as const;
  // Recordings and CRM text go to the account behind this key.
  const own = await withoutQueryValues(provePassword({ id: user.id, sessionId: session.id }, String(ownPassword).slice(0, 1024)));
  if (!own.ok) return own;
  const result = await withoutQueryValues(saveKey(parsed.data.provider, parsed.data.key, { id: user.id, sessionId: session.id, hash: own.hash }, parsed.data.eu));
  if (result.ok) await requeueVoiceNotes();
  revalidatePath("/", "layout");
  return result;
}

/**
 * Voice notes that waited for a transcription provider get their turn once a key or the functions change. The setting is
 * saved either way; the worker also queues them at start and daily.
 */
async function requeueVoiceNotes() {
  await queueTranscription(await withoutQueryValues(resumeTranscriptions())).catch((error) => console.error(`voice notes queued later (${error instanceof Error ? error.name : "unknown"})`));
}

export async function removeAiKeyAction(provider: AiProvider) {
  const { user, session } = await requireMember();
  const parsed = z.enum(AI_PROVIDERS).safeParse(provider);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeKey(parsed.data, user.id, sameSession(user, session)));
  revalidatePath("/", "layout");
  return result;
}

export async function saveAiFunctionsAction(input: AiFunctions) {
  const { user, session } = await requireMember();
  const parsed = functionsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "ai_model_invalid" } as const;
  const result = await withoutQueryValues(saveFunctions(parsed.data, user.id, sameSession(user, session)));
  await requeueVoiceNotes();
  revalidatePath("/", "layout");
  return result;
}

/** How long voice note audio is kept: whole days, or null for forever. */
export async function saveRetentionAction(days: number | null) {
  const { user, session } = await requireMember();
  const parsed = retentionSchema.safeParse({ days });
  if (!parsed.success) return { ok: false, error: "retention_invalid" } as const;
  if (!(await withoutQueryValues(saveRecordingRetention(parsed.data.days, user.id, sameSession(user, session))))) return { ok: false, error: "unauthorized" } as const;
  revalidatePath("/", "layout");
  return { ok: true } as const;
}

/** 011: live minutes per member and day (0–600) and the explicit opt-in for path (b) without confirmed ZDR; audited. */
export async function saveLiveVoiceAction(input: { minutesPerDay: number; allowNonZdr: boolean }) {
  const { user, session } = await requireMember();
  const parsed = liveVoiceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "live_minutes_invalid" } as const;
  if (!(await withoutQueryValues(saveLiveVoiceSetting(parsed.data, user.id, sameSession(user, session))))) return { ok: false, error: "unauthorized" } as const;
  revalidatePath("/integrations");
  return { ok: true } as const;
}

/**
 * 014: the assistant's turns per member and day (0–1 000, 0 turns it off); 015 (FR-001): its engine. Switching to fast
 * needs the gate to pass; a fast setting saved earlier may stay while unavailable (conversations then start standard).
 * Audited.
 */
export async function saveAssistantAction(input: { turnsPerDay: number; engine: "cascaded" | "realtime" }) {
  const { user, session } = await requireMember();
  const parsed = assistantSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "assistant_turns_invalid" } as const;
  if (parsed.data.engine === "realtime" && (await assistantSetting()).engine !== "realtime" && !(await realtimeAvailable()).ok) return { ok: false, error: "assistant_engine_unavailable" } as const;
  if (!(await withoutQueryValues(saveAssistantSetting(parsed.data, user.id, sameSession(user, session))))) return { ok: false, error: "unauthorized" } as const;
  revalidatePath("/integrations");
  revalidatePath("/", "layout");
  return { ok: true } as const;
}

const testInput = z.discriminatedUnion("fn", [
  z.object({ fn: z.literal("llm"), choice: functionsSchema.shape.llm }),
  z.object({ fn: z.literal("stt"), choice: functionsSchema.shape.stt }),
  z.object({ fn: z.literal("tts"), choice: functionsSchema.shape.tts }),
  z.object({ fn: z.literal("assistant"), choice: functionsSchema.shape.assistant.unwrap() }),
]);

/** One small real request with the saved key and the model on the form (not saved yet): 1 per 5 s per member. */
export async function testAiAction(input: z.input<typeof testInput>): Promise<TestResult | { ok: false; error: "rate_limited" | "paid_used_up" | "ai_model_invalid" }> {
  const { user } = await requireMember();
  const parsed = testInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "ai_model_invalid" };
  if (!allow(`ai-test:${user.id}`, 1, 5_000)) return { ok: false, error: "rate_limited" };
  if (!mayStartPaid(user.id)) return { ok: false, error: "paid_used_up" };
  return withoutQueryValues(testFunction(parsed.data.fn, parsed.data.choice));
}

// GUS keys are 20 characters; printable ASCII only, so the key is safe in the SOAP body.
const gusKeyInput = z.string().trim().min(10).max(300).regex(/^[\x21-\x7e]+$/);

/** Checks a GUS REGON key with a GUS login before saving it encrypted (013, SR-002). */
export async function saveGusKeyAction(key: string, ownPassword: string) {
  const { user, session } = await requireMember();
  if (!allow(`gus-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = gusKeyInput.safeParse(key);
  if (!parsed.success) return { ok: false, error: "gus_key_invalid" } as const;
  const own = await withoutQueryValues(provePassword({ id: user.id, sessionId: session.id }, String(ownPassword).slice(0, 1024)));
  if (!own.ok) return own;
  const result = await withoutQueryValues(saveGusKey(parsed.data, { id: user.id, sessionId: session.id, hash: own.hash }));
  revalidatePath("/", "layout");
  return result;
}

export async function removeGusKeyAction() {
  const { user, session } = await requireMember();
  if (!allow(`gus-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(removeGusKey(user.id, sameSession(user, session)));
  revalidatePath("/", "layout");
  return result;
}

/** The web research switch (013, SR-008): off stops every queued run before it calls OpenRouter. */
export async function saveResearchSettingsAction(webSearch: boolean) {
  const { user, session } = await requireMember();
  if (!allow(`research-settings:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.boolean().safeParse(webSearch);
  if (!parsed.success) return { ok: false, error: "generic" } as const;
  if (!(await withoutQueryValues(saveResearchSettings({ webSearch: parsed.data }, user.id, sameSession(user, session))))) return { ok: false, error: "unauthorized" } as const;
  revalidatePath("/", "layout");
  return { ok: true } as const;
}
