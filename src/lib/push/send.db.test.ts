import { createECDH, randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appSetting, pushSubscription, session } from "@/db/schema";
import { db } from "@/lib/db";
import { createMember, deactivateMember } from "@/lib/team";
import { type PushResult, pushToMember, removeDevice, type sendPush, subscribeDevice, syncDevice, testMessage, vapidKeys } from "./send";

const tag = () => randomBytes(4).toString("hex");
const previousHost = process.env.AI_TEST_HOST;
beforeAll(() => {
  process.env.AI_TEST_HOST = "fake-ai";
});
afterAll(async () => {
  process.env.AI_TEST_HOST = previousHost;
  await db.$client.end();
});

async function member() {
  const result = await createMember(`push.${tag()}@db-test.example`, "Push", `db-test-${tag()}${tag()}`);
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}
async function signIn(userId: string, expiresIn = 3_600_000) {
  const id = randomBytes(8).toString("hex");
  await db.insert(session).values({ id, token: randomBytes(16).toString("hex"), userId, expiresAt: new Date(Date.now() + expiresIn), createdAt: new Date(), updatedAt: new Date() });
  return id;
}
function device(name = tag()) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { endpoint: `http://fake-ai:3006/push/${name}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
}
const rows = (userId: string) => db.select().from(pushSubscription).where(eq(pushSubscription.userId, userId));
/** A fake transport: answers by endpoint, records what was sent. */
function transport(answer: (endpoint: string) => PushResult = () => ({ result: "ok" })) {
  const sent: string[] = [];
  const send: typeof sendPush = async (d) => {
    sent.push(d.endpoint);
    return answer(d.endpoint);
  };
  return { sent, send };
}
const message = testMessage("en", "https://crm.firma.test");
const options = { ttl: 60, urgency: "normal" as const, topic: "test" };

describe("VAPID key", () => {
  it("one row under concurrent first use, with the private key encrypted", async () => {
    // The shared dev database's key is put back afterwards: the stack's devices stay subscribed under it.
    const [saved] = await db.select().from(appSetting).where(eq(appSetting.name, "web_push"));
    try {
      await db.delete(appSetting).where(eq(appSetting.name, "web_push"));
      const [a, b] = await Promise.all([vapidKeys(), vapidKeys()]);
      expect(a.keyId).toBe(b.keyId);
      expect(a.keyId).toMatch(/^[\w-]{8}$/);
      const stored = await db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, "web_push"));
      expect(stored).toHaveLength(1);
      expect(stored[0].value).not.toContain((a.keys.privateKey.export({ format: "jwk" }) as { d: string }).d);
      expect(JSON.parse(stored[0].value).d).toMatch(/^v1\./);
      expect((await vapidKeys()).keys.publicKey).toBe(a.keys.publicKey);
    } finally {
      await db.delete(appSetting).where(eq(appSetting.name, "web_push"));
      if (saved) await db.insert(appSetting).values(saved);
    }
  });
});

describe("devices", () => {
  it("an endpoint moves between members on subscribe; the 11th device evicts the least recently used", async () => {
    const [a, b] = [await member(), await member()];
    const [sa, sb] = [await signIn(a), await signIn(b)];
    const shared = device();
    await subscribeDevice(a, sa, shared);
    await subscribeDevice(b, sb, shared);
    expect(await rows(a)).toHaveLength(0);
    expect((await rows(b))[0]).toMatchObject({ endpoint: shared.endpoint, sessionId: sb });

    const first = device();
    await subscribeDevice(a, sa, first);
    for (let i = 0; i < 9; i++) await subscribeDevice(a, sa, device());
    expect(await rows(a)).toHaveLength(10);
    await subscribeDevice(a, sa, device());
    const left = await rows(a);
    expect(left).toHaveLength(10);
    expect(left.map((r) => r.endpoint)).not.toContain(first.endpoint);
  });

  it("a deleted session detaches the row; sync re-attaches it for the same member and deletes it for another", async () => {
    const [a, b] = [await member(), await member()];
    const s1 = await signIn(a);
    const d = device();
    await subscribeDevice(a, s1, d);
    await db.delete(session).where(eq(session.id, s1));
    expect((await rows(a))[0].sessionId).toBeNull();
    const none = transport();
    expect(await pushToMember(a, message, options, undefined, none.send)).toEqual({ delivered: 0, failed: 0 });
    expect(none.sent).toEqual([]);

    const s2 = await signIn(a);
    expect(await syncDevice(a, s2, d)).toBe("on");
    expect((await rows(a))[0].sessionId).toBe(s2);
    const sb = await signIn(b);
    expect(await syncDevice(b, sb, d)).toBe("off");
    expect(await rows(a)).toHaveLength(0);
    expect(await rows(b)).toHaveLength(0);
    expect(await syncDevice(b, sb, device())).toBe("off");
  });

  it("after a key change the old endpoint's row moves to the new endpoint and key, for the same member only", async () => {
    const [a, b] = [await member(), await member()];
    const sa = await signIn(a);
    const old = device();
    await subscribeDevice(a, sa, old);
    await db.update(pushSubscription).set({ vapidKeyId: "oldkey00" }).where(eq(pushSubscription.endpoint, old.endpoint));
    // Another member cannot take the row over by naming it as previous.
    expect(await syncDevice(b, await signIn(b), device(), old.endpoint)).toBe("off");
    expect((await rows(a))[0].endpoint).toBe(old.endpoint);
    const renewed = device();
    expect(await syncDevice(a, sa, renewed, old.endpoint)).toBe("on");
    const [row] = await rows(a);
    expect(row).toMatchObject({ endpoint: renewed.endpoint, p256dh: renewed.keys.p256dh, vapidKeyId: (await vapidKeys()).keyId, sessionId: sa });
    expect(await rows(a)).toHaveLength(1);
    const fake = transport();
    await pushToMember(a, message, options, undefined, fake.send);
    expect(fake.sent).toEqual([renewed.endpoint]);
  });

  it("remove ignores other members' rows", async () => {
    const [a, b] = [await member(), await member()];
    const d = device();
    await subscribeDevice(a, await signIn(a), d);
    await removeDevice(b, d.endpoint);
    expect(await rows(a)).toHaveLength(1);
    await removeDevice(a, d.endpoint);
    expect(await rows(a)).toHaveLength(0);
  });
});

describe("pushToMember", () => {
  it("gone rows are deleted, delivered rows get last_success_at, failures are counted", async () => {
    const a = await member();
    const s = await signIn(a);
    const [ok, gone, busy] = [device(), device("gone"), device("busy")];
    for (const d of [ok, gone, busy]) await subscribeDevice(a, s, d);
    const fake = transport((endpoint) => (endpoint === gone.endpoint ? { result: "gone" } : endpoint === busy.endpoint ? { result: "failed", code: "http_429" } : { result: "ok" }));
    expect(await pushToMember(a, message, options, undefined, fake.send)).toEqual({ delivered: 1, failed: 1 });
    const left = await rows(a);
    expect(left.map((r) => r.endpoint).sort()).toEqual([ok.endpoint, busy.endpoint].sort());
    expect(left.find((r) => r.endpoint === ok.endpoint)!.lastSuccessAt).not.toBeNull();
    expect(left.find((r) => r.endpoint === busy.endpoint)!.lastSuccessAt).toBeNull();

    const one = transport();
    await pushToMember(a, message, options, ok.endpoint, one.send);
    expect(one.sent).toEqual([ok.endpoint]);
  });

  it("no push for an expired session, a deactivated member or a stale key", async () => {
    const [actor, expired, gone, stale] = [await member(), await member(), await member(), await member()];
    await subscribeDevice(expired, await signIn(expired, -1000), device());
    await subscribeDevice(gone, await signIn(gone), device());
    expect(await deactivateMember(actor, gone)).toEqual({ ok: true });
    const d = device();
    await subscribeDevice(stale, await signIn(stale), d);
    await db.update(pushSubscription).set({ vapidKeyId: "oldkey00" }).where(eq(pushSubscription.endpoint, d.endpoint));
    const fake = transport();
    for (const id of [expired, gone, stale]) await pushToMember(id, message, options, undefined, fake.send);
    expect(fake.sent).toEqual([]);
    await db.delete(pushSubscription).where(inArray(pushSubscription.userId, [expired, gone, stale]));
  });
});
