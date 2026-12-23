import { createPrivateKey, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import { z } from "zod";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import { appSetting, pushSubscription, session, user } from "@/db/schema";
import { db } from "@/lib/db";
import type { Locale } from "@/lib/locale";
import { GuardError, resolvePublicHost } from "@/lib/net-guard";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { noticeTitle, type TaskOrigin } from "@/lib/task-title";
import { taskLink, type TaskRow } from "@/lib/tasks";
import { warsawHour } from "@/lib/warsaw";
import { encryptPayload, generateVapidKeys, type VapidKeys, vapidAuthorization } from "./crypto";

const MESSAGES = { pl, en } as const;
const SETTING = "web_push";
const AAD = "app_setting:web_push:private_key";
const MAX_DEVICES = 10;
const MAX_TITLE = 120;
const MAX_TITLES = 3;
const QUIET_FROM = 21;
const QUIET_UNTIL = 7;

// The browsers' push services (research.md); anything else is refused (SR-001).
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com"];
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

let warned = false;
/** Test hook (local compose only): plain `http:` to the compose service named in AI_TEST_HOST, as in `resolveBases`. */
function testHost() {
  const host = process.env.AI_TEST_HOST;
  if (!host || !/^[a-z0-9-]+$/.test(host)) return undefined;
  if (!warned) console.warn(`AI_TEST_HOST is set (${host}): push endpoints on it are accepted; never use this in production`);
  warned = true;
  return host;
}

export const pushEndpoint = z
  .string()
  .max(1024)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === "http:") return url.hostname === testHost();
    return url.protocol === "https:" && !url.port && (PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)));
  });

const key = (length: number) =>
  z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/)
    .refine((value) => {
      const bytes = Buffer.from(value, "base64url");
      return bytes.length === length && (length !== 65 || bytes[0] === 4);
    });

/** `PushSubscription.toJSON()` from the browser (SR-002). */
export const subscriptionInput = z.object({ endpoint: pushEndpoint, keys: z.object({ p256dh: key(65), auth: key(16) }) });
export type SubscriptionInput = z.infer<typeof subscriptionInput>;

// --- Lock-screen text (SR-006) ---

export type PushNotification = { title: string; body?: string; navigate: string; tag: string; lang: Locale };
type TaskText = Pick<TaskRow, "id" | "title" | "dueDate" | "dueTime" | "personId" | "companyId" | "dealId"> & { origin?: TaskOrigin | null };

const cut = (title: string) => (title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title);
const translator = (locale: Locale) => createTranslator({ locale, messages: MESSAGES[locale], namespace: "push" });

/** A timed reminder: "Task at 14:00", with the task title as the body only when the member opted in. */
export function timedMessage(locale: Locale, titles: boolean, row: TaskText, base: string): PushNotification {
  const t = translator(locale);
  const at = t("taskAt", { time: row.dueTime?.slice(0, 5) ?? "" });
  const text = titles ? { title: at, body: cut(noticeTitle(locale, row)) } : { title: t("genericTitle"), body: at };
  return { ...text, navigate: taskLink(row, base), tag: `task-${row.id}`, lang: locale };
}

/** The morning summary: counts, and up to three titles when the member opted in. */
export function summaryMessage(locale: Locale, titles: boolean, rows: TaskText[], day: string, base: string): PushNotification {
  const t = translator(locale);
  const today = rows.filter((r) => r.dueDate === day).length;
  const counts = t("summary", { today, overdue: rows.length - today });
  const more = rows.length > MAX_TITLES ? [`+${rows.length - MAX_TITLES}`] : [];
  const text = titles ? { title: counts, body: [...rows.slice(0, MAX_TITLES).map((r) => cut(noticeTitle(locale, r))), ...more].join(" · ") } : { title: t("genericTitle"), body: counts };
  return { ...text, navigate: new URL("/", base).toString(), tag: `summary-${day}`, lang: locale };
}

export function testMessage(locale: Locale, base: string): PushNotification {
  const t = translator(locale);
  return { title: t("testTitle"), body: t("testBody"), navigate: new URL("/account", base).toString(), tag: "test", lang: locale };
}

/** Declarative Web Push (Safari shows it without the service worker; sw.js shows it everywhere else). */
export const payload = (notification: PushNotification) => ({ web_push: 8030, notification: { ...notification, silent: false } });

// --- Quiet hours, Europe/Warsaw (SR-011) ---

const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export const quiet = (date: Date) => warsawHour(date) < QUIET_UNTIL || warsawHour(date) >= QUIET_FROM;

/** Whole seconds from `now` until 21:00 Warsaw that day, at most `cap`; DST changes fall at night, never in between. */
export function ttlUntilQuiet(now: Date, cap: number) {
  const [h, m, s] = clock.format(now).split(":").map(Number);
  return Math.max(0, Math.min(cap, QUIET_FROM * 3600 - (h * 3600 + m * 60 + s)));
}

// --- VAPID key (SR-005) ---

type StoredKey = { keyId: string; publicKey: string; x: string; y: string; d: string };
let cached: { keyId: string; keys: VapidKeys } | undefined;

/**
 * The instance's VAPID key pair, generated on first use (race-safe: insert or nothing, then re-read). The only reader of
 * the `web_push` setting; a key that cannot be decrypted throws (push_unavailable).
 */
export async function vapidKeys() {
  const read = () => db.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, SETTING));
  let [row] = await read();
  if (!row) {
    const { publicKey, privateKey } = generateVapidKeys();
    const { x, y, d } = privateKey.export({ format: "jwk" }) as StoredKey;
    const value = { keyId: randomBytes(6).toString("base64url"), publicKey, x, y, d: encryptSecret(d, AAD) };
    await db
      .insert(appSetting)
      .values({ name: SETTING, value: JSON.stringify(value satisfies StoredKey) })
      .onConflictDoNothing();
    [row] = await read();
  }
  const { keyId, publicKey, x, y, d } = JSON.parse(row.value) as StoredKey;
  if (cached?.keyId !== keyId) {
    const privateKey = createPrivateKey({ key: { kty: "EC", crv: "P-256", x, y, d: decryptSecret(d, AAD) }, format: "jwk" });
    cached = { keyId, keys: { publicKey, privateKey } };
  }
  return cached;
}

/** The public key for the browser (a server-component prop), or null when the stored key cannot be read. */
export const publicPushKey = () =>
  vapidKeys().then(
    ({ keys }) => keys.publicKey,
    () => null,
  );

// --- Devices (FR-001, FR-013, SR-003, SR-004, SR-008) ---

/** Stores this browser for the member and session; an endpoint another member held moves (the device is in hand). */
export async function subscribeDevice(userId: string, sessionId: string, input: SubscriptionInput) {
  const { keyId } = await vapidKeys();
  const values = { userId, sessionId, p256dh: input.keys.p256dh, auth: input.keys.auth, vapidKeyId: keyId };
  await db.transaction(async (tx) => {
    await tx
      .insert(pushSubscription)
      .values({ ...values, endpoint: input.endpoint })
      .onConflictDoUpdate({ target: pushSubscription.endpoint, set: { ...values, updatedAt: sql`now()`, lastSuccessAt: null } });
    // At most MAX_DEVICES per member: the least recently used go.
    await tx.execute(
      sql`delete from ${pushSubscription} where ${pushSubscription.userId} = ${userId} and ${pushSubscription.id} not in (select id from ${pushSubscription} where ${pushSubscription.userId} = ${userId} order by greatest(${pushSubscription.updatedAt}, ${pushSubscription.lastSuccessAt}) desc limit ${MAX_DEVICES})`,
    );
  });
}

/**
 * On app load: re-attach the member's own row to this session ("on"); another member's row is deleted ("off"). After a
 * key change the browser re-subscribed under a new endpoint: `previous` names the old one, whose row (the member's own
 * only) moves to the new endpoint and key.
 */
export async function syncDevice(userId: string, sessionId: string, input: SubscriptionInput, previous?: string): Promise<"on" | "off"> {
  const { keyId } = await vapidKeys();
  const values = { sessionId, p256dh: input.keys.p256dh, auth: input.keys.auth, vapidKeyId: keyId, updatedAt: sql`now()` };
  return db.transaction(async (tx) => {
    await tx.delete(pushSubscription).where(and(eq(pushSubscription.endpoint, input.endpoint), ne(pushSubscription.userId, userId)));
    const [current] = await tx
      .update(pushSubscription)
      .set(values)
      .where(and(eq(pushSubscription.endpoint, input.endpoint), eq(pushSubscription.userId, userId)))
      .returning({ id: pushSubscription.id });
    if (current) {
      if (previous) await tx.delete(pushSubscription).where(and(eq(pushSubscription.endpoint, previous), eq(pushSubscription.userId, userId)));
      return "on";
    }
    if (!previous || previous === input.endpoint) return "off";
    const [moved] = await tx
      .update(pushSubscription)
      .set({ ...values, endpoint: input.endpoint })
      .where(and(eq(pushSubscription.endpoint, previous), eq(pushSubscription.userId, userId)))
      .returning({ id: pushSubscription.id });
    return moved ? "on" : "off";
  });
}

export async function removeDevice(userId: string, endpoint: string) {
  await db.delete(pushSubscription).where(and(eq(pushSubscription.endpoint, endpoint), eq(pushSubscription.userId, userId)));
}

// --- Sending (SR-001, SR-007) ---

export type PushOptions = { ttl: number; urgency: "normal" | "high"; topic: string };
export type PushResult = { result: "ok" } | { result: "gone" } | { result: "failed"; code: string };
type Device = { endpoint: string; p256dh: string; auth: string };

/** Subject for the JWT: the app's https URL, else a mailto on its host (Apple refuses localhost; local only). */
function subject() {
  const base = new URL(process.env.BETTER_AUTH_URL ?? "http://localhost");
  return base.protocol === "https:" ? base.origin : `mailto:push@${base.hostname}`;
}

/**
 * POSTs to the push service and answers its status. Connects to `address` (the one `resolvePublicHost` checked), so a
 * second DNS answer cannot redirect the socket; TLS still checks the certificate against the endpoint's host name.
 * Follows no redirect, discards the body, gives up after 10 s.
 */
export function postPush(url: URL, headers: Record<string, string>, body: Buffer, address: string | null) {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const signal = AbortSignal.timeout(10_000);
  const family = address ? isIP(address) : 0;
  const lookup: LookupFunction = (_host, options, done) => (options.all ? done(null, [{ address: address!, family }]) : done(null, address!, family));
  const request = (url.protocol === "https:" ? https : http).request(
    url,
    {
      method: "POST",
      headers: { ...headers, "Content-Length": String(body.length) },
      signal,
      ...(address && { lookup }),
    },
    (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    },
  );
  // Without an answer or an error: a server that switches protocols (101) ends in this alone.
  request.on("close", () => reject(new Error("closed")));
  request.on("error", (error) => reject(signal.aborted ? Object.assign(error, { name: "TimeoutError" }) : error));
  request.end(body);
  return promise;
}

/** One encrypted push to one device. Never throws: every outcome is a result. */
export async function sendPush(device: Device, notification: PushNotification, options: PushOptions, keys: VapidKeys, post = postPush): Promise<PushResult> {
  let body: Buffer;
  try {
    body = encryptPayload(device.p256dh, device.auth, JSON.stringify(payload(notification)));
  } catch {
    return { result: "failed", code: "encrypt" };
  }
  const url = new URL(device.endpoint);
  let address: string | null = null;
  if (url.hostname !== testHost()) {
    try {
      address = await resolvePublicHost(url.hostname);
    } catch (error) {
      return { result: "failed", code: error instanceof GuardError ? error.code : "host_not_found" };
    }
  }
  const headers = {
    Authorization: vapidAuthorization(device.endpoint, subject(), keys),
    TTL: String(options.ttl),
    Urgency: options.urgency,
    Topic: options.topic,
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
  };
  try {
    const status = await post(url, headers, body, address);
    if (status >= 200 && status < 300) return { result: "ok" };
    if (status === 404 || status === 410) return { result: "gone" };
    return { result: "failed", code: `http_${status}` };
  } catch (error) {
    return { result: "failed", code: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network" };
  }
}

/**
 * Sends to every live device of the member (or only `endpoint`): a session that exists and has not expired, an active
 * member and the current key (SR-008). Gone devices are deleted; failures are logged by host and code only.
 */
export async function pushToMember(userId: string, notification: PushNotification, options: PushOptions, endpoint?: string, send = sendPush) {
  const { keyId, keys } = await vapidKeys();
  const devices = await db
    .select({ id: pushSubscription.id, endpoint: pushSubscription.endpoint, p256dh: pushSubscription.p256dh, auth: pushSubscription.auth })
    .from(pushSubscription)
    .innerJoin(session, eq(session.id, pushSubscription.sessionId))
    .innerJoin(user, eq(user.id, pushSubscription.userId))
    .where(
      and(
        eq(pushSubscription.userId, userId),
        endpoint ? eq(pushSubscription.endpoint, endpoint) : undefined,
        gt(session.expiresAt, new Date()),
        isNull(user.deactivatedAt),
        eq(pushSubscription.vapidKeyId, keyId),
      ),
    );
  const counts = { delivered: 0, failed: 0 };
  await Promise.all(
    devices.map(async (device) => {
      const outcome = await send(device, notification, options, keys);
      if (outcome.result === "ok") {
        counts.delivered++;
        await db.update(pushSubscription).set({ lastSuccessAt: sql`now()` }).where(eq(pushSubscription.id, device.id));
      } else if (outcome.result === "gone") {
        await db.delete(pushSubscription).where(eq(pushSubscription.id, device.id));
      } else {
        counts.failed++;
        console.error(`push: ${new URL(device.endpoint).hostname} ${outcome.code}`);
      }
    }),
  );
  return counts;
}
export type PushToMember = typeof pushToMember;
