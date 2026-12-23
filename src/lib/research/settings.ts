import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, user } from "@/db/schema";
import { db } from "@/lib/db";
import { RegistryError } from "@/lib/registry/clients";
import { checkGusKey } from "@/lib/registry/gus";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { actorIsActive, type Allowed, type Proven, stillProven } from "@/lib/team";

/**
 * Company research settings (013): the optional GUS REGON key (encrypted like the provider keys, decrypted only by
 * `gusKey` for the lookup) and the web research switch, off by default (SR-008).
 */
const AAD = "app_setting:gus_bir:key";
type StoredKey = { key: string; last4: string };
export type GusStatus = { state: "connected" | "unreadable" | "missing"; last4?: string; updatedAt?: Date; updatedBy?: string | null };

const rows = () =>
  db
    .select({ name: appSetting.name, value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(inArray(appSetting.name, ["gus_bir", "company_research"]));

function unlock(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return decryptSecret((JSON.parse(value) as StoredKey).key, AAD);
  } catch {
    return null;
  }
}

/** The decrypted GUS key, or null without a readable one. */
export async function gusKey() {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "gus_bir"));
  return unlock(row?.value);
}

const researchValue = z.object({ webSearch: z.boolean() });
const webSearch = (value: string | undefined) => Boolean(value && researchValue.safeParse(JSON.parse(value)).data?.webSearch);

/** What the Integrations page shows; never the key. */
export async function researchStatus(): Promise<{ gus: GusStatus; webSearch: boolean; updatedAt?: Date; updatedBy?: string | null }> {
  const all = await rows();
  const gus = all.find((r) => r.name === "gus_bir");
  const research = all.find((r) => r.name === "company_research");
  const status: GusStatus = gus
    ? { state: unlock(gus.value) === null ? "unreadable" : "connected", last4: (JSON.parse(gus.value) as StoredKey).last4, updatedAt: gus.updatedAt, updatedBy: gus.updatedBy }
    : { state: "missing" };
  return { gus: status, webSearch: webSearch(research?.value), ...(research && { updatedAt: research.updatedAt, updatedBy: research.updatedBy }) };
}

/** Web research on? Read again by every job before it calls OpenRouter (SR-008). */
export async function webSearchOn() {
  const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "company_research"));
  return webSearch(row?.value);
}

/** Checks the key with a GUS login before storing it encrypted; each save is in the audit log. */
export async function saveGusKey(key: string, by: Proven): Promise<{ ok: true } | { ok: false; error: "invalid_key" | "registry_unavailable" | "unauthorized" }> {
  try {
    await checkGusKey(key);
  } catch (error) {
    if (error instanceof RegistryError) return { ok: false, error: error.code === "invalid_key" ? "invalid_key" : "registry_unavailable" };
    throw error;
  }
  const value = JSON.stringify({ key: encryptSecret(key, AAD), last4: key.slice(-4) } satisfies StoredKey);
  return db.transaction(async (tx) => {
    if (!(await stillProven(tx, by, by.hash))) return { ok: false, error: "unauthorized" } as const;
    const row = { value, updatedById: by.id, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "gus_bir", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "registry_key_saved", actorId: by.id, detail: "gus_bir" });
    return { ok: true } as const;
  });
}

export async function removeGusKey(memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<{ ok: true } | { ok: false; error: "not_found" | "unauthorized" }> {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
    const [row] = await tx.delete(appSetting).where(eq(appSetting.name, "gus_bir")).returning({ name: appSetting.name });
    if (row) await tx.insert(accountEvent).values({ type: "registry_key_removed", actorId: memberId, detail: "gus_bir" });
    return row ? ({ ok: true } as const) : ({ ok: false, error: "not_found" } as const);
  });
}

export async function saveResearchSettings({ webSearch }: { webSearch: boolean }, memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)) {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return false;
    const row = { value: JSON.stringify({ webSearch }), updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "company_research", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "research_settings_saved", actorId: memberId, detail: `web search ${webSearch ? "on" : "off"}` });
    return true;
  });
}
