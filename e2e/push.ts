import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { FAKE_AI } from "./fixtures";

/** A device's push keys, as the browser would hold them; `private` decrypts what the server sent. */
export type PushKeys = { p256dh: string; auth: string; private: Buffer };
export type Push = { id: string; ttl?: string; urgency?: string; topic?: string; encoding?: string; vapid: boolean; body: string };
export type Payload = { web_push: number; notification: { title: string; body?: string; navigate: string; tag: string; lang: string; silent: boolean } };

/**
 * Headless Chromium has no push service (research.md, T001): replaces `PushManager` subscribe and getSubscription with
 * a subscription to the fake push service (fake-ai) under `id`, with keys made here. The subscription lives in the
 * tab's sessionStorage, so it survives reloads and sign-ins on the same page; unsubscribing sets `__pushUnsubscribed`.
 * Each new subscription gets a new endpoint (`<id>`, `<id>-k2`, …), as after a server key change.
 */
export async function stubPush(context: BrowserContext, id: string): Promise<PushKeys> {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const keys = { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url"), private: ecdh.getPrivateKey() };
  await context.addInitScript(
    ({ base, p256dh, auth }) => {
      const KEY = "__pushStub";
      type Stored = { endpoint: string; key: number[] };
      const subscription = ({ endpoint, key }: Stored) => ({
        endpoint,
        expirationTime: null,
        options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(key).buffer },
        toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh, auth } }),
        unsubscribe: async () => {
          sessionStorage.removeItem(KEY);
          sessionStorage.setItem("__pushUnsubscribed", "1");
          return true;
        },
      });
      const stored = (): Stored | null => JSON.parse(sessionStorage.getItem(KEY) ?? "null");
      PushManager.prototype.getSubscription = async () => {
        const found = stored();
        return (found && subscription(found)) as unknown as PushSubscription;
      };
      PushManager.prototype.subscribe = async (options?: PushSubscriptionOptionsInit) => {
        const raw = options?.applicationServerKey;
        const key = [...(raw instanceof ArrayBuffer ? new Uint8Array(raw) : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array())];
        const found = stored();
        if (found && found.key.join() === key.join()) return subscription(found) as unknown as PushSubscription;
        // Like a real push service, a new subscription gets a new endpoint: <id>, then <id>-k2, <id>-k3…
        const count = Number(sessionStorage.getItem("__pushCount") ?? 0) + 1;
        sessionStorage.setItem("__pushCount", String(count));
        const fresh = { endpoint: count === 1 ? base : `${base}-k${count}`, key };
        sessionStorage.setItem(KEY, JSON.stringify(fresh));
        sessionStorage.removeItem("__pushUnsubscribed");
        return subscription(fresh) as unknown as PushSubscription;
      };
    },
    { base: `http://fake-ai:3006/push/${id}`, p256dh: keys.p256dh, auth: keys.auth },
  );
  return keys;
}

/** Whether the page's stubbed subscription exists, and whether it was unsubscribed. */
export const stubState = (page: Page) =>
  page.evaluate(() => ({ subscribed: Boolean(sessionStorage.getItem("__pushStub")), unsubscribed: sessionStorage.getItem("__pushUnsubscribed") === "1" }));

/** What the fake push service received for `id` and the endpoints it got after re-subscribing (`<id>-k2`, …). */
export async function pushes(id: string): Promise<Push[]> {
  return (await fetch(`${FAKE_AI}/__push/${id}`)).json();
}

const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info), length));

/** The receiving side of RFC 8291 / RFC 8188 (one aes128gcm record), written apart from the server's crypto.ts. */
export function decrypt(body: string, keys: PushKeys): Payload {
  const message = Buffer.from(body, "base64");
  const salt = message.subarray(0, 16);
  const idLength = message[20];
  const asPublic = message.subarray(21, 21 + idLength);
  const record = message.subarray(21 + idLength);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(keys.private);
  const uaPublic = Buffer.from(keys.p256dh, "base64url");
  const ikm = hkdf(ecdh.computeSecret(asPublic), Buffer.from(keys.auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const decipher = createDecipheriv("aes-128-gcm", hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(ikm, salt, "Content-Encoding: nonce\0", 12), { authTagLength: 16 });
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  let end = padded.length - 1;
  while (padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("not a last record");
  return JSON.parse(padded.subarray(0, end).toString("utf8"));
}
