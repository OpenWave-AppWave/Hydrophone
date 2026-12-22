import { randomBytes } from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountEvent, appSetting } from "@/db/schema";
import { db } from "@/lib/db";
import { gusKey, removeGusKey, researchStatus, saveGusKey, saveResearchSettings, webSearchOn } from "@/lib/research/settings";
import { signedIn } from "@/test/signed-in";
import { decryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

const NAMES = ["gus_bir", "company_research"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
let member = "";
const KEY = "abcde12345abcde1WXYZ";
const soap = (operation: string, result: string) =>
  new Response(`--b\r\nContent-Type: application/xop+xml\r\n\r\n<s:Envelope xmlns:s="x"><s:Body><${operation}Response><${operation}Result>${result}</${operation}Result></${operation}Response></s:Body></s:Envelope>\r\n--b--`, { status: 200 });
const events = () => db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member)).orderBy(desc(accountEvent.createdAt));

beforeAll(async () => {
  const created = await createMember(`gus.${randomBytes(4).toString("hex")}@db-test.example`, "Registrar", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  member = created.userId;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await db.$client.end();
});

describe("company research settings (013)", () => {
  it("web research is off by default; a change is saved with who and an audit event", async () => {
    expect(await webSearchOn()).toBe(false);
    expect((await researchStatus()).webSearch).toBe(false);
    await saveResearchSettings({ webSearch: true }, member);
    expect(await webSearchOn()).toBe(true);
    expect(await researchStatus()).toMatchObject({ webSearch: true, updatedBy: "Registrar" });
    expect((await events())[0]).toEqual({ type: "research_settings_saved", detail: "web search on" });
  });

  it("a refused GUS key is not stored; a working one is stored encrypted with its last four only shown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(soap("Zaloguj", ""));
    expect(await saveGusKey("bad-key-000000000000", await signedIn(member))).toEqual({ ok: false, error: "invalid_key" });
    expect(await db.$count(appSetting, eq(appSetting.name, "gus_bir"))).toBe(0);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(soap("Zaloguj", "sid1")).mockResolvedValueOnce(soap("Wyloguj", "true"));
    expect(await saveGusKey(KEY, await signedIn(member))).toEqual({ ok: true });
    const [row] = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "gus_bir"));
    expect(row.value).not.toContain(KEY);
    const stored = JSON.parse(row.value);
    expect(stored.last4).toBe("WXYZ");
    expect(decryptSecret(stored.key, "app_setting:gus_bir:key")).toBe(KEY);
    expect(() => decryptSecret(stored.key, "app_setting:openrouter:key")).toThrow();
    expect(await gusKey()).toBe(KEY);
    const status = await researchStatus();
    expect(status.gus).toMatchObject({ state: "connected", last4: "WXYZ", updatedBy: "Registrar" });
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect((await events())[0]).toEqual({ type: "registry_key_saved", detail: "gus_bir" });

    expect(await removeGusKey(member)).toEqual({ ok: true });
    expect(await removeGusKey(member)).toEqual({ ok: false, error: "not_found" });
    expect(await gusKey()).toBeNull();
    expect((await events())[0]).toEqual({ type: "registry_key_removed", detail: "gus_bir" });
  });
});
