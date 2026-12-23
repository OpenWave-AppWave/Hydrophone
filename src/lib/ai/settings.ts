import { eq, inArray } from "drizzle-orm";
import { accountEvent, appSetting, user } from "@/db/schema";
import { AI_PROVIDERS, type AiChoice, type AiFunctions, type AiFunctionsInput, type AiProvider, DEFAULT_FUNCTIONS, functionsSchema } from "@/lib/ai/models";
import { AiError, type AiErrorCode, checkKey, type KeyInfo } from "@/lib/ai/providers";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, type Allowed, type Proven, stillProven } from "@/lib/team";

/**
 * Provider keys and the provider and model per function, one `app_setting` row each. Keys are stored encrypted with
 * their last four characters for display; they are decrypted only here and leave this module only through `aiConfig`
 * and `providerKey`, for server code that calls the provider.
 */
type StoredKey = KeyInfo & { key: string; last4: string; eu?: boolean };
type KeyState = { state: "connected" | "unreadable" | "missing"; key: string | null; eu: boolean };
export type KeyStatus = KeyInfo & { state: KeyState["state"]; eu: boolean; last4?: string; updatedAt?: Date; updatedBy?: string | null };
export type ProviderStatus = Record<AiProvider, KeyStatus> & { functions: AiFunctions };

const aad = (provider: AiProvider) => `app_setting:${provider}:key`;

async function rows() {
  return db
    .select({ name: appSetting.name, value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(inArray(appSetting.name, [...AI_PROVIDERS, "ai_functions"]));
}

const parse = (value: string | undefined) => (value ? (JSON.parse(value) as StoredKey) : undefined);

function unlock(provider: AiProvider, stored: StoredKey | undefined): KeyState {
  if (!stored) return { state: "missing", key: null, eu: false };
  try {
    return { state: "connected", key: decryptSecret(stored.key, aad(provider)), eu: Boolean(stored.eu) };
  } catch {
    // A lost or rotated-out ENCRYPTION_KEYS entry: the page asks for the key again instead of failing.
    return { state: "unreadable", key: null, eu: Boolean(stored.eu) };
  }
}

function functions(value: string | undefined): AiFunctions {
  const parsed = value ? functionsSchema.safeParse(JSON.parse(value)) : undefined;
  return parsed?.success ? parsed.data : DEFAULT_FUNCTIONS;
}

/** What the panel shows: key state, last four characters, OpenRouter's limit and usage at the last check; never a key. */
export async function providerStatus(): Promise<ProviderStatus> {
  const all = await rows();
  const row = (name: string) => all.find((r) => r.name === name);
  const status = (provider: AiProvider): KeyStatus => {
    const found = row(provider);
    if (!found) return { state: "missing", eu: false };
    const stored = JSON.parse(found.value) as StoredKey;
    const { state, eu } = unlock(provider, stored);
    const { last4, limit, usage } = stored;
    return { state, eu, last4, limit, usage, updatedAt: found.updatedAt, updatedBy: found.updatedBy };
  };
  return { openrouter: status("openrouter"), elevenlabs: status("elevenlabs"), functions: functions(row("ai_functions")?.value) };
}

/** The decrypted key of one provider, for server code about to call it. */
export async function providerKey(provider: AiProvider) {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, provider));
  return unlock(provider, parse(row?.value));
}

/**
 * The active configuration for features that call the providers: per function its provider, model (and voice) with the
 * decrypted key, or `key: null` with the reason in `state`.
 */
export async function aiConfig() {
  const all = await rows();
  const value = (name: string) => all.find((r) => r.name === name)?.value;
  const keys = { openrouter: unlock("openrouter", parse(value("openrouter"))), elevenlabs: unlock("elevenlabs", parse(value("elevenlabs"))) };
  const { llm, stt, tts, assistant } = functions(value("ai_functions"));
  const pair = <T extends AiChoice>(choice: T) => ({ ...choice, ...keys[choice.provider] });
  return { llm: pair(llm), stt: pair(stt), tts: pair(tts), assistant: pair(assistant) };
}

/** Checks the key with a read-only call, then stores it encrypted. Last save wins; each one is in the audit log. */
export async function saveKey(provider: AiProvider, key: string, by: Proven, eu = false): Promise<{ ok: true } | { ok: false; error: AiErrorCode | "unauthorized" }> {
  const region = provider === "elevenlabs" && eu;
  let info: KeyInfo;
  try {
    info = await checkKey({ provider, key, eu: region });
  } catch (error) {
    if (error instanceof AiError) return { ok: false, error: error.code };
    throw error;
  }
  const value = JSON.stringify({ key: encryptSecret(key, aad(provider)), last4: key.slice(-4), ...(region && { eu: true }), ...info } satisfies StoredKey);
  return db.transaction(async (tx) => {
    if (!(await stillProven(tx, by, by.hash))) return { ok: false, error: "unauthorized" } as const;
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: provider, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "ai_key_saved", actorId: by.id, detail: region ? `${provider} (EU)` : provider });
    return { ok: true } as const;
  });
}

export async function removeKey(provider: AiProvider, memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<{ ok: true } | { ok: false; error: "not_found" | "unauthorized" }> {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
    const [row] = await tx.delete(appSetting).where(eq(appSetting.name, provider)).returning({ name: appSetting.name });
    if (row) await tx.insert(accountEvent).values({ type: "ai_key_removed", actorId: memberId, detail: provider });
    return row ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
  });
}

/** Stores provider and model per function (validated with `functionsSchema`; a missing assistant gets its default). */
export async function saveFunctions(input: AiFunctionsInput, memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)) {
  const choice = functionsSchema.parse(input);
  const { llm, stt, tts, assistant } = choice;
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
    const row = { value: JSON.stringify(choice), updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "ai_functions", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    const detail = `llm ${llm.provider}/${llm.model} · stt ${stt.provider}/${stt.model} · tts ${tts.provider}/${tts.model}${tts.voice && ` (${tts.voice})`} · assistant ${assistant.provider}/${assistant.model}`;
    await tx.insert(accountEvent).values({ type: "ai_settings_saved", actorId: memberId, detail });
    return { ok: true } as const;
  });
}
